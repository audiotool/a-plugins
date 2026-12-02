// The "Open in Audiotool" buttons of a device page (a[data-cta]) and "Add to project" (button[data-add]).
//
// Where Audiotool's sign-in can return to this site (data-login-origins: its redirect URI is registered for the app):
// - Signed in (tokens in this browser): one click opens a tab, loads play/studio.js, which creates a project with the
//   device as it sounds now, and the tab ends in Studio. No dialog.
// - Signed out: the device as set goes into a pending record (auth.js), then Audiotool's sign-in opens in a new tab
//   (its form links to sign-up and keeps the flow). Where Audiotool's sign-up can also return here
//   (data-signup-origins), a tiny dialog offers "Create free account" first. Either way the tab comes back to this
//   site, which stores the tokens, creates the project from the record and moves on to Studio; the page the visitor
//   played on stays as it was. Pop-ups blocked: the same steps in this tab, and the sound comes back from the record.
// - "Add to project" (shown with the class can-login on <html>) opens studio.js's dialog with the visitor's projects.
// Elsewhere (the redirect URI not registered yet) "Open in Audiotool" links to the device's template or plugin page;
// the first click asks once whether to create a free account or sign in, and goes to Audiotool's sign-up or sign-in
// with the link as return_to. "Add to project" stays hidden.
import { authorizeUrl, dropPending, finishSignIn, hasSession, loginUrl, readPending, RESUME_PARAM, resumeUrl, savePending, signupUrl, unrestored } from "./auth.js";

/** ?at-login=1 tries the sign-in on an origin that isn't in data-login-origins yet (kept for the tab). */
const TRY_LOGIN = "aplugins.audiotool.try-login";
/** The visitor chose "Create free account" or "Sign in" once; later clicks follow the plain link. */
const KNOWN = "aplugins.audiotool.known";

/** Origins (scheme and host, any port) that Audiotool's sign-in may return to. */
function loginAvailable(root) {
  const origins = (root.dataset.loginOrigins || "").split(",").filter(Boolean);
  if (origins.includes(`${location.protocol}//${location.hostname}`)) return true;
  try {
    if (new URLSearchParams(location.search).get("at-login") === "1") sessionStorage.setItem(TRY_LOGIN, "1");
    return sessionStorage.getItem(TRY_LOGIN) === "1";
  } catch {
    return false;
  }
}

/** Whether Audiotool's sign-up may return to this page (its accounts allow www.audiotool.com, not github.io). */
const signupReturns = (root) => (root.dataset.signupOrigins || "").split(",").includes(location.origin);

function flag(key, set) {
  try {
    if (set) localStorage.setItem(key, "1");
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

const track = (event) => {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ source: "a-plugins", ...event });
};

function waitingPage(tab) {
  try {
    tab.document.write(
      '<!doctype html><meta charset="utf-8"><title>Opening Audiotool …</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#e8e6e1;font:15px system-ui,sans-serif"><p>Opening Audiotool …</p>',
    );
    tab.document.close();
  } catch {
    // the tab is already elsewhere
  }
}

/** A new tab while the click still counts (pop-up blockers allow only that); null where the browser refuses. */
function openTab() {
  const tab = window.open("", "_blank");
  if (tab) waitingPage(tab);
  return tab;
}

/** `url` in `tab`, or in this tab where there is none. */
function go(tab, url) {
  if (tab && !tab.closed) tab.location.href = url;
  else location.href = url;
}

let studio = null;
function loadStudio(src) {
  studio ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => (window.aPluginsStudio ? resolve(window.aPluginsStudio) : reject(new Error("studio.js did not load")));
    s.onerror = () => reject(new Error("studio.js did not load"));
    document.head.append(s);
  });
  studio.catch(() => (studio = null));
  return studio;
}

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

/** The one question before Audiotool's pages: `choose(signup, tab)` runs inside the button's click, with its tab. */
function handoff(name, note, choose) {
  document.querySelector(".at-dialog")?.remove();
  const close = el("button", { type: "button", class: "at-dialog-close", "aria-label": "Close", text: "×" });
  const signup = el("button", { type: "button", class: "btn", text: "Create free account" });
  const signin = el("button", { type: "button", class: "btn ghost", text: "Sign in" });
  const dialog = el(
    "dialog",
    { class: "at-dialog", "aria-labelledby": "at-dialog-title" },
    el("div", { class: "at-dialog-head" }, el("h2", { id: "at-dialog-title", text: name ? `Open ${name} in Audiotool` : "Open in Audiotool" }), close),
    el("div", { class: "at-dialog-body" }, ...(note ? [el("p", { class: "at-dialog-note", text: note })] : []), el("div", { class: "at-dialog-actions" }, signup, signin)),
  );
  const pick = (isSignup) => {
    track({ event: "open_studio_handoff", choice: isSignup ? "signup" : "signin" });
    const tab = openTab();
    dialog.close();
    choose(isSignup, tab);
  };
  signup.addEventListener("click", () => pick(true));
  signin.addEventListener("click", () => pick(false));
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  document.body.append(dialog);
  dialog.showModal();
  signup.focus();
}

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const UTM_STORE = "a-plugins-utm";

