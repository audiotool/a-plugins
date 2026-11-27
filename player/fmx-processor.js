// AudioWorklet host for one .fmx device (docs/fmx-contract-spec.md §2–§5): the device's wasm runs here, one
// process() call per render quantum at the AudioContext's sample rate. The main thread (host.js) sends
// parameters and notes over the port; this side sends back the exposed buffers (§7.6) for the device UI and
// reports faults (§4.6).
//
// Messages in:  { t: "params", values: [[id, plain], …] }   { t: "on", key, vel }   { t: "off", key, vel }
//               { t: "cc", cc, value }   { t: "bend", value }   { t: "tempo", bpm }   { t: "peek", id }
//               { t: "state", state }  (the custom state; devices that import env.getStateString read its string fields)
// Messages out: { t: "ready", exposed: [names], exports: [names] }   { t: "buffers", data: { name: Float32Array } }
//               { t: "fault", message }   { t: "peek", id, plain }  (the value the device reads, for tests)

const PARAMS_BASE = 65536;
const SECOND_PARAMS_BASE = 69632;
const FIRST_REGION_PARAMS = 64;
const TEMPO_ADDR = 66048;
const SONG_POSITION_ADDR = 66056;
const SAMPLES_PER_QUARTER_ADDR = 66072;
const HAS_POSITION_ADDR = 66104;
const SIDECHAIN_FLAG = 131072;
// The four process buffers live in one page the host adds after init (§2 Memory); a device whose memory covers
// 98304–131075 at the end of init has a sidechain region there, which stays unused (flag 0).
const IO_CHANNEL_BYTES = 1024 * 4;
const MAX_FRAMES = 1024;

/** Exposed buffers go out at about 30 Hz while something sounds or happens, and stop when idle. */
const BUFFER_INTERVAL_S = 1 / 30;
/** Output below this (linear peak) counts as silence. */
const SILENCE = 1e-5;
/** Keep sending this long after the last note, parameter change or audible block. */
const ACTIVE_HOLD_S = 1.5;

