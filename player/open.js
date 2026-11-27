// The "Open in Audiotool" buttons of a device page (a[data-cta]) take the device as it sounds now: the click opens a
// tab at once (popup blockers allow only that), loads play/studio.js, which signs in if needed and creates the project,
// and the tab ends in Studio. Where Audiotool's sign-in can't return to this site (an address not registered for the
// app, see data-login-origins), the buttons stay plain links to the device's template or plugin page.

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

/** `player.snapshot()` gives the shown device's plugin, name, normalized values and custom state. */
export function installOpen(player) {
  const { root } = player;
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
    const base = new URL(root.dataset.base, location.href);
    const redirectUri = new URL("../", base).href;
    loadStudio(`${base.href}studio.js?v=${root.dataset.build || ""}`)
      .then((s) => s.open({ ...device, tab, redirectUri, fallback: a.href }))
      .catch((err) => {
        console.warn(err);
        tab.location.href = a.href;
      });
  });
}
