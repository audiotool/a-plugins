// The device as set on the page, into Audiotool (studio-project.js): "Open in Audiotool" makes a new project with it,
// "Add to project" puts it into one of the visitor's projects, chosen in a dialog. Either ends in Studio in a new tab.
// Audiotool's own devices go in as the native device, not as their .fmx.
// Loaded on the first click (open.js), as play/studio.js; it brings the Audiotool SDK.
//
// Signing in is OAuth with PKCE (public client, no secret) in a tab: Audiotool's consent screen, then back to the
// site's start page with ?code, where this page reads it (same origin by then). The tokens stay in this browser's
// localStorage, so later clicks skip it.
import { createAudiotoolClient } from "@audiotool/nexus";
import { addDevice, createDeviceProject, projectUrl, recentProjects, studioUrl } from "./studio-project.js";

const CLIENT_ID = "83100fb3-489d-48db-ada2-16884a65473b";
const AUTHORIZE = "https://oauth.audiotool.com/oauth2/auth";
const TOKEN = "https://oauth.audiotool.com/oauth2/token";
const SCOPE = "project:write";
const TOKENS = "aplugins.audiotool.tokens";
/** Consent screens left open longer than this count as abandoned. */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

function base64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readTokens() {
  try {
    return JSON.parse(localStorage.getItem(TOKENS) ?? "null");
  } catch {
    return null;
  }
}

function writeTokens(t) {
  try {
    if (t) localStorage.setItem(TOKENS, JSON.stringify(t));
    else localStorage.removeItem(TOKENS);
  } catch {
    // private mode: signed in for this page only
  }
}

