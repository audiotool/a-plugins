// The site: a page for every public NXS plugin on Audiotool (scripts/model.mjs: the curated ones from data.mjs, the rest
// from the registry snapshot scripts/catalog.json) that plays the real plugin at the top, then its text, a guided tour
// or its interface, the specifications and related devices; plus the start page with the plugin of the day, every
// plugin with sorting, the packs, tutorials, the guide to building plugins and the sitemap
// (scripts/pages.mjs).
//
//   node scripts/build.mjs                 everything
//   node scripts/build.mjs --only=a,b      these devices from scratch, the others from the last build
//   node scripts/build.mjs --pages         only the pages, every device from the last build
//   ... --no-share-images                  keep the share images from the last build (no Chrome needed with --pages;
//                                          the Pages workflow builds this way each day for the plugin of the day)
//   A_PLUGINS_DATE=2026-12-01 ...          the day the plugin of the day is picked for (default: today)
//
// - Each plugin's pinned asset from Audiotool's public plugin registry (cached in /tmp/a-plugins-cache), split into
//   site/play/devices/<id>-<asset>.dsp.bin, .ui.bin and <id>.json. A newer live asset is reported, not taken: pin it
//   in the data file. Nitida WT comes from the Nitida site next to this repo (its build with the start preset).
// - The player from player/ into site/play/.
// - In headless Chrome (Playwright from /tmp/lumen-demo): the size each interface reports, the start sound (the
//   data's `start` clicks), and one screenshot per tour step with the step's box lit (site/tours/).
// - The pages, with each plugin's cover from the registry (site/media/covers/) and its "Open in Audiotool" button: a
//   new project with the device as set on the page (player/studio.js, where the sign-in can return: LOGIN_ORIGINS),
//   else the device's template (scripts/templates.json, scripts/templates.mjs) or, until it has one, its plugin page,
//   the first time through Audiotool's sign-up or sign-in (player/open.js).
//
// The loops for the effects come from scripts/samples.mjs. Generated files are committed; hosting needs no build.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { normalize } from "../player/host.js";
import { LOOPS, MOVED, ORIGIN, PACKS } from "./data.mjs";
import { ALL, ids } from "./model.mjs";
import { esc, makePages } from "./pages.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const site = join(root, "site");
const playOut = join(site, "play");
const devicesOut = join(playOut, "devices");
const toursOut = join(site, "tours");
const coversOut = join(site, "media", "covers");
const nitidaSite = resolve(root, "..", "Plugin_Test", "site");
const CACHE = "/tmp/a-plugins-cache";
const RPC = "https://rpc.audiotool.com";
const TOUR_WIDTH = 1242;
const TOUR_QUALITY = 0.8;
/** Squarish interfaces would grow taller than a screen at the content's width. */
const MAX_PLAYER_HEIGHT = 640;
/** Audiotool Studio grants a device at most this width (as player/main.js). */
const STUDIO_MAX_WIDTH = 1600;

const pluginUrl = (d) => `https://www.audiotool.com/plugin/${d.plugin}`;
const templates = existsSync(join(root, "scripts", "templates.json")) ? JSON.parse(readFileSync(join(root, "scripts", "templates.json"), "utf8")) : {};
const templateOf = (id) => ALL[id].template ?? templates[id] ?? null;
// Audiotool's own devices (local) have no plugin page: without a template their button opens the studio.
const openUrl = (id) => (templateOf(id) ? `https://www.audiotool.com/studio?template=${templateOf(id)}` : ALL[id].local ? "https://www.audiotool.com/studio" : pluginUrl(ALL[id]));
async function rpc(method, body) {
  const res = await fetch(`${RPC}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  return res.json();
}

/** The plugin as the registry lists it, its cover, and its pinned .fmx (downloaded once; not for Nitida devices). */
async function fetchPlugin(id, d) {
  if (d.local) {
    rmSync(join(coversOut, `${id}.webp`), { force: true });
    return { cover: `media/covers/${id}.webp`, fmx: JSON.parse(readFileSync(resolve(root, d.local), "utf8")) };
  }
  const { plugin } = await rpc("audiotool.plugin.v1.PluginService/GetPlugin", { name: `plugins/${d.plugin}` });
  const live = plugin.currentAsset?.split("/")[1];
  if (live !== d.asset) console.warn(`${id}: Audiotool now serves asset ${live}; the page stays on ${d.asset} until the data file pins the new one`);
  // The CDN serves covers same-site only, so the pages carry their own copy.
  const cover = `media/covers/${id}.webp`;
  if (plugin.imageUrl) {
    const res = await fetch(plugin.imageUrl);
    if (!res.ok) throw new Error(`${id}: cover HTTP ${res.status}`);
    writeFileSync(join(coversOut, `${id}.webp`), Buffer.from(await res.arrayBuffer()));
  } else rmSync(join(coversOut, `${id}.webp`), { force: true });
  if (d.nitida) return { cover, fmx: null };
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${d.asset}.fmx`);
  if (!existsSync(file)) {
    const fmx = await fetch(`https://cdn.audiotool.com/plugins/${d.asset}/plugin.fmx`);
    if (!fmx.ok) throw new Error(`${id}: plugin.fmx HTTP ${fmx.status}`);
    writeFileSync(file, Buffer.from(await fmx.arrayBuffer()));
  }
  return { cover, fmx: JSON.parse(readFileSync(file, "utf8")) };
}

