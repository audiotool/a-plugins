// The device as set on the page, into Audiotool (studio-project.js): "Open in Audiotool" makes a new project with it,
// "Add to project" puts it into one of the visitor's projects, chosen in a dialog. Either ends in Studio in a new tab.
// Audiotool's own devices go in as the native device, not as their .fmx.
// Loaded on the first click (open.js), as play/studio.js; it brings the Audiotool SDK.
//
// Signing in (auth.js) happens on Audiotool's pages in the tab, which comes back to the site's start page with ?code;
// that page (open.js) stores the tokens and finishes the click from its pending record, calling finishOpen here.
import { createAudiotoolClient } from "@audiotool/nexus";
import { authorizeUrl, readTokens, resumeUrl, savePending, signupUrl, storedTokens, writeTokens } from "./auth.js";
import { addDevice, createDeviceProject, projectUrl, recentProjects, studioUrl } from "./studio-project.js";

/** Add to project waits this long for the sign-in tab before it gives up. */
const SIGN_IN_TIMEOUT_MS = 15 * 60 * 1000;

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
 * Creates the project and sends `tab` to Studio. Without valid tokens `tab` goes to Audiotool's sign-in instead, and
 * the start page it returns to finishes (finishOpen). On any other failure `tab` goes to `click.fallback` (the
 * device's template or plugin page), so the click always ends in Audiotool.
 * `click`: `redirectUri`, `fallback`, `deviceId`, `path`, as the pending record keeps them.
 */
async function open({ tab, device, ...click }) {
  const toSignIn = async () => {
    const rec = savePending({ intent: "open", device, ...click });
    tab.location.href = await authorizeUrl(rec);
  };
  try {
    if (!(await storedTokens())) return await toSignIn();
    let project;
    try {
      project = await buildProject(device);
    } catch (err) {
      if (!isAuthError(err)) throw err;
      writeTokens(null);
      return await toSignIn();
    }
    if (!tab.closed) tab.location.href = studioUrl(project);
  } catch (err) {
    console.warn(err);
    if (!tab.closed) tab.location.href = click.fallback;
  }
}

/** The project for a pending open, once its sign-in came back; resolves with the Studio address. */
async function finishOpen(rec) {
  return studioUrl(await buildProject(rec.device));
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

/** Resolves true once the sign-in in `tab` stored tokens (the start page closes the tab then), false if it didn't. */
function tokensFrom(tab) {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const done = !!readTokens()?.accessToken;
      if (done || tab.closed || Date.now() - started > SIGN_IN_TIMEOUT_MS) {
        clearInterval(poll);
        resolve(done);
      }
    }, 400);
  });
}

let dialog = null;

/**
 * The dialog: sign in if needed, then the visitor's projects; a click adds the device and opens the project.
 * `signupReturns`: Audiotool's sign-up can return to this page (see open.js), so "Create free account" is offered.
 */
async function addToProject({ device, redirectUri, signupReturns }) {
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
    const go = async (signup) => {
      const tab = blankTab();
      if (!tab) return say("The browser blocked the sign-in tab. Please allow pop-ups for this site.");
      say("Waiting for Audiotool …");
      writeTokens(null);
      try {
        const rec = savePending({ intent: "signin", redirectUri, path: location.pathname });
        tab.location.href = signup ? signupUrl(resumeUrl(rec)) : await authorizeUrl(rec);
        if (await tokensFrom(tab)) return await listStep();
      } catch (err) {
        console.warn(err);
      }
      if (!tab.closed) tab.close();
      signInStep("Signing in did not finish. Please try again.");
    };
    const actions = el("div", { class: "at-dialog-actions" });
    if (signupReturns) {
      const signup = el("button", { type: "button", class: "btn", text: "Create free account" });
      signup.addEventListener("click", () => go(true));
      actions.append(signup);
    }
    const signin = el("button", { type: "button", class: signupReturns ? "btn ghost" : "btn", text: "Sign in" });
    signin.addEventListener("click", () => go(false));
    actions.append(signin);
    body.replaceChildren(...(text ? [el("p", { class: "at-dialog-note", text })] : []), actions);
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
    else signInStep("");
  } catch (err) {
    console.warn(err);
    say("Loading your projects did not work. Please try again later.");
  }
}

window.aPluginsStudio = { open, finishOpen, addToProject };
