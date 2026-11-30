// The "Open in Audiotool" buttons of a device page (a[data-cta]) take the device as it sounds now: the click opens a
// tab at once (popup blockers allow only that), loads play/studio.js, which signs in if needed and creates the project,
// and the tab ends in Studio. "Add to project" (button[data-add]) opens studio.js's dialog with the visitor's projects.
// Where Audiotool's sign-in can't return to this site (an address not registered for the app, see
// data-login-origins), "Open in Audiotool" stays a plain link to the device's template or plugin page and "Add to
// project" stays hidden (it shows with the class can-login on <html>).

/** Origins (scheme and host, any port) that Audiotool's sign-in may return to. */
function loginAvailable(root) {
  const origins = (root.dataset.loginOrigins || "").split(",").filter(Boolean);
  return origins.includes(`${location.protocol}//${location.hostname}`);
}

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
function withVisitorUtm(href) {
  const utm = incomingUtm();
  if (!utm.length) return href;
  const url = new URL(href);
  for (const k of UTM_KEYS) if (k !== "utm_content") url.searchParams.delete(k);
  for (const [k, v] of utm) url.searchParams.set(k, v);
  return url.href;
}

function forwardUtm() {
  if (!incomingUtm().length) return;
  const retag = (e) => {
    const a = e.target.closest?.("a[data-cta]");
    if (a) a.href = withVisitorUtm(a.href);
  };
  // A middle click or the context menu's "open in new tab" opens the link without a click event.
  for (const type of ["click", "auxclick", "contextmenu"]) document.addEventListener(type, retag, true);
}

/** The tags the shown device's Open in Audiotool link carries, for the project "Add to project" opens. */
const deviceTags = () => {
  const a = document.querySelector("a[data-cta]");
  return a ? withVisitorUtm(a.href) : null;
};

/** `player.snapshot()` gives the shown device's plugin, name, normalized values and custom state. */
export function installOpen(player) {
  const { root } = player;
  forwardUtm();
  const studioSrc = () => `${new URL(root.dataset.base, location.href).href}studio.js?v=${root.dataset.build || ""}`;
  const redirectUri = () => new URL("../", new URL(root.dataset.base, location.href)).href;
  if (loginAvailable(root)) document.documentElement.classList.add("can-login");

  document.addEventListener("click", (e) => {
    const add = e.target.closest?.("button[data-add]");
    if (!add || !loginAvailable(root)) return;
    const device = player.snapshot();
    if (!device) return;
    loadStudio(studioSrc())
      .then((s) => s.addToProject({ ...device, redirectUri: redirectUri(), tagged: deviceTags() }))
      .catch((err) => console.warn(err));
  });

  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[data-cta]");
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!loginAvailable(root)) return;
    const device = player.snapshot();
    if (!device) return;
    const tab = window.open("", "_blank");
    if (!tab) return;
    e.preventDefault();
    waitingPage(tab);
    loadStudio(studioSrc())
      .then((s) => s.open({ ...device, tab, redirectUri: redirectUri(), fallback: a.href }))
      .catch((err) => {
        console.warn(err);
        tab.location.href = a.href;
      });
  });
}