const PARAM_KEYS = ["id", "min", "max", "default", "step", "curve"];

const removeOld = (id, keep) => {
  for (const name of readdirSync(devicesOut)) if (name.startsWith(`${id}-`) && !keep.includes(name)) rmSync(join(devicesOut, name));
};

/** A native port's factory presets (presets.json: names and plain values by parameter name) as [id, plain value] pairs. */
function presetsOf(id, file, params) {
  const byName = new Map(params.map((p) => [p.name, p]));
  return JSON.parse(readFileSync(file, "utf8")).presets.map((preset) => {
    const values = Object.entries(preset.params ?? {}).map(([name, v]) => {
      const p = byName.get(name);
      if (!p) throw new Error(`${id}: preset "${preset.name}" sets unknown parameter "${name}"`);
      if (!Number.isFinite(v) || v < Math.min(p.min, p.max) || v > Math.max(p.min, p.max)) throw new Error(`${id}: preset "${preset.name}": ${name} = ${v} is outside ${p.min}..${p.max}`);
      return [p.id, v];
    });
    return preset.state === undefined ? { name: preset.name, values } : { name: preset.name, values, state: preset.state };
  });
}

/** The data's `values` (parameter name → plain value) as normalized start values by parameter id. */
function valuesOf(id, values = {}, params) {
  return Object.fromEntries(Object.entries(values).map(([name, v]) => {
    const p = params.find((q) => q.name === name);
    if (!p) throw new Error(`${id}: start value for unknown parameter "${name}"`);
    return [p.id, normalize(p, v)];
  }));
}

function writeDevice(id, d, fmx, start) {
  const meta = typeof fmx.metadata === "string" ? JSON.parse(fmx.metadata) : fmx.metadata;
  const dsp = Buffer.from(fmx.wasm, "base64");
  const ui = Buffer.from(fmx.html, "base64");
  const stem = `${id}-${d.asset.slice(0, 8)}`;
  removeOld(id, [`${stem}.dsp.bin`, `${stem}.ui.bin`]);
  writeFileSync(join(devicesOut, `${stem}.dsp.bin`), dsp);
  writeFileSync(join(devicesOut, `${stem}.ui.bin`), ui);
  const params = meta.params.map((p) => {
    const o = Object.fromEntries(PARAM_KEYS.map((k) => [k, p[k]]));
    if (p.stepped || (p.choices && p.choices.length)) o.stepped = true;
    return o;
  });
  const manifest = { id, name: fmx.name, type: fmx.type, version: d.asset, dsp: `${stem}.dsp.bin`, ui: `${stem}.ui.bin`, bytes: { dsp: dsp.length, ui: ui.length }, params };
  if (d.crop) manifest.crop = d.crop;
  const startValues = { ...(start?.values ?? {}), ...valuesOf(id, d.values, meta.params) };
  if (Object.keys(startValues).length) manifest.start = startValues;
  const state = start?.state ?? d.state;
  if (state !== undefined) manifest.customState = state;
  if (d.presetsFile) manifest.presets = presetsOf(id, d.presetsFile, meta.params);
  writeFileSync(join(devicesOut, `${id}.json`), JSON.stringify(manifest));
  return manifest;
}

