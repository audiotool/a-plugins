// The mini mix: a track of several layers (player/tracks.js) that loop in sync, each with a level, mute and solo, and
// a switch that sends it through the effect or past it. Layers that load late join in phase.
//
//   layer source → level → gate (mute, solo) ─┬→ through send → throughDest (the effect's input)
//                                              └→ dry send     → dryDest (the output, past the effect)
//
// Without a throughDest (instruments, or an effect switched off) every layer plays dry.
import { loopSeconds } from "./tracks.js";

/** Seconds of a level or switch change: short enough to feel instant, long enough not to click. */
const RAMP = 0.015;
/** Lead time before the first beat, so every layer can be scheduled at the same moment. */
const START_DELAY = 0.06;

/**
 * Where a layer's source starts so it plays in phase with a track that started (or starts) at `t0`: `when` in context
 * time and `offset` into the loop.
 */
export function phase(now, t0, loop) {
  if (now <= t0) return { when: t0, offset: 0 };
  return { when: now, offset: (now - t0) % loop };
}

/**
 * The starting state of every layer. `wanted` is the effect's loop list (data.mjs `loops`, its favourite first): the
 * first of them that the track has goes through the effect, the others and the core layers are heard dry beside it, the
 * rest is muted. `playAlong` is the id of a layer the visitor plays themselves (instruments): it is muted and nothing
 * goes through.
 */
export function layerDefaults(track, wanted = [], { playAlong = null } = {}) {
  const ids = new Set(track.layers.map((l) => l.id));
  const expand = (id) => (id === "mix" ? track.mix : [id]).filter((x) => ids.has(x));
  const listed = new Set(wanted.flatMap(expand));
  const through = new Set(wanted.map(expand).find((group) => group.length) ?? []);
  const fallback = !through.size && !playAlong;
  return track.layers.map((l) => {
    const heard = l.core || listed.has(l.id);
    return {
      id: l.id,
      name: l.name,
      level: l.level,
      muted: l.id === playAlong || !heard,
      solo: false,
      through: !playAlong && (through.has(l.id) || (fallback && heard)),
    };
  });
}

/** A copy of `buffer` exactly `frames` long (cut or padded with silence), so every layer loops with the same period. */
function fitBuffer(ctx, buffer, frames) {
  if (buffer.length === frames) return buffer;
  const out = ctx.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).subarray(0, frames), c);
  return out;
}

export class LayeredTrack {
  /**
   * @param {BaseAudioContext} ctx
   * @param {object} track - a track from player/tracks.js
   * @param {object} opts
   * @param {(id: string) => Promise<AudioBuffer>} opts.fetchBuffer - a layer's decoded audio
   * @param {AudioNode} opts.dryDest - where layers play past the effect
   * @param {AudioNode|null} [opts.throughDest] - the effect's input
   * @param {ReturnType<typeof layerDefaults>} [opts.state] - starting state (default: layerDefaults(track))
   */
  constructor(ctx, track, { fetchBuffer, dryDest, throughDest = null, state = layerDefaults(track) }) {
    this.ctx = ctx;
    this.track = track;
    this.loop = loopSeconds(track);
    this.frames = Math.round(this.loop * ctx.sampleRate);
    this.fetchBuffer = fetchBuffer;
    this.playing = false;
    this.t0 = 0;
    /** Called after every change of state, with the layers' state. */
    this.onChange = null;

    this.dryBus = ctx.createGain();
    this.dryBus.gain.value = track.gain ?? 1;
    this.throughBus = ctx.createGain();
    this.throughBus.gain.value = track.gain ?? 1;
    this.dryBus.connect(dryDest);
    this.dryDest = dryDest;
    this.throughDest = null;
    this.setThroughDest(throughDest);

    const byId = new Map(state.map((s) => [s.id, s]));
    this.layers = track.layers.map((l) => {
      const s = byId.get(l.id) ?? layerDefaults(track).find((d) => d.id === l.id);
      const layer = {
        ...s,
        buffer: null,
        loading: null,
        source: null,
        levelNode: ctx.createGain(),
        gate: ctx.createGain(),
        throughSend: ctx.createGain(),
        drySend: ctx.createGain(),
      };
      layer.levelNode.connect(layer.gate);
      layer.gate.connect(layer.throughSend);
      layer.gate.connect(layer.drySend);
      layer.throughSend.connect(this.throughBus);
      layer.drySend.connect(this.dryBus);
      return layer;
    });
    this.#apply(true);
  }