async function tokenRequest(body) {
  const res = await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Audiotool sign-in: ${json.error_description ?? json.error ?? res.status}`);
  return { accessToken: json.access_token, refreshToken: json.refresh_token ?? "", expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
}

/** The consent screen in `tab`; resolves with the tokens once the tab is back on the redirect page. */
async function signIn(tab, redirectUri) {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirectUri, response_type: "code", scope: SCOPE, state, code_challenge: challenge, code_challenge_method: "S256" });
  tab.location.href = `${AUTHORIZE}?${q}`;
  const back = await new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (tab.closed) {
        clearInterval(poll);
        reject(new Error("the Audiotool tab was closed"));
        return;
      }
      if (Date.now() - started > SIGN_IN_TIMEOUT_MS) {
        clearInterval(poll);
        reject(new Error("Audiotool sign-in timed out"));
        return;
      }
      let href;
      try {
        href = tab.location.href;
      } catch {
        return; // still on Audiotool's pages
      }
      if (!href.startsWith(redirectUri)) return;
      const u = new URL(href);
      if (!u.searchParams.has("code") && !u.searchParams.has("error")) return;
      clearInterval(poll);
      resolve(u.searchParams);
    }, 250);
  });
  if (back.get("state") !== state) throw new Error("Audiotool sign-in: state mismatch");
  if (back.get("error")) throw new Error(`Audiotool sign-in: ${back.get("error_description") ?? back.get("error")}`);
  return tokenRequest({ grant_type: "authorization_code", code: back.get("code"), redirect_uri: redirectUri, client_id: CLIENT_ID, code_verifier: verifier });
}

/** The stored tokens, refreshed if needed; null when the visitor has to sign in. */
async function storedTokens() {
  const stored = readTokens();
  if (stored?.accessToken && stored.expiresAt > Date.now() + 60_000) return stored;
  if (stored?.refreshToken) {
    try {
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: stored.refreshToken, client_id: CLIENT_ID });
      writeTokens(t);
      return t;
    } catch {
      writeTokens(null);
    }
  }
  return null;
}

/** Valid tokens: the stored ones, refreshed, or a new sign-in in `tab`. */
async function validTokens(tab, redirectUri) {
  const stored = await storedTokens();
  if (stored) return stored;
  const t = await signIn(tab, redirectUri);
  writeTokens(t);
  return t;
}

/** One client for the page; it reads the current tokens on every call. */
let client = null;
function audiotoolClient() {
  client ??= createAudiotoolClient({
    auth: {
      getToken: async () => {
        const t = readTokens();
        if (!t) throw new Error("not signed in to Audiotool");
        return `Bearer ${t.accessToken}`;
      },
    },
  });
  return client;
}

const isAuthError = (err) => /unauthenticated|401|token/i.test(String(err?.message ?? err));

/** What studio-project.js places: the plugin from the registry, or the native device. */
async function sourceOf(c, { plugin, native }) {
  if (native) return { native };
  const p = await c.plugins.get(`plugins/${plugin}`);
  if (p instanceof Error) throw p;
  return p;
}

async function buildProject(device) {
  const c = await audiotoolClient();
  return createDeviceProject(c, await sourceOf(c, device), device);
}

/**
 * Signs in if needed, creates the project and sends `tab` to Studio. On any failure `tab` goes to `fallback` (the
 * device's template or plugin page), so the click always ends in Audiotool.
 */
async function open({ tab, redirectUri, fallback, ...device }) {
  try {
    await validTokens(tab, redirectUri);
    let project;
    try {
      project = await buildProject(device);
    } catch (err) {
      if (!isAuthError(err)) throw err;
      writeTokens(null);
      await validTokens(tab, redirectUri);
      project = await buildProject(device);
    }
    if (!tab.closed) tab.location.href = studioUrl(project);
    return project;
  } catch (err) {
    console.warn(err);
    if (!tab.closed) tab.location.href = fallback;
    return null;
  }
}

// --- Add to project ---------------------------------------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

const WAITING = '<!doctype html><meta charset="utf-8"><title>Opening Audiotool …</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#e8e6e1;font:15px system-ui,sans-serif"><p>Opening Audiotool …</p>';

function blankTab() {
  const tab = window.open("", "_blank");
  if (!tab) return null;
  try {
    tab.document.write(WAITING);
    tab.document.close();
  } catch {
    // already elsewhere
  }
  return tab;
}

const when = (d) => (d ? d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "");

let dialog = null;

/** The dialog: sign in if needed, then the visitor's projects; a click adds the device and opens the project. */
async function addToProject({ redirectUri, ...device }) {
  dialog?.remove();
  const body = el("div", { class: "at-dialog-body" });
  const close = el("button", { type: "button", class: "at-dialog-close", "aria-label": "Close", text: "×" });
  dialog = el("dialog", { class: "at-dialog", "aria-labelledby": "at-dialog-title" }, el("div", { class: "at-dialog-head" }, el("h2", { id: "at-dialog-title", text: `Add ${device.name} to a project` }), close), body);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  document.body.append(dialog);
  dialog.showModal();
  const say = (text) => body.replaceChildren(el("p", { class: "at-dialog-note", text }));

  const signInStep = (text) => {
    const button = el("button", { type: "button", class: "btn", text: "Sign in to Audiotool" });
    button.addEventListener("click", async () => {
      const tab = blankTab();
      if (!tab) return say("The browser blocked the sign-in tab. Please allow pop-ups for this site.");
      say("Signing in …");
      try {
        writeTokens(await signIn(tab, redirectUri));
        tab.close();
        await listStep();
      } catch (err) {
        console.warn(err);
        if (!tab.closed) tab.close();
        signInStep("Signing in did not work. Please try again.");
      }
    });
    body.replaceChildren(el("p", { class: "at-dialog-note", text }), button);
  };

  async function listStep() {
    say("Loading your projects …");
    let projects;
    try {
      projects = await recentProjects(await audiotoolClient());
    } catch (err) {
      if (!isAuthError(err)) throw err;
      writeTokens(null);
      return signInStep("Please sign in to Audiotool again to see your projects.");
    }
    if (!projects.length) return say("You have no projects yet. Use Open in Audiotool to start one with this device.");
    const list = el("ul", { class: "at-projects" });
    for (const p of projects) {
      const pick = el("button", { type: "button", class: "at-project" }, el("b", { text: p.displayName }), el("span", { text: when(p.updated) }));
      pick.addEventListener("click", async () => {
        const tab = blankTab();
        say(`Adding ${device.name} to ${p.displayName} …`);
        try {
          const c = await audiotoolClient();
          await addDevice(c, p.name, await sourceOf(c, device), device);
          if (tab && !tab.closed) tab.location.href = projectUrl(p.name);
          else window.open(projectUrl(p.name), "_blank");
          dialog.close();
        } catch (err) {
          console.warn(err);
          if (tab && !tab.closed) tab.close();
          say("Adding did not work. Please try again.");
        }
      });
      list.append(el("li", {}, pick));
    }
    body.replaceChildren(list);
  }

  try {
    if (await storedTokens()) await listStep();
    else signInStep(`Sign in to choose the project for ${device.name}. It goes onto the desktop with its own mixer channel, set just like here.`);
  } catch (err) {
    console.warn(err);
    say("Loading your projects did not work. Please try again later.");
  }
}

window.aPluginsStudio = { open, addToProject };