/** UTF-8 bytes of a string (TextEncoder is missing in some browsers' worklet scope). */
function utf8(s) {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

const paramAddress = (id) => (id < FIRST_REGION_PARAMS ? PARAMS_BASE + 4 * id : SECOND_PARAMS_BASE + 4 * (id - FIRST_REGION_PARAMS));

class FmxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { wasm, params, tempo, state } = options.processorOptions;
    this.state = state ?? null;
    this.ids = Int32Array.from(params.map(([id]) => id));
    this.plain = Float32Array.from(params.map(([, v]) => v));
    this.slotOf = new Map(params.map(([id], i) => [id, i]));
    this.events = [];
    this.tempo = tempo >= 20 && tempo <= 400 ? tempo : 120;
    this.position = 0;
    this.exposed = [];
    this.x = null;
    this.io = 0;
    this.sidechain = false;
    this.faulted = false;
    this.inInit = false;
    this.activeUntil = 0;
    this.nextBuffers = 0;
    this.port.onmessage = (e) => this.onMessage(e.data);
    this.load(wasm);
  }

  async load(bytes) {
    try {
      const imports = {
        env: {
          abort: () => {
            throw new Error("abort");
          },
          hostExposeBuffer: (namePtr, nameLen, dataPtr, floatCount) => this.expose(namePtr, nameLen, dataPtr, floatCount),
          getStateString: (keyPtr, keyLen, outPtr, outCap) => this.stateString(keyPtr, keyLen, outPtr, outCap),
          getStateInt: (keyPtr, keyLen, fallback) => this.stateInt(keyPtr, keyLen, fallback),
        },
      };
      const { instance } = await WebAssembly.instantiate(bytes, imports);
      const x = instance.exports;
      this.x = x;
      if (x.memory.buffer.byteLength < 131072) throw new Error("memory below the two pages of the contract");
      this.sidechain = x.memory.buffer.byteLength >= SIDECHAIN_FLAG + 4;
      this.writeParams();
      this.writeTransport();
      this.inInit = true;
      x.init(Math.fround(sampleRate));
      this.inInit = false;
      this.sidechain = x.memory.buffer.byteLength >= SIDECHAIN_FLAG + 4;
      this.io = x.memory.grow(1) * 65536;
      x.onStateChanged?.();
      // Lumen FX v25+: gain reduction into its "ui" buffer for the meter; the audio stays the same.
      if (typeof x.setGainReductionMeter === "function") x.setGainReductionMeter(1);
      this.port.postMessage({ t: "ready", exposed: this.exposed.map((b) => b.name), exports: Object.keys(x) });
    } catch (err) {
      this.fault(err);
    }
  }

  expose(namePtr, nameLen, dataPtr, floatCount) {
    const mem = this.x?.memory?.buffer;
    if (!this.inInit || !mem || this.exposed.length >= 16 || nameLen < 1 || nameLen > 32 || floatCount < 1 || floatCount > 4096) return 0;
    if (namePtr + nameLen > mem.byteLength || dataPtr + 4 * floatCount > mem.byteLength) return 0;
    const name = String.fromCharCode(...new Uint8Array(mem, namePtr, nameLen));
    this.exposed.push({ name, ptr: dataPtr, count: floatCount });
    return 1;
  }

  /** The string field `key` of the custom state as UTF-8 into the device's buffer; its full length, or -1 without one. */
  stateString(keyPtr, keyLen, outPtr, outCap) {
    const mem = this.x?.memory?.buffer;
    if (!mem || keyPtr + keyLen > mem.byteLength) return -1;
    const key = String.fromCharCode(...new Uint8Array(mem, keyPtr, keyLen));
    const value = this.state && typeof this.state === "object" ? this.state[key] : undefined;
    if (typeof value !== "string") return -1;
    const bytes = utf8(value);
    if (outCap > 0 && outPtr + outCap <= mem.byteLength) new Uint8Array(mem, outPtr, outCap).set(bytes.subarray(0, outCap));
    return bytes.length;
  }

  /** The numeric field `key` of the custom state truncated toward zero, or `fallback`. */
  stateInt(keyPtr, keyLen, fallback) {
    const mem = this.x?.memory?.buffer;
    if (!mem || keyPtr + keyLen > mem.byteLength) return fallback;
    const key = String.fromCharCode(...new Uint8Array(mem, keyPtr, keyLen));
    const value = this.state && typeof this.state === "object" ? this.state[key] : undefined;
    return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) | 0 : fallback;
  }

  onMessage(m) {
    switch (m.t) {
      case "params":
        for (const [id, v] of m.values) {
          const i = this.slotOf.get(id);
          if (i !== undefined) this.plain[i] = v;
        }
        this.activeUntil = currentTime + ACTIVE_HOLD_S;
        break;
      case "tempo":
        if (m.bpm >= 20 && m.bpm <= 400) this.tempo = m.bpm;
        break;
      case "state":
        this.state = m.state ?? null;
        if (this.x && !this.faulted) {
          try {
            this.x.onStateChanged?.();
          } catch (err) {
            this.fault(err);
          }
        }
        break;
      case "peek":
        this.port.postMessage({ t: "peek", id: m.id, plain: this.x ? new DataView(this.x.memory.buffer).getFloat32(paramAddress(m.id), true) : NaN });
        break;
      case "on":
      case "off":
      case "cc":
      case "bend":
        this.events.push(m);
        break;
      default:
        break;
    }
  }

  // §4.2: every declared parameter as a plain value, then the transport block, before each process().
  writeParams() {
    const dv = new DataView(this.x.memory.buffer);
    for (let i = 0; i < this.ids.length; i++) dv.setFloat32(paramAddress(this.ids[i]), this.plain[i], true);
  }

  writeTransport() {
    const dv = new DataView(this.x.memory.buffer);
    const spq = (sampleRate * 60) / this.tempo;
    dv.setFloat64(TEMPO_ADDR, this.tempo, true);
    dv.setFloat64(SONG_POSITION_ADDR, this.position / spq, true);
    dv.setFloat64(SAMPLES_PER_QUARTER_ADDR, spq, true);
    dv.setInt32(HAS_POSITION_ADDR, 1, true);
    if (this.sidechain) dv.setInt32(SIDECHAIN_FLAG, 0, true);
  }

  deliverEvents() {
    const x = this.x;
    for (const m of this.events) {
      switch (m.t) {
        case "on":
          if (x.noteOn) x.noteOn(m.key, Math.max(1, Math.min(127, m.vel | 0)));
          break;
        case "off":
          if (x.noteOff) {
            if (x.__setArgumentsLength) x.__setArgumentsLength(2);
            x.noteOff(m.key, m.vel | 0);
          }
          break;
        case "cc":
          if (x.controlChange) x.controlChange(m.cc, Math.fround(m.value));
          break;
        case "bend":
          if (x.pitchBend) x.pitchBend(Math.fround(m.value));
          break;
        default:
          break;
      }
    }
    if (this.events.length) this.activeUntil = currentTime + ACTIVE_HOLD_S;
    this.events.length = 0;
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.x || this.faulted) return true;
    const frames = Math.min(out[0].length, MAX_FRAMES);
    try {
      const x = this.x;
      this.writeParams();
      this.writeTransport();
      const f = new Float32Array(x.memory.buffer);
      const io = this.io;
      const inL = io >> 2;
      const inR = (io + IO_CHANNEL_BYTES) >> 2;
      const outL = (io + 2 * IO_CHANNEL_BYTES) >> 2;
      const outR = (io + 3 * IO_CHANNEL_BYTES) >> 2;
      const input = inputs[0];
      if (input && input.length) {
        f.set(input[0].subarray(0, frames), inL);
        f.set((input[1] ?? input[0]).subarray(0, frames), inR);
      } else {
        f.fill(0, inL, inL + frames);
        f.fill(0, inR, inR + frames);
      }
      this.deliverEvents();
      x.process(io, io + IO_CHANNEL_BYTES, io + 2 * IO_CHANNEL_BYTES, io + 3 * IO_CHANNEL_BYTES, frames);
      const g = new Float32Array(x.memory.buffer);
      let peak = 0;
      for (let i = 0; i < frames; i++) {
        const l = g[outL + i];
        const r = g[outR + i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) throw new Error("non-finite output");
        const a = Math.max(Math.abs(l), Math.abs(r));
        if (a > peak) peak = a;
      }
      out[0].set(g.subarray(outL, outL + frames));
      if (out[1]) out[1].set(g.subarray(outR, outR + frames));
      this.position += frames;
      if (peak > SILENCE) this.activeUntil = currentTime + ACTIVE_HOLD_S;
      this.postBuffers();
    } catch (err) {
      this.fault(err);
    }
    return true;
  }

  postBuffers() {
    if (!this.exposed.length || currentTime < this.nextBuffers) return;
    // One last snapshot after the activity ends lets the UI settle; then nothing until the next event.
    if (currentTime > this.activeUntil + BUFFER_INTERVAL_S * 2) return;
    this.nextBuffers = currentTime + BUFFER_INTERVAL_S;
    const mem = this.x.memory.buffer;
    const data = {};
    const transfer = [];
    for (const b of this.exposed) {
      const copy = new Float32Array(mem, b.ptr, b.count).slice();
      data[b.name] = copy;
      transfer.push(copy.buffer);
    }
    this.port.postMessage({ t: "buffers", data }, transfer);
  }

  fault(err) {
    if (this.faulted) return;
    this.faulted = true;
    this.port.postMessage({ t: "fault", message: String(err && err.message ? err.message : err) });
  }
}

registerProcessor("fmx-device", FmxProcessor);