  /** The effect's input, or null to play every layer dry (effect off, device changing, instruments). */
  setThroughDest(node) {
    this.throughBus.disconnect();
    this.throughDest = node;
    this.throughBus.connect(node ?? this.dryDest);
  }

  /** Fetches and decodes every layer; resolves when all are in (layers that fail are left silent). */
  load() {
    return Promise.all(this.layers.map((l) => this.#loadLayer(l)));
  }

  #loadLayer(layer) {
    if (!layer.loading) {
      layer.loading = this.fetchBuffer(layer.id)
        .then((buffer) => {
          layer.buffer = fitBuffer(this.ctx, buffer, this.frames);
          if (this.playing) this.#startSource(layer);
        })
        .catch((err) => {
          layer.loading = null;
          throw err;
        });
    }
    return layer.loading;
  }

  /** Starts every layer at the same moment; layers still loading join in phase when they arrive. */
  play() {
    if (this.playing) return this.load();
    this.playing = true;
    this.t0 = this.ctx.currentTime + START_DELAY;
    for (const l of this.layers) if (l.buffer) this.#startSource(l);
    this.#changed();
    return this.load();
  }

  stop() {
    this.playing = false;
    for (const l of this.layers) this.#stopSource(l);
    this.#changed();
  }

  /** Changes a layer: `{ through, level, muted, solo }`, any of them. */
  set(id, changes) {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return;
    for (const k of ["through", "level", "muted", "solo"]) if (k in changes) layer[k] = changes[k];
    this.#apply(false);
  }

  /** Every layer's state: `{ id, name, level, muted, solo, through, loaded }`. */
  state() {
    return this.layers.map(({ id, name, level, muted, solo, through, buffer }) => ({ id, name, level, muted, solo, through, loaded: !!buffer }));
  }

  /** Disconnects everything; the track can't be used afterwards. */
  dispose() {
    this.stop();
    for (const l of this.layers) for (const n of [l.levelNode, l.gate, l.throughSend, l.drySend]) n.disconnect();
    this.dryBus.disconnect();
    this.throughBus.disconnect();
  }

  #startSource(layer) {
    this.#stopSource(layer);
    const src = this.ctx.createBufferSource();
    src.buffer = layer.buffer;
    src.loop = true;
    src.connect(layer.levelNode);
    const { when, offset } = phase(this.ctx.currentTime, this.t0, this.loop);
    src.start(when, offset);
    layer.source = src;
  }

  #stopSource(layer) {
    if (!layer.source) return;
    try {
      layer.source.stop();
    } catch {
      // never started
    }
    layer.source.disconnect();
    layer.source = null;
  }

  #apply(now) {
    const anySolo = this.layers.some((l) => l.solo);
    const t = this.ctx.currentTime;
    const to = (param, v) => {
      if (now) param.value = v;
      else param.setTargetAtTime(v, t, RAMP);
    };
    for (const l of this.layers) {
      to(l.levelNode.gain, l.level);
      to(l.gate.gain, l.muted || (anySolo && !l.solo) ? 0 : 1);
      to(l.throughSend.gain, l.through ? 1 : 0);
      to(l.drySend.gain, l.through ? 0 : 1);
    }
    if (!now) this.#changed();
  }

  #changed() {
    this.onChange?.(this.state());
  }
}
