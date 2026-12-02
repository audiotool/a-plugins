// The mini mix: a track of several layers (player/tracks.js) that loop in sync, each with a level, on or off (muted), and
// a switch that sends it through the effect or past it. Layers that load late join in phase.
//
//   layer source → level → gate (on/off) ──── → send of the effect bus (player/routing.js) ─┬→ the effect → out
//                                                                                          └→ out, past the effect
//
// Each layer's "through" choice is its send's; the effect's On/Off switch (bus.setEnabled) takes every send around the
// effect at once and leaves the choices as they are, so switching it back on restores them.
import { loopSeconds } from "./tracks.js";

/** Seconds of a level or switch change: short enough to feel instant, long enough not to click. */
const RAMP = 0.015;
/** Lead time before the first beat, so every layer can be scheduled at the same moment. */
const START_DELAY = 0.06;

/**
 * Where a layer's source starts so it plays in phase with the track: `when` in context time and `offset` into the loop.
 * The track was (or will be) at `at` seconds into the loop at context time `t0`, and runs at `rate` since.
 */
export function phase(now, t0, loop, rate = 1, at = 0) {
  if (now <= t0) return { when: t0, offset: at };
  return { when: now, offset: (at + (now - t0) * rate) % loop };
}

/**
 * The starting state of every layer. `wanted` is the effect's loop list (data.mjs `loops`, its favourite first): the
 * first of them that the track has goes through the effect, the others and the core layers are heard dry beside it, the
 * rest is muted. `playAlong` is the id of a layer the visitor plays themselves (instruments): it is muted and nothing
 * goes through. An empty string plays along with no layer to stand in for.
 */
export function layerDefaults(track, wanted = [], { playAlong = null } = {}) {
  const ids = new Set(track.layers.map((l) => l.id));
  const expand = (id) => (id === "mix" ? track.mix : [id]).filter((x) => ids.has(x));
  const listed = new Set(wanted.flatMap(expand));
  const through = new Set(wanted.map(expand).find((group) => group.length) ?? []);
  const along = playAlong !== null;
  const fallback = !through.size && !along;
  return track.layers.map((l) => {
    const heard = l.core || listed.has(l.id);
    return {
      id: l.id,
      name: l.name,
      level: l.level,
      muted: l.id === playAlong || !heard,
      through: !along && (through.has(l.id) || (fallback && heard)),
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
   * @param {{ createSend(o: { level: number, through: boolean }): object }} opts.bus - the effect bus (player/routing.js)
   * @param {number} [opts.gain] - the whole track's level on top of track.gain
   * @param {ReturnType<typeof layerDefaults>} [opts.state] - starting state (default: layerDefaults(track))
   */
  constructor(ctx, track, { fetchBuffer, bus, gain = 1, state = layerDefaults(track) }) {
    this.ctx = ctx;
    this.track = track;
    this.loop = loopSeconds(track);
    this.frames = Math.round(this.loop * ctx.sampleRate);
    this.fetchBuffer = fetchBuffer;
    this.playing = false;
    this.t0 = 0;
    /** Seconds into the loop at t0. */
    this.at = 0;
    /**
     * Playback speed (chosen tempo / the track's). Web Audio has no time-stretch, so the pitch moves with it, as on a
     * turntable.
     */
    this.rate = 1;
    /** Called after every change of state, with the layers' state. */
    this.onChange = null;

    const sendLevel = (track.gain ?? 1) * gain;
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
        send: bus.createSend({ level: sendLevel, through: s.through }),
      };
      layer.levelNode.connect(layer.gate);
      layer.gate.connect(layer.send.input);
      return layer;
    });
    this.#apply(true);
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
    this.at = 0;
    for (const l of this.layers) if (l.buffer) this.#startSource(l);
    this.#changed();
    return this.load();
  }

  stop() {
    this.playing = false;
    for (const l of this.layers) this.#stopSource(l);
    this.#changed();
  }

  /** Plays at `rate` times the track's speed from now on, every layer in step. */
  setRate(rate) {
    if (!(rate > 0) || rate === this.rate) return;
    const now = this.ctx.currentTime;
    if (this.playing && now > this.t0) {
      this.at = phase(now, this.t0, this.loop, this.rate, this.at).offset;
      this.t0 = now;
    }
    this.rate = rate;
    for (const l of this.layers) l.source?.playbackRate.setValueAtTime(rate, Math.max(now, this.t0));
  }

  /** Changes a layer: `{ through, level, muted }`, any of them. */
  set(id, changes) {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return;
    for (const k of ["through", "level", "muted"]) if (k in changes) layer[k] = changes[k];
    this.#apply(false);
  }

  /** Every layer's state: `{ id, name, level, muted, through, loaded }`. */
  state() {
    return this.layers.map(({ id, name, level, muted, through, buffer }) => ({ id, name, level, muted, through, loaded: !!buffer }));
  }

  /** Disconnects everything; the track can't be used afterwards. */
  dispose() {
    this.stop();
    for (const l of this.layers) {
      l.levelNode.disconnect();
      l.gate.disconnect();
      l.send.dispose();
    }
  }

  #startSource(layer) {
    this.#stopSource(layer);
    const src = this.ctx.createBufferSource();
    src.buffer = layer.buffer;
    src.loop = true;
    src.playbackRate.value = this.rate;
    src.connect(layer.levelNode);
    const { when, offset } = phase(this.ctx.currentTime, this.t0, this.loop, this.rate, this.at);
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
    const t = this.ctx.currentTime;
    const to = (param, v) => {
      if (now) param.value = v;
      else param.setTargetAtTime(v, t, RAMP);
    };
    for (const l of this.layers) {
      to(l.levelNode.gain, l.level);
      to(l.gate.gain, l.muted ? 0 : 1);
      if (l.send.through !== l.through) l.send.setThrough(l.through);
    }
    if (!now) this.#changed();
  }

  #changed() {
    this.onChange?.(this.state());
  }
}