/** Nitida's own build of the device (start preset included) and its finished tour, from the Nitida site. */
function copyNitida(id, d) {
  const src = JSON.parse(readFileSync(join(nitidaSite, "play", "devices", `${d.nitida.device}.json`), "utf8"));
  const stem = `${id}-n${src.version}`;
  removeOld(id, [`${stem}.dsp.bin`, `${stem}.ui.bin`]);
  cpSync(join(nitidaSite, "play", "devices", src.dsp), join(devicesOut, `${stem}.dsp.bin`));
  cpSync(join(nitidaSite, "play", "devices", src.ui), join(devicesOut, `${stem}.ui.bin`));
  const manifest = { ...src, id, dsp: `${stem}.dsp.bin`, ui: `${stem}.ui.bin` };
  writeFileSync(join(devicesOut, `${id}.json`), JSON.stringify(manifest));
  const tour = JSON.parse(readFileSync(join(nitidaSite, "tours", `${d.nitida.tour}.json`), "utf8"));
  rmSync(join(toursOut, id), { recursive: true, force: true });
  cpSync(join(nitidaSite, "tours", d.nitida.tour), join(toursOut, id), { recursive: true });
  tour.device = id;
  tour.name = d.name;
  for (const s of tour.steps) s.image = s.image.replace(new RegExp(`^${d.nitida.tour}/`), `${id}/`);
  writeFileSync(join(toursOut, `${id}.json`), JSON.stringify(tour, null, 2) + "\n");
  const html = gunzipSync(readFileSync(join(devicesOut, `${stem}.ui.bin`))).toString();
  return { manifest, html, tour: { steps: tour.steps.length, ratio: `${tour.size.width} / ${tour.size.height}` } };
}

// --- headless host: size, start sound, tour shots ---------------------------------------------------------------

/** The frame's bootstrap (as in player/host.js, without audio): Studio's globals, messages to the page. */
function captureBoot(initialParams, customState) {
  window.__spaceMeta = customState === null ? { initialParams } : { initialParams, customState };
  window.IPlugSendMsg = (m) => parent.postMessage({ np: "ui", m }, "*");
  addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.np !== "host") return;
    if (d.t === "cs") window.__vstOnCustomState?.(d.v);
    else if (d.t === "tr") window.__vstOnTransport?.(d.v);
    else if (d.t === "st") window.__vstOnState?.(d.v);
  });
}

