// One .fmx device on the page: its own interface in a sandboxed iframe, served like Audiotool Studio serves it
// (docs/fmx-contract-spec.md §7): an opaque-origin srcdoc frame with window.IPlugSendMsg and window.__spaceMeta, no
// window.__flowHost. The UI therefore takes the host kind "daw" from core/ui/bridge.ts, exactly as in Studio. Its DSP
// runs in an AudioWorklet (fmx-processor.js) once audio may start; until then the interface already works and keeps
// the parameter values. A small bootstrap, injected before the device's own scripts, relays the protocol over postMessage:
//   UI → host:  SPVFUI / BPCFUI / EPCFUI, vstGetTransport, vstGetState, vstSetCustomState / vstGetCustomState,
//               { type: "resize" } (core/ui/host-scale.ts), the computer keyboard's note keys and the first pointer
//               press (audio may start on it)
//   globals:    __spaceMeta.initialParams and, for a start preset, __spaceMeta.customState (§6.1)
//   host → UI:  SPVFD, SMMFD, __vstOnTransport, __vstOnState, __vstOnCustomState, __vstOnProcessorBuffers

const CURVE_POW = { squared: 2, cubed: 3, sqrt: 0.5, cbrt: 1 / 3 };

/** Plain value of a parameter from its normalized value (§5). */
export function denormalize(p, n) {
  n = n < 0 ? 0 : n > 1 ? 1 : n;
  let v;
  if (p.curve === "exponential") {
    const lo = p.min <= 0 ? 1e-8 : p.min;
    v = Math.exp(Math.log(lo) + n * Math.log(p.max / lo));
  } else {
    v = p.min + Math.pow(n, CURVE_POW[p.curve] ?? 1) * (p.max - p.min);
  }
  if (p.stepped && p.step > 0) v = Math.min(p.max, Math.max(p.min, p.min + Math.round((v - p.min) / p.step) * p.step));
  return Math.fround(v);
}

export function normalize(p, v) {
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

/** Bytes of a gzip file; tolerates a server that already removed the gzip layer. */
async function gunzip(bytes) {
  const u8 = new Uint8Array(bytes);
  if (u8[0] !== 0x1f || u8[1] !== 0x8b) return u8.buffer;
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** Fetches with progress: onBytes(received) as chunks arrive. */
async function fetchBytes(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onBytes(received);
  }
  return new Blob(chunks).arrayBuffer();
}

/** The device's interface (manifest from scripts/site-play.mjs) as HTML text. */
export async function fetchUi(base, manifest) {
  return new TextDecoder().decode(await gunzip(await fetchBytes(base + manifest.ui, () => {})));
}

/** The device's wasm; onProgress(fraction 0..1). */
export async function fetchDsp(base, manifest, onProgress = () => {}) {
  return gunzip(await fetchBytes(base + manifest.dsp, (n) => onProgress(Math.min(1, n / manifest.bytes.dsp))));
}

// Runs inside the device frame before the device's own scripts. Kept free of outside references: it is inlined as text.
function frameBootstrap(initialParams, customState, noteCodes) {
  const host = window.parent;
  const codes = new Set(noteCodes);
  window.__spaceMeta = customState === null ? { initialParams } : { initialParams, customState };
  window.IPlugSendMsg = (m) => host.postMessage({ np: "ui", m }, "*");
  addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== host || !d || d.np !== "host") return;
    if (d.t === "p") for (const [id, v] of d.v) window.SPVFD?.(id, v);
    else if (d.t === "b") window.__vstOnProcessorBuffers?.(d.v);
    else if (d.t === "midi") window.SMMFD?.(d.v[0], d.v[1], d.v[2]);
    else if (d.t === "tr") window.__vstOnTransport?.(d.v);
    else if (d.t === "st") window.__vstOnState?.(d.v);
    else if (d.t === "cs") window.__vstOnCustomState?.(d.v);
  });
  // The page plays notes from the computer keyboard; with the focus in here the keys arrive here first.
  const typing = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const relay = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !codes.has(e.code) || typing(e.target)) return;
    host.postMessage({ np: "key", type: e.type, code: e.code, repeat: e.repeat }, "*");
  };
  addEventListener("keydown", relay, true);
  addEventListener("keyup", relay, true);
  addEventListener("pointerdown", () => host.postMessage({ np: "gesture" }, "*"), true);
  addEventListener("blur", () => host.postMessage({ np: "blur" }, "*"));
}

