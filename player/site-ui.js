// What every page does besides the player: likes (kept in this browser, and on Audiotool when the visitor is signed in
// there through "Open in Audiotool"), the menus' featured/all switch, filtering and sorting on the all-plugins page,
// copy buttons, and the conversions for analytics (dataLayer, read by Audiotool's tag manager).

const LIKES = "aplugins.likes";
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

/** Plugin ids (the registry's) this browser likes, with the site id for the all-plugins page's "Liked". */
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

function paintLikes(scope = document) {
  for (const b of scope.querySelectorAll("[data-like]")) {
    const on = !!likes[b.dataset.like];
    b.setAttribute("aria-pressed", String(on));
    const n = Number(b.dataset.likes || 0) + (on ? 1 : 0);
    const label = b.querySelector(".like-n");
    if (label) label.textContent = n ? String(n) : "";
  }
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
});
document.addEventListener("click", (e) => {
  const inside = e.target instanceof Element ? e.target.closest("details.nav-menu, details.embed") : null;
  for (const d of document.querySelectorAll("details.nav-menu[open], details.embed[open]")) if (d !== inside) d.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") for (const d of document.querySelectorAll("details.nav-menu[open], details.embed[open]")) d.open = false;
});

// --- all plugins: show, type, sort ---------------------------------------------------------------------------------

const state = { scope: "featured", type: "", sort: "" };
function readQuery() {
  const q = new URLSearchParams(location.search);
  state.scope = ["featured", "all", "liked"].includes(q.get("scope")) ? q.get("scope") : q.get("sort") || q.get("type") ? "all" : "featured";
  state.type = ["instrument", "effect"].includes(q.get("type")) ? q.get("type") : "";
  state.sort = ["newest", "popular", "name"].includes(q.get("sort")) ? q.get("sort") : "";
}
function writeQuery() {
  const q = new URLSearchParams();
  if (state.scope !== "featured") q.set("scope", state.scope);
  if (state.type) q.set("type", state.type);
  if (state.sort) q.set("sort", state.sort);
  const s = q.toString();
  history.replaceState(history.state, "", `${location.pathname}${s ? `?${s}` : ""}`);
}
function applyCatalog() {
  const grid = document.querySelector(".catalog-grid");
  if (!grid) return;
  const cards = [...grid.querySelectorAll(".pcard")];
  const liked = new Set(Object.values(likes));
  const by = {
    "": (a, b) => a.dataset.order - b.dataset.order,
    newest: (a, b) => (b.dataset.created || "").localeCompare(a.dataset.created || ""),
    popular: (a, b) => b.dataset.likes - a.dataset.likes || a.dataset.order - b.dataset.order,
    name: (a, b) => a.dataset.name.localeCompare(b.dataset.name),
  }[state.sort];
  let shown = 0;
  for (const c of cards.sort(by)) {
    const ok = (state.scope === "all" || (state.scope === "featured" && c.dataset.featured === "true") || (state.scope === "liked" && liked.has(c.dataset.id))) && (!state.type || c.dataset.type === state.type);
    c.hidden = !ok;
    if (ok) shown++;
    grid.append(c);
  }
  for (const b of document.querySelectorAll(".catalog-bar [data-scope]")) b.setAttribute("aria-pressed", String(b.dataset.scope === state.scope));
  for (const b of document.querySelectorAll(".catalog-bar [data-type]")) b.setAttribute("aria-pressed", String(b.dataset.type === state.type));
  const select = document.querySelector(".catalog-bar [data-sort]");
  if (select) select.value = state.sort;
  const count = document.querySelector(".catalog-count");
  if (count) count.textContent = `${shown} plugin${shown === 1 ? "" : "s"}`;
  const empty = document.querySelector(".catalog-empty");
  if (empty) empty.hidden = shown > 0;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".catalog-bar [data-scope], .catalog-bar [data-type]");
  if (!b) return;
  if (b.dataset.scope !== undefined) state.scope = b.dataset.scope;
  else state.type = b.dataset.type;
  writeQuery();
  applyCatalog();
});
document.addEventListener("change", (e) => {
  if (!e.target.matches?.(".catalog-bar [data-sort]")) return;
  state.sort = e.target.value;
  if (state.sort && state.scope === "featured") state.scope = "all";
  writeQuery();
  applyCatalog();
});

// --- copy buttons and conversions ----------------------------------------------------------------------------------

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-copy]");
  if (!b) return;
  const field = document.querySelector(b.dataset.copy);
  if (!field) return;
  field.select();
  navigator.clipboard?.writeText(field.value).catch(() => document.execCommand("copy"));
  const label = b.textContent;
  b.textContent = "Copied";
  setTimeout(() => (b.textContent = label), 1500);
  track({ event: b.dataset.copy.startsWith("#embed") ? "embed_copy" : "prompt_copy", plugin: document.querySelector(".player[data-device]")?.dataset.device });
});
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
