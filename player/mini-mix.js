// The mini mix on effect pages: Play track and the layers of a track (player/tracks.js) as a row of small strips, each
// its name as an on/off switch and FX ("through the effect or past it"); the track's mix sets the levels. The audio is
// player/layered-track.js, created on the first Play inside the page's audio context.
//
// The source in the control bar's source slot (player/main.js). Anything else that plays through the effect can take
// the slot with the same shape: `el`, setChoices(ids, { playAlong }) (data-loops, or null on an instrument), toggle(),
// stop(), `playing` and showEffect(on). `el` holds two groups of the control bar, the track (Play track, its name, key
// and tempo) and the layers; the bar lays them out.
//
// On an instrument the track keeps playing for the visitor to play along: every layer dry, the instrument's own part
// (playAlong) off, the FX switches disabled. setTempo(bpm) sets the track's speed to the player's tempo.
//
// Each layer plays into its own send of the effect bus (player/routing.js), so the effect's On/Off switch and the
// layers' FX switches act on the same sends: Off takes every layer around the effect and keeps their choices, and
// switching a layer through the effect while it is off switches the effect back on.
import { LayeredTrack, layerDefaults } from "./layered-track.js";
import { icon } from "./icons.js";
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
export function createMiniMix({ S, loopBase, build, audio, setEffect, onError = console.warn, track: trackId = "groove" }) {
  const track = TRACKS[trackId];
  let state = layerDefaults(track);
  let engine = null;
  let playing = false;
  let choices = null;
  let effectOn = true;
  let bpm = track.bpm;
  const buffers = new Map();

  const playLabel = el("span", { class: "visually-hidden", text: S.play });
  const playButton = el("button", { type: "button", class: "player-loop-play player-play", "aria-pressed": "false" }, icon("play-filled"), playLabel);
  const strips = new Map();
  const list = el("div", { class: "mix-layers", role: "group", "aria-label": S.mix_label });
  for (const l of track.layers) {
    // The name is the layer's switch: its lamp lit while the layer plays.
    const on = el("button", { type: "button", class: "mix-on", "aria-pressed": "false", title: `${l.name}: ${S.mix_on}`, "aria-label": l.name }, el("span", { class: "mix-name", text: l.short ?? l.name }));
    // FX with its lamp ahead of the label, lit while the layer goes through the effect.
    const fx = el("button", { type: "button", class: "mix-fx", "aria-pressed": "false", title: S.mix_fx_title, "aria-label": `${l.name}: ${S.mix_fx_title}` }, el("span", { class: "mix-led", "aria-hidden": "true" }), el("span", { class: "mix-fx-label", text: S.mix_fx }));
    const strip = el("div", { class: "mix-layer", "data-layer": l.id }, on, fx);
    on.addEventListener("click", () => change(l.id, { muted: !get(l.id).muted }));
    fx.addEventListener("click", () => change(l.id, { through: !get(l.id).through }));
    strips.set(l.id, { strip, on, fx });
    list.append(strip);
  }
  const meta = el("span", { class: "mix-key" });
  const credit = el(
    "span",
    { class: "mix-credit" },
    el("span", { class: "mix-title", text: track.name }),
    el("span", { class: "mix-meta" }, meta, ...(track.placeholder ? [el("span", { class: "mix-badge", title: track.credit, text: S.mix_placeholder })] : [])),
  );
  const transport = el("div", { class: "bar-group mix-transport", "data-group": "transport" }, playButton, credit);
  const root = el("div", { class: "player-mix" }, transport, el("div", { class: "bar-group", "data-group": "layers" }, list));
  playButton.addEventListener("click", () => toggle());

  const get = (id) => state.find((s) => s.id === id);

  let wasPlaying = false;
  function show() {
    root.dataset.effect = effectOn ? "on" : "off";
    root.dataset.mode = choices ? "effect" : "along";
    meta.textContent = (choices ? S.mix_meta : S.mix_along).replace("{key}", track.key).replace("{bpm}", String(bpm));
    for (const s of state) {
      const u = strips.get(s.id);
      u.strip.dataset.through = String(s.through && effectOn);
      u.strip.dataset.on = String(!s.muted);
      u.on.setAttribute("aria-pressed", String(!s.muted));
      u.fx.setAttribute("aria-pressed", String(s.through));
      u.fx.disabled = !choices;
      u.fx.title = choices ? S.mix_fx_title : S.mix_fx_na;
    }
    playButton.setAttribute("aria-pressed", String(playing));
    playLabel.textContent = playButton.title = playing ? S.stop : S.play;
    if (playing !== wasPlaying) playButton.replaceChildren(icon((wasPlaying = playing) ? "stop-filled" : "play-filled"), playLabel);
  }

  function change(id, changes) {
    // Switching a layer on by sending it through the effect is what the visitor means, and so is switching the effect on.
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
      engine.setRate(bpm / track.bpm);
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
    /** The player's tempo: the track follows it (its pitch with it, see LayeredTrack.setRate). */
    setTempo(value) {
      bpm = value;
      engine?.setRate(bpm / track.bpm);
      show();
    },
    state: () => state,
    track,
  };
}