function frameDocument(html, initialParams, customState, noteCodes) {
  const boot = `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'"><script>(${frameBootstrap.toString()})(${JSON.stringify(initialParams)}, ${JSON.stringify(customState ?? null)}, ${JSON.stringify(noteCodes)});</script>`;
  const m = /<head[^>]*>/i.exec(html);
  return m ? html.slice(0, m.index + m[0].length) + boot + html.slice(m.index + m[0].length) : boot + html;
}

function readKept(key) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export class DeviceHost {
  /** @param manifest device manifest (params with id, min, max, default, step, curve, stepped; start values) */
  constructor(manifest) {
    this.manifest = manifest;
    this.params = new Map(manifest.params.map((p) => [p.id, p]));
    this.normalized = new Map(manifest.params.map((p) => [p.id, manifest.start?.[p.id] ?? normalize(p, p.default)]));
    // manifest.keep: ids the page remembers between visits, as Studio saves them with the project (Chords: Welcome_Seen).
    this.keep = new Set(manifest.keep ?? []);
    this.keepKey = `nitida.keep.${manifest.id}`;
    for (const [id, n] of Object.entries(readKept(this.keepKey))) if (this.keep.has(Number(id)) && Number.isFinite(n)) this.normalized.set(Number(id), n);
    this.ctx = null;
    this.node = null;
    this.exports = [];
    this.frame = null;
    this.customState = manifest.customState;
    this.tempo = 120;
    this.onResize = null;
    this.onFrameEvent = null;
    this.peeks = [];
    this.ready = null;
    this.onMessage = (e) => this.fromFrame(e);
  }

  get takesNotes() {
    return this.manifest.type === "vst_instrument";
  }

  can(name) {
    return this.exports.includes(name);
  }

  /**
   * Starts the DSP in `ctx` (with the "fmx-device" worklet module added) from the current parameter values.
   * Resolves with this host once the device ran init().
   */
  startAudio(ctx, wasm, { onFault } = {}) {
    this.ctx = ctx;
    this.ready = new Promise((resolve, reject) => {
      this.node = new AudioWorkletNode(ctx, "fmx-device", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { wasm, params: this.manifest.params.map((p) => [p.id, denormalize(p, this.normalized.get(p.id))]), tempo: this.tempo, state: this.customState ?? null },
      });
      this.node.port.onmessage = (e) => {
        const m = e.data;
        if (m.t === "ready") {
          this.exports = m.exports;
          resolve(this);
        } else if (m.t === "buffers") {
          this.toFrame({ t: "b", v: m.data }, Object.values(m.data).map((a) => a.buffer));
        } else if (m.t === "peek") {
          this.peeks.shift()?.(m.plain);
        } else if (m.t === "fault") {
          reject(new Error(m.message));
          onFault?.(m.message);
        }
      };
    });
    return this.ready;
  }

  /** Shows the device's own interface in `container`; returns the iframe. */
  showUi(container, html, noteCodes) {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("title", this.manifest.name);
    frame.className = "player-frame";
    frame.srcdoc = frameDocument(html, Object.fromEntries(this.normalized), this.customState, noteCodes);
    window.addEventListener("message", this.onMessage);
    container.append(frame);
    this.frame = frame;
    return frame;
  }

  toFrame(msg, transfer = []) {
    this.frame?.contentWindow?.postMessage({ np: "host", ...msg }, "*", transfer);
  }

  transport() {
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const spq = (sampleRate * 60) / this.tempo;
    const samplePos = Math.round((this.ctx?.currentTime ?? 0) * sampleRate);
    return { tempo: this.tempo, ppqPos: samplePos / spq, samplePos, samplesPerBeat: spq, isPlaying: false, timeSigNumerator: 4, timeSigDenominator: 4 };
  }

  setTempo(bpm) {
    this.tempo = bpm;
    this.node?.port.postMessage({ t: "tempo", bpm });
    this.toFrame({ t: "tr", v: this.transport() });
  }

  fromFrame(e) {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    const d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "resize") {
      this.onResize?.(Number(d.width) || 0, Number(d.height) || 0);
      return;
    }
    if (d.np === "key" || d.np === "blur" || d.np === "gesture") {
      this.onFrameEvent?.(d);
      return;
    }
    if (d.np !== "ui" || !d.m) return;
    const m = d.m;
    switch (m.msg) {
      case "SPVFUI":
        this.setNormalized(Number(m.paramIdx), Number(m.value));
        break;
      case "vstGetTransport":
        this.toFrame({ t: "tr", v: this.transport() });
        break;
      case "vstGetState":
        this.toFrame({ t: "st", v: { host: "web", api: "fmx", sampleRate: this.ctx?.sampleRate ?? 48000, maxBlockSize: 128, isOffline: false } });
        break;
      case "vstSetCustomState":
        try {
          this.customState = JSON.parse(m.state);
        } catch {
          this.customState = m.state;
        }
        this.node?.port.postMessage({ t: "state", state: this.customState ?? null });
        break;
      case "vstGetCustomState":
        this.toFrame({ t: "cs", v: this.customState ?? null });
        break;
      default:
        break;
    }
  }

  /** §7.3: clamps, ignores unknown ids and non-finite values; the echo goes back to the UI like in Studio. */
  setNormalized(id, value) {
    const p = this.params.get(id);
    if (!p || !Number.isFinite(value)) return;
    const n = value < 0 ? 0 : value > 1 ? 1 : value;
    if (this.keep.has(id)) {
      try {
        localStorage.setItem(this.keepKey, JSON.stringify({ ...readKept(this.keepKey), [id]: n }));
      } catch {
        // private mode: remembered for this page only
      }
    }
    this.normalized.set(id, n);
    this.node?.port.postMessage({ t: "params", values: [[id, denormalize(p, n)]] });
    this.toFrame({ t: "p", v: [[id, n]] });
  }

  /**
   * Loads a whole sound: `values` as [id, plain value] pairs, every other parameter back to its default; `state`
   * replaces the custom state unless it is undefined. The UI hears both as if they came from elsewhere (§5, §7.3).
   */
  applyPreset({ values = [], state } = {}) {
    const given = new Map(values);
    const plain = [];
    const norm = [];
    for (const p of this.manifest.params) {
      if (this.keep.has(p.id)) continue;
      const n = normalize(p, given.has(p.id) ? given.get(p.id) : p.default);
      this.normalized.set(p.id, n);
      plain.push([p.id, denormalize(p, n)]);
      norm.push([p.id, n]);
    }
    this.node?.port.postMessage({ t: "params", values: plain });
    this.toFrame({ t: "p", v: norm });
    if (state === undefined) return;
    this.customState = state;
    this.node?.port.postMessage({ t: "state", state });
    this.toFrame({ t: "cs", v: state });
  }

  /** The plain value the device reads for parameter `id` (tests). */
  peek(id) {
    return new Promise((resolve) => {
      this.peeks.push(resolve);
      this.node?.port.postMessage({ t: "peek", id });
    });
  }

  noteOn(key, vel) {
    this.node?.port.postMessage({ t: "on", key, vel });
    this.toFrame({ t: "midi", v: [0x90, key, vel] });
  }

  noteOff(key, vel = 64) {
    this.node?.port.postMessage({ t: "off", key, vel });
    this.toFrame({ t: "midi", v: [0x80, key, vel] });
  }

  controlChange(cc, value) {
    this.node?.port.postMessage({ t: "cc", cc, value });
  }

  pitchBend(value) {
    this.node?.port.postMessage({ t: "bend", value });
  }

  dispose() {
    window.removeEventListener("message", this.onMessage);
    this.frame?.remove();
    this.frame = null;
    this.node?.disconnect();
    this.node?.port.close();
  }
}