function captureHost(html, initialParams, customState) {
  const boot = `<script>(${captureBoot.toString()})(${JSON.stringify(initialParams)}, ${JSON.stringify(customState ?? null)});</script>`;
  const m = /<head[^>]*>/i.exec(html);
  const doc = m ? html.slice(0, m.index + m[0].length) + boot + html.slice(m.index + m[0].length) : boot + html;
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#111">
<div id="c" style="position:relative;overflow:hidden;width:1200px;height:800px"><iframe id="f" sandbox="allow-scripts" style="position:absolute;border:0;left:0;top:0;width:1200px;height:800px"></iframe><div id="hole" hidden style="position:absolute;border-radius:8px;box-shadow:0 0 0 4000px rgba(0,0,0,.58);outline:2px solid var(--a);outline-offset:0"></div></div>
<script>
const f = document.getElementById("f");
window.__size = null; window.__values = {}; window.__state = undefined;
const reply = (msg) => f.contentWindow.postMessage({ np: "host", ...msg }, "*");
addEventListener("message", (e) => {
  const d = e.data;
  if (!d || e.source !== f.contentWindow) return;
  if (d.type === "resize" && d.width > 0 && d.height > 0) window.__size = [d.width, d.height];
  if (d.np !== "ui" || !d.m) return;
  const m = d.m;
  if (m.msg === "SPVFUI") window.__values[m.paramIdx] = Number(m.value);
  else if (m.msg === "vstSetCustomState") { try { window.__state = JSON.parse(m.state); } catch { window.__state = m.state; } }
  else if (m.msg === "vstGetCustomState") reply({ t: "cs", v: window.__state ?? ${JSON.stringify(customState ?? null).replace(/<\//g, "<\\/")} });
  else if (m.msg === "vstGetTransport") reply({ t: "tr", v: { tempo: 120, ppqPos: 0, samplePos: 0, samplesPerBeat: 24000, isPlaying: false, timeSigNumerator: 4, timeSigDenominator: 4 } });
  else if (m.msg === "vstGetState") reply({ t: "st", v: { host: "web", api: "fmx", sampleRate: 48000, maxBlockSize: 128, isOffline: false } });
});
f.srcdoc = ${JSON.stringify(doc).replace(/<\//g, "<\\/")};
</script></body></html>`;
}

const CURVE_POW = { squared: 2, cubed: 3, sqrt: 0.5, cbrt: 1 / 3 };
function normalizeDefault(p) {
  const v = p.default;
  let n;
  if (p.curve === "exponential") {
    const lo = p.min <= 0 ? 1e-8 : p.min;
    n = (Math.log(v) - Math.log(lo)) / Math.log(p.max / lo);
  } else {
    const span = p.max - p.min;
    n = span === 0 ? 0 : Math.pow((v - p.min) / span, 1 / (CURVE_POW[p.curve] ?? 1));
  }
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

async function openHost(browser, tmp, id, html, manifest, start) {
  const initial = Object.fromEntries(manifest.params.map((p) => [p.id, normalizeDefault(p)]));
  Object.assign(initial, manifest.start ?? {});
  if (start) Object.assign(initial, start.values);
  const file = join(tmp, `${id}-${start ? "start" : "plain"}.html`);
  writeFileSync(file, captureHost(html, initial, start?.state ?? manifest.customState));
  const page = await browser.newPage({ viewport: { width: 2400, height: 1600 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`file://${file}`);
  // An interface that never reports its size gets the plugin contract's default.
  await page.waitForFunction(() => window.__size, null, { timeout: 15000 }).catch(() => page.evaluate(() => (window.__size = [800, 600])));
  await page.waitForTimeout(1500);
  const [w, h] = await page.evaluate(() => window.__size);
  return { page, size: [Math.min(w, STUDIO_MAX_WIDTH), h], errors };
}

/** An interface that draws only part of the size it reports (a fixed layout in the top left, the rest transparent
 *  page): the crop to the part it draws, or null. */
async function autoCrop(page, size) {
  await layoutHost(page, size);
  await page.evaluate(() => (document.getElementById("c").style.background = "#f0f"));
  await page.waitForTimeout(300);
  const png = await page.locator("#c").screenshot({ type: "png" });
  await page.evaluate(() => (document.getElementById("c").style.background = ""));
  const box = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const { width: w, height: h } = bmp;
    const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, w, h).data;
    const at = (x, y) => (y * w + x) * 4;
    // Only where the page is transparent does the host's magenta show, darkened at most by a shadow; an interface's own
    // background keeps its margins.
    const blank = (x, y) => {
      const i = at(x, y);
      return px[i + 1] < 40 && px[i] > 90 && Math.abs(px[i] - px[i + 2]) < 24;
    };
    for (let y = h - 16; y < h; y++) for (let x = w - 16; x < w; x++) if (!blank(x, y)) return null;
    let right = 0, bottom = 0, left = w, top = h;
    for (let y = 0; y < h; y += 2)
      for (let x = 0; x < w; x += 2)
        if (!blank(x, y)) {
          if (x > right) right = x;
          if (y > bottom) bottom = y;
          if (x < left) left = x;
          if (y < top) top = y;
        }
    return right > left ? { left, top, right: right + 2, bottom: bottom + 2, w, h } : null;
  }, png.toString("base64"));
  if (!box) return null;
  const k = box.w / size[0];
  const crop = [box.left, box.top, box.w - box.right, box.h - box.bottom].map((v) => Math.max(0, Math.floor(v / k)));
  const keptW = size[0] - crop[0] - crop[2];
  const keptH = size[1] - crop[1] - crop[3];
  return keptW * keptH < 0.85 * size[0] * size[1] ? crop : null;
}

/** Sizes the host to the interface (cropped like on the page) and clicks the start clicks; returns the values sent. */
async function recordStart(page, size, d) {
  await layoutHost(page, size, d.crop);
  await page.evaluate(() => {
    window.__values = {};
    window.__state = undefined;
  });
  const frame = page.frames()[1];
  for (const [x, y] of d.start.click) {
    await frame.evaluate(([x, y]) => {
      const t = document.elementFromPoint(x, y);
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) t?.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true }));
    }, [x, y]);
    await page.waitForTimeout(600);
  }
  return page.evaluate(() => ({ values: window.__values, state: window.__state }));
}

