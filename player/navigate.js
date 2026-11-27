// Moving between device pages without leaving the page: a click on a link marked data-spa loads the other device
// page in the background, swaps the page's text (#page-head, the start page's headline, and #device-content), menus,
// footer and title, and hands the new player section to the player, which swaps only the device. Audio, keys,
// a running loop and the MIDI connection stay. Every device page also works on its own (its own URL, full HTML);
// anything unexpected falls back to a normal load. The menu's dropdowns (details.nav-menu) close on a click elsewhere.

const SWAPPED = ["page-head", "device-content"];
const HEAD_COPY = ['link[rel="icon"]', 'meta[name="description"]', 'link[rel="canonical"]', 'meta[property="og:title"]', 'meta[property="og:description"]', 'meta[property="og:url"]', 'meta[property="og:image"]'];

export function installNavigation(player) {
  let seq = 0;
  /** The page the content shows; going back across a #hash keeps it. */
  let shownPath = location.pathname;

  async function go(url, push) {
    const n = ++seq;
    let doc;
    try {
      const res = await fetch(url.href, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      doc = new DOMParser().parseFromString(await res.text(), "text/html");
    } catch {
      location.href = url.href;
      return;
    }
    if (n !== seq) return;
    const next = doc.querySelector(".player[data-device]");
    if (!next || SWAPPED.some((id) => !doc.getElementById(id) || !document.getElementById(id))) {
      location.href = url.href;
      return;
    }
    // The new address first, so the relative links and images of the new content resolve against it.
    if (push) history.pushState({ device: next.dataset.device }, "", url.href);
    shownPath = url.pathname;
    document.title = doc.title;
    for (const sel of HEAD_COPY) {
      const a = document.head.querySelector(sel);
      const b = doc.head.querySelector(sel);
      if (a && b) for (const attr of ["content", "href"]) if (b.hasAttribute(attr)) a.setAttribute(attr, b.getAttribute(attr));
    }
    for (const sel of ["header.at-nav", "header.nav", "footer"]) {
      const a = document.querySelector(sel);
      const b = doc.querySelector(sel);
      if (a && b) a.replaceWith(document.importNode(b, true));
    }
    const fresh = SWAPPED.map((id) => {
      const node = document.importNode(doc.getElementById(id), true);
      document.getElementById(id).replaceWith(node);
      return node;
    });
    for (const attr of [...player.root.attributes]) if (attr.name.startsWith("data-") || attr.name === "aria-label") player.root.removeAttribute(attr.name);
    for (const attr of next.attributes) if (attr.name.startsWith("data-") || attr.name === "aria-label") player.root.setAttribute(attr.name, attr.value);
    player.load(next.dataset);
    for (const node of fresh) window.aPluginsTour?.scan(node);
    const top = player.root.getBoundingClientRect().top;
    if (top < 0) window.scrollTo({ top: Math.max(0, window.scrollY + top - 24), behavior: "smooth" });
  }

  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element ? e.target.closest("a[data-spa]") : null;
    if (!a || (a.target && a.target !== "_self")) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    e.preventDefault();
    closeMenus(null);
    if (url.pathname === location.pathname) return;
    go(url, true);
  });
  const closeMenus = (except) => {
    for (const d of document.querySelectorAll("details.nav-menu[open]")) if (d !== except) d.open = false;
  };
  document.addEventListener("click", (e) => closeMenus(e.target instanceof Element ? e.target.closest("details.nav-menu") : null));
  document.addEventListener("keydown", (e) => e.key === "Escape" && closeMenus(null));
  window.addEventListener("popstate", () => location.pathname !== shownPath && go(new URL(location.href), false));
}
