// The site (data: scripts/data.mjs): one page per device that plays the real plugin at the top, then its text, a
// guided tour and the specifications, with the next device beside the title; the start page is the first instrument's
// page under the site's headline. The menu lists every device in two dropdowns.
//
//   node scripts/build.mjs
//
// - Each plugin's pinned asset from Audiotool's public plugin registry (cached in /tmp/a-plugins-cache), split into
//   site/play/devices/<id>-<asset>.dsp.bin, .ui.bin and <id>.json. A newer live asset is reported, not taken: pin it
//   in the data file. Nitida WT comes from the Nitida site next to this repo (its build with the start preset).
// - The player from player/ into site/play/.
// - In headless Chrome (Playwright from /tmp/lumen-demo): the size each interface reports, the start sound (the
//   data's `start` clicks), and one screenshot per tour step with the step's box lit (site/tours/).
// - The pages, with each plugin's cover from the registry (site/media/covers/) and its "Open in Audiotool" button: a
//   new project with the device as set on the page (player/studio.js, where the sign-in can return: LOGIN_ORIGINS),
//   else the device's template (scripts/templates.json, scripts/templates.mjs) or, until it has one, its plugin page.
//
// The loops for the effects come from scripts/samples.mjs. Generated files are committed; hosting needs no build.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { DEVICES, EFFECTS, INSTRUMENTS, LOGIN_ORIGINS, LOOPS, MORE_PLUGINS_URL, ORIGIN } from "./data.mjs";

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
const MAX_PLAYER_HEIGHT = 700;
/** Audiotool Studio grants a device at most this width (as player/main.js). */
const STUDIO_MAX_WIDTH = 1600;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pluginUrl = (d) => `https://www.audiotool.com/plugin/${d.plugin}`;
const userUrl = (d) => `https://www.audiotool.com/user/${d.author}`;
const templates = existsSync(join(root, "scripts", "templates.json")) ? JSON.parse(readFileSync(join(root, "scripts", "templates.json"), "utf8")) : {};
const templateOf = (id) => DEVICES[id].template ?? templates[id] ?? null;
const openUrl = (id) => (templateOf(id) ? `https://www.audiotool.com/studio?template=${templateOf(id)}` : pluginUrl(DEVICES[id]));
const isEffect = (id) => EFFECTS.includes(id);
/** Whether "Open in Audiotool" on the live site carries the sound (Audiotool's sign-in can return there). */
const liveLogin = LOGIN_ORIGINS.includes(new URL(ORIGIN).origin);

