// The mini mix on effect pages: the layers of a track (player/tracks.js) as a row of channel strips, each with a
// switch "through the effect or past it", a level, mute (its name) and solo. The audio is player/layered-track.js,
// created on the first Play inside the page's audio context.
//
// Self-contained: main.js gives it the audio context on demand and the two places the layers play to, and puts
// `el` where the controls belong.
import { LayeredTrack, layerDefaults } from "./layered-track.js";
import { TRACKS } from "./tracks.js";

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/**
 * @param {object} o
 * @param {object} o.S - the player's strings (pages.mjs PLAYER_STRINGS)
 * @param {string} o.loopBase - absolute URL of site/media/loops/
 * @param {string} o.build - cache key for the files
 * @param {() => Promise<{ ctx: AudioContext, dryDest: AudioNode, throughDest: AudioNode }>} o.audio - starts audio
 * @param {(playing: boolean) => void} [o.onPlaying]
 * @param {(err: Error) => void} [o.onError]
 * @param {string} [o.track]
 */
export function createMiniMix({ S, loopBase, build, audio, onPlaying = () => {}, onError = console.warn, track: trackId = "groove" }) {
  const track = TRACKS[trackId];
  let state = layerDefaults(track);
  let engine = null;
  let playing = false;
  const buffers = new Map();

  const strips = new Map();
  const list = el("div", { class: "mix-layers", role: "group", "aria-label": S.mix_label });
  for (const l of track.layers) {
    const name = el("button", { type: "button", class: "mix-name", "aria-pressed": "true", title: S.mix_mute, text: l.name });
    const fx = el("button", { type: "button", class: "mix-fx", "aria-pressed": "false", title: S.mix_fx_title, "aria-label": `${l.name}: ${S.mix_fx_title}`, text: S.mix_fx });
    const solo = el("button", { type: "button", class: "mix-solo", "aria-pressed": "false", title: S.mix_solo, "aria-label": `${l.name}: ${S.mix_solo}`, text: "S" });
    const level = el("input", { type: "range", class: "mix-level", min: "0", max: "1", step: "0.01", "aria-label": `${l.name}: ${S.mix_level}` });
    const strip = el("div", { class: "mix-layer", "data-layer": l.id }, name, el("span", { class: "mix-row" }, fx, solo), level);
    name.addEventListener("click", () => change(l.id, { muted: !get(l.id).muted }));
    fx.addEventListener("click", () => change(l.id, { through: !get(l.id).through }));
    solo.addEventListener("click", () => change(l.id, { solo: !get(l.id).solo }));
    level.addEventListener("input", () => change(l.id, { level: Number(level.value) }));
    strips.set(l.id, { strip, name, fx, solo, level });
    list.append(strip);
  }
  const credit = el(
    "span",
    { class: "mix-credit" },
    el("span", { text: track.name }),
    ...(track.placeholder ? [el("span", { class: "mix-badge", title: track.credit, text: S.mix_placeholder })] : []),
  );
  const root = el("div", { class: "mix" }, list, credit);

  const get = (id) => state.find((s) => s.id === id);

  function show() {
    const anySolo = state.some((s) => s.solo);
    for (const s of state) {
      const u = strips.get(s.id);
      const audible = !s.muted && (!anySolo || s.solo);
      u.strip.dataset.through = String(s.through);
      u.strip.dataset.audible = String(audible);
      u.name.setAttribute("aria-pressed", String(!s.muted));
      u.fx.setAttribute("aria-pressed", String(s.through));
      u.solo.setAttribute("aria-pressed", String(s.solo));
      if (document.activeElement !== u.level) u.level.value = String(s.level);
    }
  }

  function change(id, changes) {
    // Unmuting a layer by switching it through the effect is what the visitor means.
    if (changes.through === true && get(id).muted) changes.muted = false;
    state = state.map((s) => (s.id === id ? { ...s, ...changes } : s));
    engine?.set(id, changes);
    show();
  }

  function fetchBuffer(ctx) {
    return (id) => {
      if (!buffers.has(id)) {
        const p = fetch(`${loopBase}${id}.m4a?v=${build}`)
          .then((r) => {
            if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
            return r.arrayBuffer();
          })
          .then((b) => ctx.decodeAudioData(b));
        p.catch(() => buffers.delete(id));
        buffers.set(id, p);
      }
      return buffers.get(id);
    };
  }

  async function play() {
    playing = true;
    onPlaying(true);
    try {
      const { ctx, dryDest, throughDest } = await audio();
      if (!playing) return;
      engine ??= new LayeredTrack(ctx, track, { fetchBuffer: fetchBuffer(ctx), dryDest, throughDest, state });
      await engine.play();
    } catch (err) {
      onError(err);
    }
  }

  function stop() {
    playing = false;
    engine?.stop();
    onPlaying(false);
  }

  show();
  return {
    el: root,
    get playing() {
      return playing;
    },
    play,
    stop,
    toggle: () => (playing ? stop() : play()),
    /** The defaults for an effect's loop list (data.mjs `loops`); a running track keeps playing. */
    setEffect(loops) {
      state = layerDefaults(track, loops ?? []);
      for (const s of state) engine?.set(s.id, s);
      show();
    },
    /** Where through-layers go: the effect's input, or null for all dry (effect off). */
    setThroughDest(node) {
      engine?.setThroughDest(node);
    },
    state: () => state,
  };
}