async function layoutHost(page, [w, h], crop = [0, 0, 0, 0]) {
  const [cl, ct, cr, cb] = crop;
  await page.evaluate(
    ({ w, h, cl, ct, cw, ch }) => {
      Object.assign(document.getElementById("c").style, { width: `${cw}px`, height: `${ch}px` });
      Object.assign(document.getElementById("f").style, { width: `${w}px`, height: `${h}px`, left: `${-cl}px`, top: `${-ct}px` });
    },
    { w, h, cl, ct, cw: w - cl - cr, ch: h - ct - cb },
  );
  await page.waitForTimeout(400);
}

async function shootTour(page, id, d, size) {
  const [w, h] = size;
  const [cl, ct, cr, cb] = d.crop ?? [0, 0, 0, 0];
  const cw = w - cl - cr;
  const ch = h - ct - cb;
  await layoutHost(page, size, d.crop);
  const dir = join(toursOut, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const box = page.locator("#c");
  const steps = [];
  let dims = null;
  let bytes = 0;
  for (let i = 0; i < d.tour.length; i++) {
    const s = d.tour[i];
    const hole = s.box ? { x: s.box[0] - cl, y: s.box[1] - ct, w: s.box[2], h: s.box[3] } : null;
    await page.evaluate(
      ({ hole, accent }) => {
        const el = document.getElementById("hole");
        el.style.setProperty("--a", accent);
        el.hidden = !hole;
        if (hole) Object.assign(el.style, { left: `${hole.x}px`, top: `${hole.y}px`, width: `${hole.w}px`, height: `${hole.h}px` });
      },
      { hole, accent: d.accent ?? "#6ad0e5" },
    );
    await page.waitForTimeout(120);
    const png = await box.screenshot({ type: "png" });
    const webp = await page.evaluate(
      async ({ b64, width, quality }) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const w = Math.min(width, bmp.width);
        const h = Math.round((bmp.height * w) / bmp.width);
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bmp, 0, 0, w, h);
        const blob = await canvas.convertToBlob({ type: "image/webp", quality });
        if (blob.type !== "image/webp") return null;
        const buf = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode(...buf.subarray(k, k + 0x8000));
        return { b64: btoa(s), w, h };
      },
      { b64: png.toString("base64"), width: TOUR_WIDTH, quality: TOUR_QUALITY },
    );
    if (!webp) throw new Error("this Chrome cannot encode WebP");
    const buf = Buffer.from(webp.b64, "base64");
    writeFileSync(join(dir, `${i}.webp`), buf);
    bytes += buf.length;
    dims ??= { width: webp.w, height: webp.h };
    const pct = (n, of) => Math.round((n / of) * 10000) / 100;
    steps.push({
      title: s.title,
      body: s.body,
      viewLabel: i === 0 ? "Overview" : d.name,
      image: `${id}/${i}.webp`,
      hole: hole ? { x: pct(hole.x, cw), y: pct(hole.y, ch), w: pct(hole.w, cw), h: pct(hole.h, ch) } : null,
    });
  }
  writeFileSync(join(toursOut, `${id}.json`), JSON.stringify({ device: id, name: d.name, source: d.local ? `${d.local} · ${d.asset}` : `plugins/${d.plugin} · pluginAssets/${d.asset}`, size: dims, steps }, null, 2) + "\n");
  return { steps: steps.length, bytes, ratio: `${dims.width} / ${dims.height}` };
}

/** A plugin published without a cover gets the middle of its interface as one. */
async function coverFromShot(page, id) {
  const b64 = await page.evaluate(async (src) => {
    const bmp = await createImageBitmap(await (await fetch(src)).blob());
    const side = Math.min(bmp.width, bmp.height);
    const canvas = new OffscreenCanvas(300, 300);
    canvas.getContext("2d").drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 300, 300);
    const buf = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality: 0.85 })).arrayBuffer());
    let s = "";
    for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode(...buf.subarray(k, k + 0x8000));
    return btoa(s);
  }, dataUrl(join(toursOut, id, "0.webp"), "image/webp"));
  writeFileSync(join(coversOut, `${id}.webp`), Buffer.from(b64, "base64"));
}

// --- share images -----------------------------------------------------------------------------------------------------

