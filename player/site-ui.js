// What every page does besides the player: likes (kept in this browser, and on Audiotool when the visitor is signed in
// there through "Open in Audiotool"), the menus' featured/all switch, the header search, filtering and sorting on the
// all-plugins page, and the conversions for analytics (dataLayer, read by Audiotool's tag manager).

const LIKES = "aplugins.likes";
const LIKE_TIP = "aplugins.likes.tip";
const SCOPE = "aplugins.menu.scope";
const TOKENS = "aplugins.audiotool.tokens";
const RPC = "https://rpc.audiotool.com";

const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode: it lasts for this page
  }
};
const track = (event) => {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ source: "a-plugins", ...event });
};

// --- likes ---------------------------------------------------------------------------------------------------------

/** Plugin ids (the registry's) this browser likes, with the site id. */
let likes = read(LIKES, {});

function audiotoolToken() {
  const t = read(TOKENS, null);
  return t?.accessToken && t.expiresAt > Date.now() + 30_000 ? t.accessToken : null;
}
async function rpc(method, body, token) {
  const res = await fetch(`${RPC}/${method}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  return res.json();
}
let whoami = null;
/** The like on Audiotool too, where the visitor signed in already; a failure leaves the like in this browser. */
async function syncLike(plugin, on) {
  const token = audiotoolToken();
  if (!token || plugin.startsWith("local:")) return;
  try {
    whoami ??= (await rpc("audiotool.auth.v1.AuthService/GetWhoami", {}, token)).whoami.userName;
    const parent = `plugins/${plugin}`;
    if (on) await rpc("audiotool.favorite.v1.FavoriteService/CreateFavorite", { parent }, token);
    else await rpc("audiotool.favorite.v1.FavoriteService/DeleteFavorite", { name: `${parent}/favorites/${whoami}` }, token);
  } catch (err) {
    console.warn("like not saved on Audiotool:", err);
  }
}

/** Site ids of the liked plugins. */
const likedIds = () => new Set(Object.values(likes).filter((v) => typeof v === "string"));

function paintLikes(scope = document) {
  for (const b of scope.querySelectorAll("[data-like]")) {
    const on = !!likes[b.dataset.like];
    b.setAttribute("aria-pressed", String(on));
    const n = Number(b.dataset.likes || 0) + (on ? 1 : 0);
    const label = b.querySelector(".like-n");
    if (label) label.textContent = n ? String(n) : "";
  }
  const liked = likedIds();
  for (const menu of document.querySelectorAll(".nav-menu")) {
    const link = menu.querySelector(".nav-menu-liked");
    if (!link) continue;
    const n = [...menu.querySelectorAll(".nav-menu-list a[data-id]")].filter((a) => liked.has(a.dataset.id)).length;
    link.hidden = !n;
    link.querySelector("span").textContent = `(${n})`;
  }
  for (const s of document.querySelectorAll(".catalog-bar .liked-n")) s.textContent = liked.size ? `(${liked.size})` : "";
}

/** The first like tells once where it went: this browser only, until Audiotool's sign-in reaches this site. */
function likeTip() {
  if (read(LIKE_TIP, false)) return;
  write(LIKE_TIP, true);
  const base = document.querySelector(".nav-search")?.dataset.base ?? "";
  const tip = document.createElement("div");
  tip.className = "like-tip";
  tip.setAttribute("role", "status");
  tip.innerHTML = `<span>Saved in this browser. Find your likes under <a href="${base}plugins/?scope=liked">All plugins → Liked</a>.</span><button type="button" aria-label="Close">×</button>`;
  document.body.append(tip);
  const close = () => tip.remove();
  tip.querySelector("button").addEventListener("click", close);
  setTimeout(close, 8000);
}

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-like]");
  if (!b) return;
  e.preventDefault();
  const plugin = b.dataset.like;
  const on = !likes[plugin];
  if (on) likes[plugin] = b.dataset.likeId || true;
  else delete likes[plugin];
  write(LIKES, likes);
  paintLikes();
  if (document.querySelector(".catalog-grid")) applyCatalog();
  if (on) likeTip();
  syncLike(plugin, on);
  track({ event: "plugin_like", plugin: b.dataset.likeId, liked: on });
});

// --- menus: featured or all ----------------------------------------------------------------------------------------

function paintScope(scope = document) {
  const all = read(SCOPE, "featured") === "all";
  for (const menu of scope.querySelectorAll(".nav-menu")) {
    menu.classList.toggle("show-all", all);
    for (const b of menu.querySelectorAll("[data-scope]")) b.setAttribute("aria-pressed", String((b.dataset.scope === "all") === all));
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".nav-menu [data-scope]");
  if (!b) return;
  e.preventDefault();
  write(SCOPE, b.dataset.scope);
  paintScope();
  paintCue(b.closest(".nav-menu"));
});

/** The fade at the bottom of a menu list that scrolls, with how many entries are below it. */
function paintCue(menu) {
  const list = menu?.querySelector(".nav-menu-list");
  const cue = list?.querySelector(".nav-menu-cue");
  if (!cue || !menu.open) return;
  const bottom = list.scrollTop + list.clientHeight;
  const below = [...list.querySelectorAll("a[data-id]")].filter((a) => a.offsetParent && a.offsetTop + a.offsetHeight / 2 > bottom);
  cue.hidden = !below.length;
  cue.textContent = below.length ? `+${below.length} more ↓` : "";
}
document.addEventListener("toggle", (e) => e.target.matches?.(".nav-menu") && paintCue(e.target), true);
document.addEventListener("scroll", (e) => e.target instanceof Element && e.target.matches(".nav-menu-list") && paintCue(e.target.closest(".nav-menu")), true);
document.addEventListener("click", (e) => {
  const inside = e.target instanceof Element ? e.target.closest("details.nav-menu") : null;
  for (const d of document.querySelectorAll("details.nav-menu[open]")) if (d !== inside) d.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") for (const d of document.querySelectorAll("details.nav-menu[open]")) d.open = false;
});

// --- header search: name, tags, kind and description, from search.json ----------------------------------------------

let index = null;
const fold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const catsOf = (form) => {
  try {
    return JSON.parse(form.dataset.cats || "[]");
  } catch {
    return [];
  }
};
function loadIndex(form) {
  const cats = Object.fromEntries(catsOf(form));
  index ??= fetch(new URL(form.dataset.index, location.href))
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((list) => list.map((p) => ({ ...p, n: fold(p.name), a: (p.alias ?? []).flatMap((a) => [fold(a), ...fold(a).split(/\s+/)]), t: p.tags.map(fold), k: fold(p.kind), c: fold(cats[p.cat] ?? ""), d: fold(p.text) })))
    .catch(() => ((index = null), []));
  return index;
}
/** Below this a word matched only in the description. */
const STRONG = 20;
/** Every word has to match somewhere; a hit in the name or an alias (808, rhodes) counts most, then tags, the kind,
 *  the description. `weak` is a hit that some word reaches only through the description. */
function score(p, words) {
  let total = 0;
  let weak = false;
  for (const w of words) {
    // One or two letters ("ep") only count at the start of a name, alias or tag, never inside a word.
    const inside = w.length > 2;
    const inCat = inside && p.c.includes(w);
    const s = Math.max(
      p.n.startsWith(w) ? 100 : inside && p.n.includes(w) ? 60 : 0,
      p.a.includes(w) ? 90 : w.length > 1 && p.a.some((a) => a.startsWith(w)) ? 50 : 0,
      p.t.some((t) => t === w) ? 45 : p.t.some((t) => (inside ? t.includes(w) : t.startsWith(w))) ? 30 : 0,
      inside && p.k.includes(w) ? 20 : 0,
      inCat ? 20 : 0,
      new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(p.d) ? 10 : inside && p.d.includes(w) ? 4 : 0,
    );
    if (!s) return { s: 0, weak };
    if (s < STRONG) weak = true;
    total += s + (inCat ? 15 : 0);
  }
  return { s: total, weak };
}
/** Categories to offer when nothing matches: those whose name starts like a word of the query, else the big ones. */
function suggestCats(form, words) {
  const cats = catsOf(form);
  const near = cats.filter(([, label]) => fold(label).split(/[\s,]+/).some((l) => l.length > 2 && l !== "and" && words.some((w) => w.length > 2 && (l.startsWith(w.slice(0, 3)) || w.startsWith(l.slice(0, 3))))));
  return near.length ? near.slice(0, 3) : cats.filter(([c]) => ["synth", "drums", "keys", "space"].includes(c));
}
const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function closeSearch(form) {
  const list = form.querySelector(".nav-search-results");
  const input = form.querySelector("input");
  list.hidden = true;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}
async function runSearch(form) {
  const input = form.querySelector("input");
  const list = form.querySelector(".nav-search-results");
  const words = fold(input.value).split(/\s+/).filter(Boolean);
  if (!words.length) return closeSearch(form);
  const all = await loadIndex(form);
  if (fold(input.value).split(/\s+/).filter(Boolean).join(" ") !== words.join(" ")) return;
  let hits = all
    .map((p) => ({ p, ...score(p, words) }))
    .filter((h) => h.s)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name));
  // Plugins that only mention a word in their text are noise once enough plugins match it by name, alias, tag or kind.
  if (hits.filter((h) => !h.weak).length >= 3) hits = hits.filter((h) => !h.weak);
  hits = hits.slice(0, 8);
  const base = form.dataset.base;
  const browse = () => {
    const cats = suggestCats(form, words);
    return `<li class="nav-search-empty">No plugin matches “${escHtml(input.value.trim())}”.${cats.length ? ` Browse ${cats.map(([c, label]) => `<a href="${base}plugins/?scope=all&amp;cat=${c}">${escHtml(label)}</a>`).join(", ")} →` : ""}</li>`;
  };
  const firstWeak = hits.findIndex((h) => h.weak);
  const mentions = firstWeak > 0 ? `<li role="presentation" class="nav-search-group">Mentions “${escHtml(input.value.trim())}”</li>` : "";
  list.innerHTML = hits.length
    ? hits
        .map(
          ({ p }, i) =>
            `${i === firstWeak ? mentions : ""}<li role="option" id="search-hit-${i}" aria-selected="false"><a href="${base}${p.id}/" data-spa data-id="${p.id}" tabindex="-1"><img src="${base}media/covers/${p.id}.webp" alt="" width="32" height="32" /><span><b>${escHtml(p.name)}</b><small>${escHtml(p.kind)} by ${escHtml(p.author)}</small></span></a></li>`,
        )
        .join("")
    : browse();
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  input.removeAttribute("aria-activedescendant");
}
function moveActive(form, step) {
  const input = form.querySelector("input");
  const opts = [...form.querySelectorAll('.nav-search-results [role="option"]')];
  if (!opts.length) return;
  const at = opts.findIndex((o) => o.getAttribute("aria-selected") === "true");
  const next = opts[(at + step + opts.length + (at < 0 && step < 0 ? 1 : 0)) % opts.length];
  for (const o of opts) o.setAttribute("aria-selected", String(o === next));
  input.setAttribute("aria-activedescendant", next.id);
  next.scrollIntoView({ block: "nearest" });
}
document.addEventListener("input", (e) => {
  const form = e.target.closest?.(".nav-search");
  if (form) runSearch(form);
});
document.addEventListener("focusin", (e) => {
  if (!e.target.matches?.(".nav-search input")) return;
  const form = e.target.closest(".nav-search");
  loadIndex(form);
  if (form.querySelector("input").value.trim()) runSearch(form);
});
document.addEventListener("keydown", (e) => {
  const form = e.target.closest?.(".nav-search");
  if (!form) {
    const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
    if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const input = document.querySelector(".nav-search input");
      if (input) {
        e.preventDefault();
        input.focus();
      }
    }
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    moveActive(form, e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "Escape") {
    const input = form.querySelector("input");
    if (!form.querySelector(".nav-search-results").hidden) closeSearch(form);
    else (input.value = ""), input.blur();
  }
});
document.addEventListener("submit", (e) => {
  const form = e.target.closest?.(".nav-search");
  if (!form) return;
  e.preventDefault();
  const pick = form.querySelector('[role="option"][aria-selected="true"] a') ?? form.querySelector('[role="option"] a');
  if (pick) {
    track({ event: "search_select", search_term: form.querySelector("input").value.trim(), plugin: pick.dataset.id });
    closeSearch(form);
    pick.click();
  }
});
document.addEventListener("click", (e) => {
  const form = e.target instanceof Element ? e.target.closest(".nav-search") : null;
  for (const f of document.querySelectorAll(".nav-search")) if (f !== form) closeSearch(f);
  const hit = e.target instanceof Element ? e.target.closest(".nav-search-results a") : null;
  if (hit && form) {
    if (e.isTrusted && hit.dataset.id) track({ event: "search_select", search_term: form.querySelector("input").value.trim(), plugin: hit.dataset.id });
    closeSearch(form);
  }
});

// --- all plugins: show, type, sort ---------------------------------------------------------------------------------

const state = { scope: "featured", type: "", cat: "", sort: "" };
const catOption = (c) => (c ? document.querySelector(`.catalog-bar [data-cat] option[value="${CSS.escape(c)}"]`) : null);
function readQuery() {
  const q = new URLSearchParams(location.search);
  state.scope = ["featured", "all", "liked"].includes(q.get("scope")) ? q.get("scope") : q.get("sort") || q.get("type") || q.get("cat") ? "all" : "featured";
  state.type = ["instrument", "effect"].includes(q.get("type")) ? q.get("type") : "";
  state.cat = catOption(q.get("cat")) ? q.get("cat") : "";
  if (state.cat) state.type = catOption(state.cat).dataset.catType;
  state.sort = ["newest", "popular", "name"].includes(q.get("sort")) ? q.get("sort") : "";
}
function writeQuery() {
  const q = new URLSearchParams();
  if (state.scope !== "featured") q.set("scope", state.scope);
  if (state.type) q.set("type", state.type);
  if (state.cat) q.set("cat", state.cat);
  if (state.sort) q.set("sort", state.sort);
  const s = q.toString();
  history.replaceState(history.state, "", `${location.pathname}${s ? `?${s}` : ""}`);
}
function applyCatalog() {
  const grid = document.querySelector(".catalog-grid");
  if (!grid) return;
  const cards = [...grid.querySelectorAll(".pcard")];
  const by = {
    "": (a, b) => a.dataset.order - b.dataset.order,
    newest: (a, b) => (b.dataset.created || "").localeCompare(a.dataset.created || ""),
    popular: (a, b) => b.dataset.likes - a.dataset.likes || a.dataset.order - b.dataset.order,
    name: (a, b) => a.dataset.name.localeCompare(b.dataset.name),
  }[state.sort];
  const liked = likedIds();
  let shown = 0;
  for (const c of cards.sort(by)) {
    const inScope = state.scope === "all" || (state.scope === "featured" ? c.dataset.featured === "true" : liked.has(c.dataset.id));
    const ok = inScope && (!state.type || c.dataset.type === state.type) && (!state.cat || c.dataset.category === state.cat);
    c.hidden = !ok;
    if (ok) shown++;
    grid.append(c);
  }
  for (const b of document.querySelectorAll(".catalog-bar [data-scope]")) b.setAttribute("aria-pressed", String(b.dataset.scope === state.scope));
  for (const b of document.querySelectorAll(".catalog-bar [data-type]")) b.setAttribute("aria-pressed", String(b.dataset.type === state.type));
  const cat = document.querySelector(".catalog-bar [data-cat]");
  if (cat) cat.value = state.cat;
  const select = document.querySelector(".catalog-bar [data-sort]");
  if (select) select.value = state.sort;
  // "Featured effects 13", "All drum machines 9", "Liked plugins 2".
  const what = state.cat ? catOption(state.cat).dataset.plural : { instrument: "instruments", effect: "effects" }[state.type] ?? "plugins";
  const title = `${{ featured: "Featured", all: "All", liked: "Liked" }[state.scope]} ${what}`;
  const head = document.querySelector(".catalog-title");
  if (head) head.textContent = title;
  const count = document.querySelector(".catalog-count");
  if (count) count.textContent = String(shown);
  const status = document.querySelector("[data-catalog-status]");
  if (status) status.textContent = `${title}: ${shown}`;
  for (const p of document.querySelectorAll(".catalog-empty")) p.hidden = shown > 0 || (p.dataset.empty === "liked") !== (state.scope === "liked" && !liked.size);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".catalog-bar [data-scope], .catalog-bar [data-type]");
  if (!b) return;
  if (b.dataset.scope !== undefined) state.scope = b.dataset.scope;
  else {
    state.type = b.dataset.type;
    if (state.cat && catOption(state.cat).dataset.catType !== state.type) state.cat = "";
  }
  writeQuery();
  applyCatalog();
});
document.addEventListener("change", (e) => {
  if (e.target.matches?.(".catalog-bar [data-cat]")) {
    state.cat = e.target.value;
    if (state.cat) state.type = catOption(state.cat).dataset.catType;
    if (state.cat && state.scope === "featured") state.scope = "all";
  } else if (e.target.matches?.(".catalog-bar [data-sort]")) {
    state.sort = e.target.value;
    if (state.sort && state.scope === "featured") state.scope = "all";
  } else return;
  writeQuery();
  applyCatalog();
});

// --- tutorials: the frame as tall as its player, and "Set it for me" ----------------------------------------------

const tutorialFrame = () => document.querySelector(".tutorial-player iframe");
window.addEventListener("message", (e) => {
  const frame = tutorialFrame();
  const d = e.data;
  if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin || d?.np !== "a-plugins" || d.t !== "height") return;
  if (d.h > 0) frame.style.height = `${d.h}px`;
});
document.addEventListener("click", (e) => {
  const button = e.target.closest?.("button[data-set]");
  const frame = tutorialFrame();
  if (!button || !frame?.contentWindow) return;
  frame.contentWindow.postMessage({ np: "a-plugins", t: "set", values: JSON.parse(button.dataset.set) }, location.origin);
  const label = button.dataset.label || button.textContent;
  button.dataset.label = label;
  button.textContent = button.dataset.done;
  clearTimeout(button.reset);
  button.reset = setTimeout(() => (button.textContent = label), 2500);
});

// --- conversions ----------------------------------------------------------------------------------------------------

document.addEventListener(
  "click",
  (e) => {
    const open = e.target.closest?.("a[data-cta]");
    if (open) track({ event: "open_studio", open_studio_type: "New Project", new_project: true, plugin: open.dataset.cta, embedded: document.body.classList.contains("embedded") });
    const add = e.target.closest?.("button[data-add]");
    if (add) track({ event: "add_to_project", plugin: document.querySelector(".player[data-device]")?.dataset.device });
  },
  true,
);

// --- every page, and again whenever navigate.js swapped the content ------------------------------------------------

function refresh() {
  paintLikes();
  paintScope();
}
readQuery();
applyCatalog();
refresh();
new MutationObserver(refresh).observe(document.body, { childList: true });
for (const id of ["device-content"]) {
  const el = document.getElementById(id);
  if (el?.parentNode) new MutationObserver(refresh).observe(el.parentNode, { childList: true });
}
if (window.self !== window.top) document.documentElement.classList.add("in-frame");