/** The tags of the link the visitor came in by (a post, a newsletter), kept for the tab across in-place switches. */
function incomingUtm() {
  const q = new URLSearchParams(location.search);
  const found = UTM_KEYS.filter((k) => q.get(k)).map((k) => [k, q.get(k)]);
  try {
    if (found.length) sessionStorage.setItem(UTM_STORE, JSON.stringify(found));
    else return JSON.parse(sessionStorage.getItem(UTM_STORE) || "[]");
  } catch {
    // no sessionStorage: only this page's tags
  }
  return found;
}

/** The buttons carry the build's tags (source a-plugins, the device as content); a visitor's own tags replace them, so a
 * signup counts for the post that brought them. The device stays as content unless the link named its own. */
function forwardUtm() {
  const utm = incomingUtm();
  if (!utm.length) return;
  const retag = (e) => {
    const a = e.target.closest?.("a[data-cta]");
    if (!a) return;
    const url = new URL(a.href);
    for (const k of UTM_KEYS) if (k !== "utm_content") url.searchParams.delete(k);
    for (const [k, v] of utm) url.searchParams.set(k, v);
    a.href = url.href;
  };
  // A middle click or the context menu's "open in new tab" opens the link without a click event.
  for (const type of ["click", "auxclick", "contextmenu"]) document.addEventListener(type, retag, true);
}

/**
 * The start page as the redirect URI: store the tokens, then finish what the pending record was for. An open goes on
 * to Studio (on a failure to the device's template or plugin page), a sign-in for Add to project or a refused
 * consent closes its tab. Returns false where the address carries no sign-in result.
 */
async function finishReturn(studioSrc) {
  const refused = new URLSearchParams(location.search).has("error");
  let rec = null;
  try {
    rec = await finishSignIn();
    if (!rec) return false;
    if (rec.intent === "open") {
      const url = await (await loadStudio(studioSrc)).finishOpen(rec);
      dropPending(rec.key);
      location.replace(url);
      return true;
    }
    dropPending(rec.key);
  } catch (err) {
    console.warn(err);
    rec = err.rec ?? null;
    if (rec?.intent === "open" && !refused) {
      location.replace(rec.fallback);
      return true;
    }
  }
  // A tab opened for the sign-in closes; this tab (pop-ups were blocked) goes back to the page, its sound restored.
  window.close();
  location.replace(rec?.path || location.pathname);
  return true;
}

/** `player.snapshot()` gives the shown device's plugin, name, normalized values and custom state. */
export function installOpen(player) {
  const { root } = player;
  forwardUtm();
  const studioSrc = () => `${new URL(root.dataset.base, location.href).href}studio.js?v=${root.dataset.build || ""}`;
  const redirectUri = () => new URL("../", new URL(root.dataset.base, location.href)).href;
  const oauth = loginAvailable(root);
  const inFrame = window.self !== window.top;
  if (oauth) document.documentElement.classList.add("can-login");

  const q = new URLSearchParams(location.search);
  if (q.has("code") || q.has("error")) {
    finishReturn(studioSrc());
    return;
  }
  // Back from Audiotool's sign-up: on to the consent screen for the record this page saved before.
  const resume = q.get(RESUME_PARAM);
  if (resume) {
    const rec = readPending(resume);
    if (rec) {
      document.documentElement.classList.add("returning");
      authorizeUrl(rec).then((url) => location.replace(url));
      return;
    }
    const u = new URL(location.href);
    u.searchParams.delete(RESUME_PARAM);
    history.replaceState(history.state, "", u.href);
  }
  // A sign-in this tab left for and didn't finish: the sound as the visitor had it.
  const left = unrestored(root.dataset.device);
  if (left) player.restore(left.device);

  document.addEventListener("click", (e) => {
    const add = e.target.closest?.("button[data-add]");
    if (!add || !oauth) return;
    const device = player.snapshot();
    if (!device) return;
    loadStudio(studioSrc())
      .then((s) => s.addToProject({ device, redirectUri: redirectUri(), signupReturns: signupReturns(root) }))
      .catch((err) => console.warn(err));
  });

  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[data-cta]");
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const device = player.snapshot();

    if (oauth && device) {
      const click = { redirectUri: redirectUri(), fallback: a.href, deviceId: root.dataset.device, path: location.pathname };
      if (hasSession()) {
        const tab = openTab();
        if (!tab) return;
        e.preventDefault();
        loadStudio(studioSrc())
          .then((s) => s.open({ tab, device, ...click }))
          .catch((err) => {
            console.warn(err);
            tab.location.href = a.href;
          });
        return;
      }
      e.preventDefault();
      const signIn = async (signup, tab) => {
        const rec = savePending({ intent: "open", device, ...click });
        go(tab, signup ? signupUrl(resumeUrl(rec)) : await authorizeUrl(rec));
      };
      if (inFrame || !signupReturns(root)) signIn(false, openTab());
      else handoff(device.name, "Your sound comes along.", signIn);
      return;
    }

    // Without the sign-in on this site: Audiotool's sign-up or sign-in, back to the template or plugin page.
    if (inFrame || flag(KNOWN)) return;
    e.preventDefault();
    handoff(device?.name ?? root.dataset.name, null, (signup, tab) => {
      flag(KNOWN, true);
      go(tab, signup ? signupUrl(a.href) : loginUrl(a.href));
    });
  });
}