const OG_W = 1200;
const OG_H = 630;
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
const FONTS = `@font-face{font-family:L;src:url(https://cdn.audiotool.com/tribe-media/fonts/lexend-deca/LexendDeca-VariableFont_wght.ttf)}`;

/** A 1200 × 630 picture for links shared to social sites: the interface, the name, what it is. */
function ogHtml({ shot, icon, title, kicker, line }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FONTS}
*{box-sizing:border-box;margin:0}body{width:${OG_W}px;height:${OG_H}px;background:#121116;color:#f7fbff;font-family:L,"Lexend Deca",system-ui,sans-serif;overflow:hidden;position:relative}
.shot{position:absolute;left:56px;right:56px;top:48px;height:356px;display:flex;align-items:center;justify-content:center}
.shot img{max-width:100%;max-height:100%;border-radius:12px;box-shadow:0 24px 64px rgba(0,0,0,.6)}
.bar{position:absolute;left:56px;right:56px;bottom:44px;display:flex;align-items:center;gap:24px}
.icon{width:120px;height:120px;border-radius:20px;flex:none}
.k{font-size:22px;letter-spacing:.14em;text-transform:uppercase;color:#6ad0e5}
.t{font-size:58px;line-height:1.05;letter-spacing:-.02em;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:820px}
.l{font-size:24px;color:#b8c1cd;margin-top:8px}
.brand{position:absolute;right:56px;bottom:52px;font-size:22px;color:#8e9aa9}
</style></head><body>${shot ? `<div class="shot"><img src="${shot}"></div>` : ""}<div class="bar">${icon ? `<img class="icon" src="${icon}">` : ""}<div><div class="k">${esc(kicker)}</div><div class="t">${esc(title)}</div><div class="l">${esc(line)}</div></div></div><div class="brand">a-plugins · Audiotool</div></body></html>`;
}

async function writeOg(page, name, parts) {
  await page.setContent(ogHtml(parts), { waitUntil: "load" });
  await page.waitForTimeout(150);
  writeFileSync(join(ogOut, `${name}.jpg`), await page.screenshot({ type: "jpeg", quality: 82 }));
}

// --- build ---------------------------------------------------------------------------------------------------------

const fileHash = (...paths) => {
  const h = createHash("sha1");
  for (const p of paths) h.update(readFileSync(p));
  return h.digest("hex").slice(0, 8);
};

const args = process.argv.slice(2);
const pagesOnly = args.includes("--pages");
const shareImages = !args.includes("--no-share-images");
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const ogOut = join(site, "media", "og");
for (const dir of [devicesOut, toursOut, coversOut, ogOut]) mkdirSync(dir, { recursive: true });
writeFileSync(join(site, ".nojekyll"), "");

const common = { bundle: true, minify: true, target: ["es2020"], legalComments: "none", logLevel: "warning" };
const src = join(root, "player");
await build({ ...common, entryPoints: [join(src, "main.js")], outfile: join(playOut, "player.js"), format: "iife" });
await build({ ...common, entryPoints: [join(src, "fmx-processor.js")], outfile: join(playOut, "fmx-processor.js"), format: "esm" });
await build({ ...common, entryPoints: [join(src, "studio.js")], outfile: join(playOut, "studio.js"), format: "iife" });
await build({ ...common, entryPoints: [join(src, "site-ui.js")], outfile: join(site, "site-ui.js"), format: "iife" });
await build({ ...common, entryPoints: [join(src, "player.css")], outfile: join(playOut, "player.css") });
const versions = {
  player: fileHash(...["player.js", "fmx-processor.js", "studio.js", "player.css"].map((n) => join(playOut, n)), ...Object.keys(LOOPS).map((k) => join(site, "media", "loops", `${k}.m4a`))),
  css: fileHash(join(site, "site.css")),
  own: fileHash(join(site, "a-plugins.css")),
  tour: fileHash(join(site, "tour.js")),
  ui: fileHash(join(site, "site-ui.js")),
};

/** What the last build learned about each device (size, tour), so --pages and --only can skip the headless host. */
const buildFile = join(playOut, "build.json");
const previous = existsSync(buildFile) ? JSON.parse(readFileSync(buildFile, "utf8")).devices ?? {} : {};
const infos = {};
const reuse = (id) => {
  const p = previous[id];
  if (!p?.manifest || !p.tour || p.asset !== ALL[id].asset || !existsSync(join(devicesOut, `${id}.json`))) return false;
  infos[id] = { manifest: p.manifest, size: p.size, cover: `media/covers/${id}.webp`, tour: p.tour };
  refreshTourText(id);
  return true;
};
/** A reused tour keeps its shots but takes the data's current step texts (Nitida's tours come with their own). */
function refreshTourText(id) {
  const d = ALL[id];
  const file = join(toursOut, `${id}.json`);
  if (d.nitida || !d.tour || !existsSync(file)) return;
  const tour = JSON.parse(readFileSync(file, "utf8"));
  if (tour.steps.length !== d.tour.length) return;
  let changed = false;
  tour.steps.forEach((s, i) => {
    const { title, body } = d.tour[i];
    if (s.title !== title || s.body !== body) Object.assign(s, { title, body }), (changed = true);
  });
  if (changed) writeFileSync(file, JSON.stringify(tour, null, 2) + "\n");
}
const todo = pagesOnly ? [] : ids.filter((id) => !(only ? !only.includes(id) && reuse(id) : false));
if (pagesOnly || only) {
  const stale = ids.filter((id) => !todo.includes(id) && !reuse(id) && previous[id]);
  if (stale.length) console.warn(`left out, changed since the last build (rebuild with --only=${stale.join(",")}): ${stale.join(", ")}`);
}

const failed = [];
if (todo.length) {
  const fetched = {};
  for (const id of todo) {
    try {
      fetched[id] = await fetchPlugin(id, ALL[id]);
    } catch (err) {
      failed.push(`${id} (${err.message})`);
    }
  }
  const { chromium } = await import("/tmp/lumen-demo/node_modules/playwright/index.mjs");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const tmp = mkdtempSync("/tmp/a-plugins-build-");
  for (const id of todo) {
    if (!fetched[id]) continue;
    const d = ALL[id];
    const { fmx, cover } = fetched[id];
    try {
      if (d.nitida) {
        const { manifest, html, tour } = copyNitida(id, d);
        const host = await openHost(browser, tmp, id, html, manifest, null);
        await host.page.close();
        infos[id] = { manifest, size: host.size, cover, tour };
        console.log(`${id}: Nitida v${manifest.version} ${host.size.join("×")}, tour ${tour.steps} steps (from the Nitida site)`);
        continue;
      }
      const html = gunzipSync(Buffer.from(fmx.html, "base64")).toString();
      let manifest = writeDevice(id, d, fmx, null);
      let start = null;
      let host = await openHost(browser, tmp, id, html, manifest, null);
      if (!d.crop) {
        const crop = await autoCrop(host.page, host.size);
        if (crop) {
          d.crop = crop;
          manifest = writeDevice(id, d, fmx, null);
          console.log(`${id}: draws ${host.size[0] - crop[0] - crop[2]}×${host.size[1] - crop[1] - crop[3]} of ${host.size.join("×")}, cropped`);
        }
      }
      if (d.start) {
        start = await recordStart(host.page, host.size, d);
        await host.page.close();
        manifest = writeDevice(id, d, fmx, start);
        host = await openHost(browser, tmp, id, html, manifest, start);
        // Clicks that only change the view (a browser over the panel) are made again for the tour shots.
        if (d.start.tour) await recordStart(host.page, host.size, d);
      }
      const tour = await shootTour(host.page, id, d, host.size);
      if (!existsSync(join(coversOut, `${id}.webp`))) await coverFromShot(host.page, id);
      await host.page.close();
      infos[id] = { manifest, size: host.size, cover, tour };
      const startNote = start ? `, start sound ${Object.keys(start.values).length} values${start.state !== undefined ? " + state" : ""}` : "";
      console.log(`${id}: ${d.asset.slice(0, 8)} ${host.size.join("×")}, ${((manifest.bytes.dsp + manifest.bytes.ui) / 1e6).toFixed(2)} MB, tour ${tour.steps} steps ${(tour.bytes / 1024).toFixed(0)} KB${startNote}${host.errors.length ? `, page errors: ${host.errors.join(" | ").slice(0, 200)}` : ""}`);
    } catch (err) {
      failed.push(`${id} (${String(err.message).split("\n")[0]})`);
    }
  }
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}

const today = process.env.A_PLUGINS_DATE ?? new Date().toISOString().slice(0, 10);
const tourOf = (id) => JSON.parse(readFileSync(join(toursOut, `${id}.json`), "utf8"));
const { pages, live } = makePages({ infos, versions, openUrl, today, tourOf, maxPlayerHeight: MAX_PLAYER_HEIGHT });

// Share images: every device processed now or without one yet, and the site's own pages.
if (shareImages) {
  const need = live.filter((id) => todo.includes(id) || !existsSync(join(ogOut, `${id}.jpg`)));
  const { chromium } = await import("/tmp/lumen-demo/node_modules/playwright/index.mjs");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: OG_W, height: OG_H } });
  const icon = (id) => dataUrl(join(coversOut, `${id}.webp`), "image/webp");
  for (const id of need) {
    const d = ALL[id];
    await writeOg(page, id, { shot: dataUrl(join(toursOut, id, "0.webp"), "image/webp"), icon: icon(id), kicker: `Free ${d.kind}`, title: d.name, line: `by ${d.author} · play it in your browser` });
  }
  const pick = live.find((id) => ALL[id].featured) ?? live[0];
  await writeOg(page, "home", { shot: dataUrl(join(toursOut, pick, "0.webp"), "image/webp"), icon: null, kicker: `${live.length} free plugins`, title: "Free synths and effects for your browser", line: "Play them here, open them in Audiotool" });
  for (const [k, p] of Object.entries(PACKS)) {
    const list = p.ids.filter((i) => infos[i]).slice(0, 4);
    const strip = `<div style="display:flex;gap:20px">${list.map((i) => `<img src="${icon(i)}" style="width:200px;height:200px;border-radius:24px">`).join("")}</div>`;
    await page.setContent(ogHtml({ shot: null, icon: null, kicker: `Plugin pack by ${p.by}`, title: p.name, line: `${p.ids.filter((i) => infos[i]).length} free plugins, playable in your browser` }).replace("<body>", `<body><div class="shot" style="top:60px;height:300px">${strip}</div>`), { waitUntil: "load" });
    writeFileSync(join(ogOut, `pack-${k}.jpg`), await page.screenshot({ type: "jpeg", quality: 82 }));
  }
  await browser.close();
  if (need.length) console.log(`share images: ${need.length} devices, start page, ${Object.keys(PACKS).length} packs`);
}

for (const name of readdirSync(toursOut)) {
  const id = name.replace(/\.json$/, "");
  if (name !== "links.json" && !live.includes(id)) rmSync(join(toursOut, name), { recursive: true, force: true });
}
writeFileSync(join(toursOut, "links.json"), JSON.stringify(Object.fromEntries(live.map((id) => [id, openUrl(id)])), null, 2) + "\n");
writeFileSync(
  buildFile,
  JSON.stringify({ note: "Written by scripts/build.mjs; do not edit.", player: versions.player, devices: Object.fromEntries(live.map((id) => [id, { plugin: ALL[id].plugin, asset: ALL[id].asset, template: templateOf(id), size: infos[id].size, manifest: { version: infos[id].manifest.version, ...(infos[id].manifest.crop ? { crop: infos[id].manifest.crop } : {}) }, tour: infos[id].tour }])) }, null, 2) + "\n",
);

for (const [path, html] of Object.entries(pages)) {
  mkdirSync(dirname(join(site, path)), { recursive: true });
  writeFileSync(join(site, path), html);
}
for (const [old, id] of Object.entries(MOVED)) {
  mkdirSync(join(site, old), { recursive: true });
  writeFileSync(join(site, old, "index.html"), `<!doctype html>
<meta charset="utf-8" />
<title>${esc(ALL[id].name)}</title>
<link rel="canonical" href="${ORIGIN}/${id}/" />
<meta http-equiv="refresh" content="0; url=../${id}/" />
<script>location.replace("../${id}/" + location.search + location.hash);</script>
<a href="../${id}/">${esc(ALL[id].name)}</a>
`);
}
const missing = live.filter((id) => !templateOf(id));
console.log(`site: player ${versions.player}; ${live.length} device pages, ${Object.keys(pages).length} files${missing.length ? `; ${missing.length} without a template (plugin page instead)` : ""}${failed.length ? `\nleft out: ${failed.join(", ")}` : ""}`);
