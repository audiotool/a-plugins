// "Open in Audiotool" with the sound the visitor made: a new project of theirs with the device as it is set on the
// page (studio-project.js), opened in Studio. Loaded on the first click (open.js), as play/studio.js; it brings the
// Audiotool SDK.
//
// Signing in is OAuth with PKCE (public client, no secret) in the tab the click opened: Audiotool's consent screen, then
// back to the site's start page with ?code, where this page reads it (same origin by then). The tokens stay in this
// browser's localStorage, so later clicks go straight to Studio.
import { createAudiotoolClient } from "@audiotool/nexus";
import { createDeviceProject, studioUrl } from "./studio-project.js";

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

/** Valid tokens: the stored ones, refreshed, or a new sign-in in `tab`. */
async function validTokens(tab, redirectUri) {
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

async function buildProject({ plugin, name, values, state }) {
  const c = await audiotoolClient();
  const p = await c.plugins.get(`plugins/${plugin}`);
  if (p instanceof Error) throw p;
  return createDeviceProject(c, p, { name, values, state });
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

window.aPluginsStudio = { open };