async function rpc(method, body) {
  const res = await fetch(`${RPC}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  return res.json();
}

/** The plugin as the registry lists it, its cover, and its pinned .fmx (downloaded once; not for Nitida devices). */
async function fetchPlugin(id, d) {
  const { plugin } = await rpc("audiotool.plugin.v1.PluginService/GetPlugin", { name: `plugins/${d.plugin}` });
  const live = plugin.currentAsset?.split("/")[1];
  if (live !== d.asset) console.warn(`${id}: Audiotool now serves asset ${live}; the page stays on ${d.asset} until the data file pins the new one`);
  // The CDN serves covers same-site only, so the pages carry their own copy.
  const res = await fetch(plugin.imageUrl);
  if (!res.ok) throw new Error(`${id}: cover HTTP ${res.status}`);
  writeFileSync(join(coversOut, `${id}.webp`), Buffer.from(await res.arrayBuffer()));
  const cover = `media/covers/${id}.webp`;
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
  if (start && Object.keys(start.values).length) manifest.start = start.values;
  if (start && start.state !== undefined) manifest.customState = start.state;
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
  await page.waitForFunction(() => window.__size, null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  const [w, h] = await page.evaluate(() => window.__size);
  return { page, size: [Math.min(w, STUDIO_MAX_WIDTH), h], errors };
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
      { hole, accent: d.accent },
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
  writeFileSync(join(toursOut, `${id}.json`), JSON.stringify({ device: id, name: d.name, source: `plugins/${d.plugin} · pluginAssets/${d.asset}`, size: dims, steps }, null, 2) + "\n");
  return { steps: steps.length, bytes, ratio: `${dims.width} / ${dims.height}` };
}

// --- pages ---------------------------------------------------------------------------------------------------------

const PLAYER_STRINGS = {
  octave: "Octave",
  tempo: "Tempo",
  loop: "Loops",
  play: "Play loop",
  stop: "Stop",
  loops: LOOPS,
  midi_label: "MIDI input",
  midi_connect: "MIDI connect",
  midi_all: "All MIDI inputs",
  midi_none: "No MIDI keyboard found",
  midi_denied: "MIDI access was not allowed. You can still play with the computer keyboard, mouse or touch.",
  midi_unsupported: "This browser has no MIDI support (Safari, for example). For a MIDI keyboard use Chrome, Edge or Firefox; the computer keyboard, mouse and touch work everywhere.",
  panic: "Notes off",
  keys_label: "On-screen keyboard",
  error_browser: "This browser cannot run the player. Please use a current version of Chrome, Edge, Firefox or Safari.",
  error_load: "Loading did not work. Please reload the page and try again.",
  fault: "The device stopped after an error. Reload the page to start again.",
  loading: "Loading sound … {pct} %",
  keys_mode: "Keyboard",
  fullscreen: "Full screen",
  fullscreen_exit: "Exit full screen",
};

/** Audiotool's "a" (tribe: src/lib/assets/svg/icons.svg, logo-a) and the a-plugins mark, the "a" with a plug cut out. */
const LOGO_A = "M20.84 24a3.156 3.156 0 0 1-2.772-1.646A11.95 11.95 0 0 1 12 24C5.37 24 0 18.625 0 11.998 0 5.371 5.37 0 12 0s12 5.371 12 12.002v8.842A3.157 3.157 0 0 1 20.844 24m-8.84-17.683a5.685 5.685 0 0 0-5.685 5.685 5.68 5.68 0 0 0 5.685 5.681 5.682 5.682 0 0 0 5.684-5.681 5.685 5.685 0 0 0-5.684-5.685Z";
const LOGO_PLUG = "M20.84 24a3.156 3.156 0 0 1-2.772-1.646A11.95 11.95 0 0 1 12 24C5.37 24 0 18.625 0 11.998 0 5.371 5.37 0 12 0s12 5.371 12 12.002v8.842A3.157 3.157 0 0 1 20.844 24ZM7.21 8.51H8.8V6.06h1.57v2.45h3.26V6.06h1.56v2.45h1.6v5.54a2.45 2.45 0 0 1-2.45 2.45h-1.53v2.35h-1.63V16.5H9.66a2.45 2.45 0 0 1-2.45-2.45ZM8.8 10.08v4.03c0 .45.37.82.82.82h4.75c.45 0 .82-.37.82-.82v-4.03Z";
const svgMark = (cls, d) => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${d}"/></svg>`;

/** Audiotool's main menu (tribe: global-nav-items.ts), with a-plugins as the page it shows. */
function atNav(up) {
  const AT = "https://www.audiotool.com";
  const items = [["Music", "/music"], ["Browse", "/music/browse"], ["Charts", "/music/charts"], ["a-radio", "/music/radio"], ["a-plugins", null], ["Artists", "/artists"], ["Blog", "/blog"]];
  const links = items
    .map(([label, path]) => (path ? `<a href="${AT}${path}">${label}</a>` : `<a href="${up || "./"}" data-spa aria-current="page">${label}</a>`))
    .join("\n      ");
  return `<header class="at-nav">
    <a class="at-home" href="${AT}/" aria-label="Audiotool">
      ${svgMark("at-logo", LOGO_A)}
      <span class="at-divider" aria-hidden="true"></span>
      <span class="at-tagline">Multiplayer<br />music platform</span>
    </a>
    <nav class="at-nav-items" aria-label="Audiotool">
      ${links}
    </nav>
    <a class="at-btn" href="${AT}/projects">Studio</a>
  </header>`;
}

/** The a-plugins bar (as a-radio's): the mark, then the instruments and the effects as two dropdowns. Their links switch the device in place. */
function nav(current, up) {
  const menu = (label, ids) => `<details class="nav-menu">
        <summary>${label}</summary>
        <div class="nav-menu-list">
${ids
  .map((k) => `          <a href="${up}${k}/" data-spa${k === current ? ' aria-current="page"' : ""}><img src="${up}media/covers/${k}.webp" alt="" width="28" height="28" loading="lazy" /><span><b>${esc(DEVICES[k].navLabel)}</b><span>${esc(DEVICES[k].kind)}</span></span></a>`)
  .join("\n")}
        </div>
      </details>`;
  return `<a class="brand" href="${up || "./"}" data-spa aria-label="a-plugins: start">${svgMark("brand-mark", LOGO_PLUG)}<img class="brand-word" src="${up}media/a-plugins-wordmark.png" alt="" width="89" height="20" /></a>
    <nav class="nav-menus" aria-label="Plugins">
      ${menu("Instruments", INSTRUMENTS)}
      ${menu("Effects", EFFECTS)}
    </nav>
    <p class="nav-count">${INSTRUMENTS.length} instruments · ${EFFECTS.length} effects</p>`;
}

/** Audiotool's cookie banner (tribe: src/lib/analytics/init-cookie-banner.ts). Without `manual` it loads Google Tag
 * Manager itself and sends a custom_page_view for the page and for every history.pushState, so switching devices in
 * place counts too. Only on https, so local builds stay out of the numbers. */
const ANALYTICS = `<script type="module">if (location.protocol === "https:") import("https://cdn.audiotool.com/website-assets/cookie-banner/latest/cookie-banner.js").then((m) => m.banner()).catch(() => {});</script>`;

function head({ title, description, url, image, extra = "", ld, up }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${url}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="a-plugins" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta name="twitter:card" content="summary" />
  <meta name="theme-color" content="#121116" />
  <link rel="icon" href="${up}favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="${up}site.css?v=${versions.css}" />
  <link rel="stylesheet" href="${up}a-plugins.css?v=${versions.own}" />
  <script type="application/ld+json">${JSON.stringify(ld)}</script>
  ${ANALYTICS}${extra}
</head>`;
}

/** Audiotool's footer (tribe: global-footer.svelte). */
function footer(up) {
  const AT = "https://www.audiotool.com";
  return `<footer class="at-footer">
    <a class="at-footer-logo" href="${AT}/"><img src="${up}media/audiotool.svg" alt="Audiotool" width="117" height="18" /></a>
    <nav class="at-footer-links" aria-label="Footer">
      <span><a href="${AT}/product">Product</a><a href="${AT}/devices">Devices</a></span>
      <span><a href="${AT}/privacy">Privacy</a><a href="${AT}/terms">Terms</a><a href="${AT}/contact">Contact</a></span>
    </nav>
  </footer>`;
}

const HOME_TITLE = "Try them here. Open them in Audiotool.";
const HOME_LEDE = "Curated instruments and effects for Audiotool. Play here, open it in Audiotool, take your sound into the session.";

/** The device after this one (instruments, then effects, then round again), as the card beside the title. */
function nextCard(id, up) {
  const n = ids[(ids.indexOf(id) + 1) % ids.length];
  const d = DEVICES[n];
  return `<a class="stage-device next-device" href="${up}${n}/" data-spa>
          <span class="next-label">Next plugin →</span>
          <span class="stage-device-main"><img src="${up}media/covers/${n}.webp" alt="" width="56" height="56" loading="lazy" /><span><b>${esc(d.name)}</b><span>${esc(d.kind)}</span></span></span>
        </a>`;
}

/** A device page; `home` makes the start page: the first instrument with the site's headline above it. */
function devicePage(id, info, home = false) {
  const d = DEVICES[id];
  const up = home ? "" : "../";
  const url = home ? `${ORIGIN}/` : `${ORIGIN}/${id}/`;
  const fx = isEffect(id);
  const template = templateOf(id);
  const description = home ? HOME_LEDE : `${d.name} by ${d.author}: ${d.lede}`;
  const title = home ? "a-plugins: curated NXS plugins for Audiotool, playable in your browser" : `${d.name}: ${d.kind.toLowerCase()} for Audiotool, playable in your browser`;
  const [w, h] = info.size;
  const crop = d.crop ?? info.manifest.crop;
  const playerAttrs = [
    `class="player" id="play" aria-label="${esc(d.name)}"`,
    `data-device="${id}" data-base="${up}play/" data-build="${versions.player}" data-version="${esc(info.manifest.version)}"`,
    `data-keys="${d.keys}" data-size="${w}x${h}" data-max-height="${MAX_PLAYER_HEIGHT}"`,
    d.octave ? `data-octave="${d.octave}"` : "",
    crop ? `data-crop="${crop.join(",")}"` : "",
    fx ? `data-loops="${d.loops.join(",")}"` : "",
    `data-loop-base="${up}media/loops/"`,
    `data-plugin="${d.plugin}" data-name="${esc(d.name)}" data-login-origins="${LOGIN_ORIGINS.join(",")}"`,
    `data-strings="${esc(JSON.stringify(PLAYER_STRINGS))}"`,
  ].filter(Boolean).join(" ");
  const specs = d.specs.map(([k, v]) => `          <div>\n            <dt>${esc(k)}</dt>\n            <dd>${esc(v)}</dd>\n          </div>`).join("\n");
  const about = d.about.map((p) => `        <p>${esc(p)}</p>`).join("\n");
  const note = liveLogin
    ? `Open in Audiotool starts a new track with ${esc(d.name)} set just like here. Add to project puts it into one of yours. You need a free Audiotool account.`
    : template
      ? `Opens a new track in Audiotool with ${esc(d.name)} on the desktop. You need a free Audiotool account.`
      : `Opens ${esc(d.name)} in Audiotool. You need a free Audiotool account to add it to a project.`;
  const ld = { "@context": "https://schema.org", "@type": "SoftwareApplication", name: d.name, applicationCategory: "MultimediaApplication", operatingSystem: "Web browser (Audiotool)", description: d.lede, url, image: `${ORIGIN}/${info.cover}`, author: { "@type": "Person", name: d.author, url: userUrl(d) }, offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" }, inLanguage: "en" };
  // Audiotool's sign-in returns to the start page with ?code; the page that opened the tab reads it and moves the tab on.
  const returning = home ? `\n  <script>if (/[?&](code|error)=/.test(location.search)) document.documentElement.classList.add("returning");</script>` : "";
  const pageHead = home
    ? `<section id="page-head" class="home-head">
        <p class="home-title">${esc(HOME_TITLE)}</p>
        <p class="lede">${esc(HOME_LEDE)}</p>
      </section>`
    : `<div id="page-head" hidden></div>`;
  const open = `<a class="btn" href="${openUrl(id)}" target="_blank" rel="noopener" data-cta="${id}">Open in Audiotool</a>`;
  return `${head({ title, description, url, image: `${ORIGIN}/${info.cover}`, ld, up, extra: `\n  <link rel="stylesheet" href="${up}play/player.css?v=${versions.player}" />${returning}` })}
<body>
  <a class="skip" href="#main">Skip to content</a>
  ${atNav(up)}
  <main id="main">
    <div class="wrap">
      <header class="nav">
        ${nav(id, up)}
      </header>
      ${pageHead}
      <section ${playerAttrs}>
        <noscript><p class="player-note">${esc(PLAYER_STRINGS.error_browser)}</p></noscript>
      </section>
      <div id="device-content">
      <section class="device-intro">
        <div class="device-intro-text">
          <p class="eyebrow">${esc(d.kind)} · by ${esc(d.author)}</p>
          <h1>${esc(d.name)}</h1>
          <p class="lede">${esc(d.lede)}</p>
          <div class="hero-actions">
            ${open}
            <button type="button" class="btn ghost add-project" data-add>Add to project</button>
            <a class="btn ghost" href="#tour">Guided tour</a>
          </div>
          <p class="account-note">${note}</p>
          <p class="free">Free in Audiotool, right in your browser. Made by <a href="${userUrl(d)}" target="_blank" rel="noopener">${esc(d.author)}</a>.</p>
        </div>
        ${nextCard(id, up)}
      </section>

      <section class="tour" id="tour" aria-labelledby="tour-head">
        <div class="section-head">
          <h2 id="tour-head">Guided tour</h2>
        </div>
        <div class="tourv" data-tour-device="${id}" data-tour-base="${up}tours/" style="--tourv-ratio: ${info.tour.ratio}"></div>
      </section>

      <section class="about" aria-labelledby="about-head">
        <div class="section-head">
          <h2 id="about-head">About ${esc(d.name)}</h2>
        </div>
${about}
      </section>

      <section class="facts" aria-labelledby="facts-head">
        <div class="section-head">
          <h2 id="facts-head">Specifications</h2>
        </div>
        <dl>
${specs}
        </dl>
      </section>

      <section class="outro">
        <div class="hero-actions">
          <a class="btn ghost" href="#play">Play it again ↑</a>
          ${open}
        </div>
      </section>
      </div>

      <section class="more" aria-label="More plugins">
        <p>Discover more NXS plugins in Audiotool</p>
        <a class="btn ghost" href="${MORE_PLUGINS_URL}" target="_blank" rel="noopener">Browse plugins</a>
      </section>
    </div>
  </main>
  ${footer(up)}
  <script src="${up}play/player.js?v=${versions.player}" defer></script>
  <script src="${up}tour.js?v=${versions.tour}" defer></script>
</body>
</html>
`;
}

// --- build ---------------------------------------------------------------------------------------------------------

const fileHash = (...paths) => {
  const h = createHash("sha1");
  for (const p of paths) h.update(readFileSync(p));
  return h.digest("hex").slice(0, 8);
};

for (const dir of [devicesOut, toursOut, coversOut]) mkdirSync(dir, { recursive: true });
writeFileSync(join(site, ".nojekyll"), "");

const common = { bundle: true, minify: true, target: ["es2020"], legalComments: "none", logLevel: "warning" };
const src = join(root, "player");
await build({ ...common, entryPoints: [join(src, "main.js")], outfile: join(playOut, "player.js"), format: "iife" });
await build({ ...common, entryPoints: [join(src, "fmx-processor.js")], outfile: join(playOut, "fmx-processor.js"), format: "esm" });
await build({ ...common, entryPoints: [join(src, "studio.js")], outfile: join(playOut, "studio.js"), format: "iife" });
await build({ ...common, entryPoints: [join(src, "player.css")], outfile: join(playOut, "player.css") });
const versions = {
  player: fileHash(...["player.js", "fmx-processor.js", "studio.js", "player.css"].map((n) => join(playOut, n)), ...Object.keys(LOOPS).map((k) => join(site, "media", "loops", `${k}.m4a`))),
  css: fileHash(join(site, "site.css")),
  own: fileHash(join(site, "a-plugins.css")),
  tour: fileHash(join(site, "tour.js")),
};

const ids = [...INSTRUMENTS, ...EFFECTS];
const fetched = {};
for (const id of ids) fetched[id] = await fetchPlugin(id, DEVICES[id]);

const { chromium } = await import("/tmp/lumen-demo/node_modules/playwright/index.mjs");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const tmp = mkdtempSync("/tmp/a-plugins-build-");
const infos = {};
for (const id of ids) {
  const d = DEVICES[id];
  const { fmx, cover } = fetched[id];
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
  if (d.start) {
    start = await recordStart(host.page, host.size, d);
    await host.page.close();
    manifest = writeDevice(id, d, fmx, start);
    host = await openHost(browser, tmp, id, html, manifest, start);
    // Clicks that only change the view (a browser over the panel) are made again for the tour shots.
    if (d.start.tour) await recordStart(host.page, host.size, d);
  }
  const tour = await shootTour(host.page, id, d, host.size);
  await host.page.close();
  infos[id] = { manifest, size: host.size, cover, tour };
  const startNote = start ? `, start sound ${Object.keys(start.values).length} values${start.state !== undefined ? " + state" : ""}` : "";
  console.log(`${id}: ${d.asset.slice(0, 8)} ${host.size.join("×")}, ${((manifest.bytes.dsp + manifest.bytes.ui) / 1e6).toFixed(2)} MB, tour ${tour.steps} steps ${(tour.bytes / 1024).toFixed(0)} KB${startNote}${host.errors.length ? `, page errors: ${host.errors.join(" | ")}` : ""}`);
}
await browser.close();
rmSync(tmp, { recursive: true, force: true });

for (const name of readdirSync(toursOut)) {
  const id = name.replace(/\.json$/, "");
  if (name !== "links.json" && !ids.includes(id)) rmSync(join(toursOut, name), { recursive: true, force: true });
}
writeFileSync(join(toursOut, "links.json"), JSON.stringify(Object.fromEntries(ids.map((id) => [id, openUrl(id)])), null, 2) + "\n");
writeFileSync(
  join(playOut, "build.json"),
  JSON.stringify({ note: "Written by scripts/build.mjs; do not edit.", player: versions.player, devices: Object.fromEntries(ids.map((id) => [id, { plugin: DEVICES[id].plugin, asset: DEVICES[id].asset, template: templateOf(id), size: infos[id].size }])) }, null, 2) + "\n",
);

for (const id of ids) {
  mkdirSync(join(site, id), { recursive: true });
  writeFileSync(join(site, id, "index.html"), devicePage(id, infos[id]));
}
writeFileSync(join(site, "index.html"), devicePage(INSTRUMENTS[0], infos[INSTRUMENTS[0]], true));
const missing = ids.filter((id) => !templateOf(id));
console.log(`site: player ${versions.player}; ${ids.length} device pages and the start page${missing.length ? `; no template yet (plugin page instead): ${missing.join(", ")}` : ""}`);
