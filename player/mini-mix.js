// The mini mix on effect pages: Play track and the layers of a track (player/tracks.js) as a row of channel strips,
// each with its name, FX ("through the effect or past it"), M (mute), S (solo) and a level. The audio is
// player/layered-track.js, created on the first Play inside the page's audio context.
//
// The source in the control bar's source slot (player/main.js). Anything else that plays through the effect can take
// the slot with the same shape: `el`, setChoices(ids, { playAlong }) (data-loops, or null on an instrument), toggle(),
// stop(), `playing` and showEffect(on). `el` holds two groups of the control bar, the track (Play track, its name, key
// and tempo) and the layers; the bar lays them out.
//
// On an instrument the track keeps playing for the visitor to play along: every layer dry, the instrument's own part
// (playAlong) muted, the FX switches hidden. onPlaying(playing) lets the player hold its tempo at the track's.
//
// Each layer plays into its own send of the effect bus (player/routing.js), so the effect's On/Off switch and the
// layers' FX switches act on the same sends: Off takes every layer around the effect and keeps their choices, and
// switching a layer through the effect while it is off switches the effect back on.
import { LayeredTrack, layerDefaults } from "./layered-track.js";
import { TRACKS } from "./tracks.js";

/** Layers are mastered to −1 dBFS; this leaves the effect room to add level. */
const LOOP_GAIN = 0.55;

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
 * @param {{ start(): Promise, ctx: AudioContext, bus: object }} o.audio - the player's audio, started on demand
 * @param {(on: boolean) => void} o.setEffect - the effect's On/Off switch
 * @param {(err: Error) => void} [o.onError]
 * @param {string} [o.track]
 */
export function createMiniMix({ S, loopBase, build, audio, setEffect, onPlaying = () => {}, onError = console.warn, track: trackId = "groove" }) {
  const track = TRACKS[trackId];
  let state = layerDefaults(track);
  let engine = null;
  let playing = false;
  let choices = null;
  let effectOn = true;
  const buffers = new Map();

  const playButton = el("button", { type: "button", class: "player-loop-play player-play", "aria-pressed": "false", text: S.play });
  const strips = new Map();
  const list = el("div", { class: "mix-layers", role: "group", "aria-label": S.mix_label });
  for (const l of track.layers) {
    const name = el("span", { class: "mix-name", title: l.name, text: l.name });
    const fx = el("button", { type: "button", class: "mix-fx", "aria-pressed": "false", title: S.mix_fx_title, "aria-label": `${l.name}: ${S.mix_fx_title}`, text: S.mix_fx });
    const mute = el("button", { type: "button", class: "mix-mute", "aria-pressed": "false", title: S.mix_mute, "aria-label": `${l.name}: ${S.mix_mute}`, text: "M" });
    const solo = el("button", { type: "button", class: "mix-solo", "aria-pressed": "false", title: S.mix_solo, "aria-label": `${l.name}: ${S.mix_solo}`, text: "S" });
    const level = el("input", { type: "range", class: "mix-level", min: "0", max: "1", step: "0.01", "aria-label": `${l.name}: ${S.mix_level}` });
    const strip = el("div", { class: "mix-layer", "data-layer": l.id }, name, el("span", { class: "mix-row" }, fx, mute, solo), level);
    mute.addEventListener("click", () => change(l.id, { muted: !get(l.id).muted }));
    fx.addEventListener("click", () => change(l.id, { through: !get(l.id).through }));
    solo.addEventListener("click", () => change(l.id, { solo: !get(l.id).solo }));
    level.addEventListener("input", () => {
      level.style.setProperty("--v", `${Number(level.value) * 100}%`);
      change(l.id, { level: Number(level.value) });
    });
    strips.set(l.id, { strip, fx, mute, solo, level });
    list.append(strip);
  }
  const meta = el("span", { class: "mix-meta" });
  const credit = el(
    "span",
    { class: "mix-credit" },
    el("span", { class: "mix-title" }, el("span", { text: track.name }), ...(track.placeholder ? [el("span", { class: "mix-badge", title: track.credit, text: S.mix_placeholder })] : [])),
    meta,
  );
  const group = (name, caption, body) => el("div", { class: "bar-group", "data-group": name }, el("span", { class: "bar-cap", "aria-hidden": "true", text: caption }), body);
  const transport = group("transport", S.bar_transport, el("div", { class: "bar-body mix-transport" }, playButton, credit));
  const root = el("div", { class: "player-mix" }, transport, group("layers", S.bar_layers, list));
  playButton.addEventListener("click", () => toggle());

  const get = (id) => state.find((s) => s.id === id);

  let wasPlaying = false;
  function show() {
    const anySolo = state.some((s) => s.solo);
    root.dataset.effect = effectOn ? "on" : "off";
    root.dataset.mode = choices ? "effect" : "along";
    meta.textContent = (choices ? S.mix_meta : S.mix_along).replace("{key}", track.key).replace("{bpm}", String(track.bpm));
    for (const s of state) {
      const u = strips.get(s.id);
      const audible = !s.muted && (!anySolo || s.solo);
      u.strip.dataset.through = String(s.through && effectOn);
      u.strip.dataset.audible = String(audible);
      u.strip.dataset.muted = String(s.muted);
      u.strip.dataset.solo = String(s.solo);
      u.mute.setAttribute("aria-pressed", String(s.muted));
      u.fx.setAttribute("aria-pressed", String(s.through));
      u.solo.setAttribute("aria-pressed", String(s.solo));
      if (document.activeElement !== u.level) u.level.value = String(s.level);
      u.level.style.setProperty("--v", `${Number(u.level.value) * 100}%`);
    }
    playButton.setAttribute("aria-pressed", String(playing));
    playButton.textContent = playing ? S.stop : S.play;
    if (playing !== wasPlaying) onPlaying((wasPlaying = playing));
  }

  function change(id, changes) {
    // Unmuting a layer by switching it through the effect is what the visitor means, and so is switching the effect on.
    if (changes.through === true && get(id).muted) changes.muted = false;
    state = state.map((s) => (s.id === id ? { ...s, ...changes } : s));
    engine?.set(id, changes);
    if (changes.through === true && !effectOn) setEffect(true);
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
    show();
    try {
      await audio.start();
      if (!playing) return;
      if (!audio.bus) throw new Error("no audio");
      engine ??= new LayeredTrack(audio.ctx, track, { fetchBuffer: fetchBuffer(audio.ctx), bus: audio.bus, gain: LOOP_GAIN, state });
      await engine.play();
    } catch (err) {
      onError(err);
    }
  }

  function stop() {
    playing = false;
    engine?.stop();
    show();
  }

  function toggle() {
    return playing ? stop() : play();
  }

  show();
  return {
    el: root,
    get playing() {
      return playing;
    },
    play,
    stop,
    toggle,
    /**
     * The effect's loop list (data-loops) sets the layers' defaults; null (an instrument) plays along: every layer dry,
     * the instrument's own part (playAlong, a layer id) muted. A running track goes on.
     */
    setChoices(ids, { playAlong = null } = {}) {
      choices = ids;
      state = layerDefaults(track, ids ?? [], { playAlong: ids ? null : playAlong ?? "" });
      for (const s of state) engine?.set(s.id, s);
      show();
    },
    /** The effect's On/Off switch changed (the bus already routes the sends): show the FX switches as held. */
    showEffect(on) {
      effectOn = on;
      show();
    },
    state: () => state,
    track,
  };
}
