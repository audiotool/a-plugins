// The playable device at the top of a device page (site/<id>/index.html, written by scripts/build.mjs): a line that
// names the device and says what to press, the real device with its own interface as wide as the page's content,
// on-screen keys below it (on or off) and one control bar under everything, played from the keys, the computer keyboard
// or a MIDI keyboard. Effects play a track of several layers through them: the bar starts with the source (Play track
// and the mini mix, player/mini-mix.js: each layer through the effect or past it) and the effect's On/Off switch (the
// B key, player/routing.js). The bar is the same on every device: what
// doesn't apply (notes on most effects, the effect switch on an instrument) is disabled. The interface loads at once; the sound
// (AudioWorklet and the device's wasm) only on the first press inside the player, the first key or Play (autoplay
// rules, download size).
//
// The player is built once per page load and only swaps the device: a link to another device page (navigate.js)
// keeps the audio context, the keys, the tempo, a running track and the MIDI connection.
//
// <section class="player" data-device="…" data-base="../play/" data-build="…" data-version="…" data-keys="on|off"
//          data-size="W×H" data-crop="left,top,right,bottom" data-max-height="px" data-loops="id,id,id" data-octave="36"
//          data-notes="off" data-loop-base="../media/loops/" data-plugin="uuid" data-name="…" data-kind="…"
//          data-author="…" data-role="effect|instrument|drums" data-hint="…" data-potd data-login-origins="https://…,…"
//          data-signup-origins="https://…" data-tour="steps" data-strings="{…}">
// One of Audiotool's own devices has data-native="id" instead of data-plugin: Studio gets the native device.
import { denormalize, DeviceHost, fetchDsp, fetchUi, normalize } from "./host.js";
import { icon, injectIcons } from "./icons.js";
import { Keyboard, keyLabels, keysRow, NOTE_CODES, RELAYED_CODES } from "./keyboard.js";
import { DRAG_SLOP, dragTempo, parseTempo, TEMPO_MAX, TEMPO_MIN } from "./tempo.js";
import { Midi, midiSupported } from "./midi.js";
import { createMiniMix } from "./mini-mix.js";
import { installNavigation } from "./navigate.js";
import { NoteRouter } from "./notes.js";
import { installOpen } from "./open.js";
import { EffectBus } from "./routing.js";
import { OPEN_PAGE_UI, spacePlays } from "./space.js";

/** Audiotool Studio grants a device at most this width; wider interfaces lay out to it. */
const STUDIO_MAX_WIDTH = 1600;
/** MIDI note of the computer keyboard's lowest C (as keyboard.js), unless a device asks for another. */
const DEFAULT_OCTAVE = 48;
/** The effect's On/Off switch; relayed from the device frame like the note keys. */
const BYPASS_CODE = "KeyB";
/** Play track and Stop, from anywhere on the page (space.js); relayed from the device frame too. */
const SPACE_CODE = "Space";
/** The keys the start line and the key hint name. */
const HINT_CODES = ["KeyA", "KeyS", "KeyD", "KeyF"];
/** Fitting to the window never makes a device smaller than this (px): a very short window scrolls instead. */
const MIN_FIT_HEIGHT = 200;
/** Space kept clear between the start line and the bar (px). */
const STRIP_ROOM = 12;
/** The start line never gets narrower than this (px) to follow a device scaled down to fit. */
const STRIP_MIN_WIDTH = 520;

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

const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
/** A string with **bold** parts as nodes (text only, no markup from the data). */
const rich = (s) => String(s).split("**").map((part, i) => (i % 2 ? el("b", { text: part }) : part));

function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode: the choice lasts for this page only
  }
}

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const fullscreenEnabled = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

function audioSupported() {
  return typeof AudioWorkletNode === "function" && typeof DecompressionStream === "function" && typeof WebAssembly === "object";
}

/** The device a player section describes. */
function readConfig(ds) {
  const [w, h] = (ds.size || "1242x931").split("x").map(Number);
  return {
    device: ds.device,
    version: ds.version || "",
    keys: ds.keys !== "off",
    size: { w, h },
    crop: ds.crop ? ds.crop.split(",").map(Number) : [0, 0, 0, 0],
    maxHeight: Number(ds.maxHeight) || 0,
    loops: ds.loops ? ds.loops.split(",") : null,
    /** On an instrument, the track's layer the visitor plays instead (data-play-along); "" plays on top of all of it. */
    playAlong: ds.playAlong || "",
    /** Whether the device plays notes; most effects don't, and then the note controls are hidden. */
    notes: ds.notes !== "off",
    /** MIDI note of the computer keyboard's lowest C: drum machines start their pads lower than melodic devices. */
    octave: Number(ds.octave) || DEFAULT_OCTAVE,
  };
}

const touchOnly = () => matchMedia("(hover: none) and (pointer: coarse)").matches;

function createPlayer(root) {
  const S = JSON.parse(root.dataset.strings);
  // Absolute, so they still hold after navigate.js moved to a page at another depth (the start page is one too).
  const base = new URL(root.dataset.base, location.href).href;
  const build = root.dataset.build || "";
  const loopBase = new URL(root.dataset.loopBase || "", location.href).href;
  const router = new NoteRouter();

  // --- markup ---------------------------------------------------------------------------------------------------
  // Only loading progress and errors, over the device's lower left corner: nothing below the device moves when it shows.
  const hint = el("span", { class: "player-status", role: "status", "aria-live": "polite", hidden: "" });
  injectIcons();
  const fsButton = el("button", { type: "button", class: "player-fs", "aria-label": S.fullscreen, title: S.fullscreen }, icon("fullscreen"));
  const box = el("div", { class: "player-box" });
  const stage = el("div", { class: "player-stage" }, box, hint);

  // The start line: what the device is and what to press, and the guided tour where the device has one (site/tour.js
  // starts it from data-tour-start). On a phone it carries the labelled full screen button.
  const stripText = el("p", { class: "player-strip-text" });
  const tourStart = el("button", { type: "button", class: "player-strip-tour", "data-tour-start": "", hidden: "", text: S.tour_start });
  const fsPlay = el("button", { type: "button", class: "player-fs-play", text: S.fullscreen_play });
  const strip = el("div", { class: "player-strip" }, stripText, tourStart, fsPlay);

  const octave = el("output", { class: "player-out", text: "C3" });
  const down = el("button", { type: "button", class: "player-step", "aria-label": `${S.octave} −` }, icon("minus"));
  const up = el("button", { type: "button", class: "player-step", "aria-label": `${S.octave} +` }, icon("plus"));
  // Tempo: a readout (drag it, or click to type in the field that opens in its place).
  const tempo = el("input", { type: "text", inputmode: "numeric", value: "120", class: "player-num", "aria-label": S.tempo, hidden: "" });
  const tempoValue = el("span", { class: "tempo-value", text: "120" });
  const tempoReadout = el(
    "div",
    { class: "player-tempo", role: "spinbutton", tabindex: "0", "aria-label": S.tempo, "aria-valuemin": String(TEMPO_MIN), "aria-valuemax": String(TEMPO_MAX), "aria-valuenow": "120", title: S.tempo_hint },
    tempoValue,
    el("span", { class: "tempo-label", "aria-hidden": "true", text: "BPM" }),
    tempo,
  );
  const panic = el("button", { type: "button", class: "player-btn", text: S.panic });
  const midiBox = el("div", { class: "player-ctl player-midi" });
  // The device's factory presets (manifest.presets), where it has some; "Default" is the sound the page starts with.
  const presetSelect = el("select", { class: "player-select", "aria-label": S.preset });
  /** A section of the control bar, set off from its neighbours by a hairline. */
  const group = (name, ...body) => el("div", { class: "bar-group", "data-group": name }, ...body);
  const presetBox = el("label", { class: "player-ctl player-presets" }, el("span", { class: "player-label", text: S.preset }), presetSelect);
  const keysToggle = el("button", { type: "button", class: "player-btn player-keys-toggle", "aria-pressed": "false", text: S.keys_mode });
  const octaveCtl = el("div", { class: "player-ctl player-octave" }, el("span", { class: "player-label", text: S.octave }), down, octave, up);

  // Effects: the bar starts with what plays through the effect (the source slot) and the effect's On/Off switch.
  const audioApi = {
    start: () => startAudio(),
    get ctx() {
      return ctx;
    },
    get bus() {
      return bus;
    },
  };
  const source = createMiniMix({
    S,
    loopBase,
    build,
    audio: audioApi,
    setEffect: (on) => setEffect(on),
    onError: (err) => {
      console.warn(err);
      say(S.error_load);
    },
  });
  const sourceSlot = el("div", { class: "player-source" }, source.el);
  const bypass = el(
    "button",
    { type: "button", class: "player-bypass", "aria-pressed": "true", "aria-keyshortcuts": "B", title: S.effect_title },
    icon("instrument-fx"),
    el("span", { class: "visually-hidden", text: `${S.effect} ` }),
    el("span", { class: "visually-hidden player-bypass-state" }),
  );
  const effectGroup = group("effect", bypass);
  const keysEl = el("div", { class: "player-keys", role: "group", "aria-label": S.keys_label });
  const keyHint = el("p", { class: "player-key-hint", "aria-hidden": "true", hidden: "" });
  const keyZone = el("div", { class: "player-keyzone" }, keysEl, keyHint);
  const keysGroup = group("keys", keyZone);
  // The controls that are set now and then (octave, on-screen keys, MIDI, notes off, presets) wait behind one button.
  const moreButton = el("summary", { class: "player-fs bar-more-button", "aria-label": S.bar_more, title: S.bar_more }, icon("more-vertical"));
  const more = el("details", { class: "bar-more" }, moreButton, el("div", { class: "bar-pop", role: "group", "aria-label": S.bar_more }, octaveCtl, keysToggle, midiBox, panic, presetBox));
  let hasPresets = false;
  /** The bar looks the same on every device: what doesn't apply to this one is disabled, its tooltip says why. */
  function paintApplies() {
    const notes = cfg.notes;
    for (const c of [down, up, keysToggle, panic, ...midiBox.querySelectorAll("button, select")]) {
      c.disabled = !notes;
      c.title = notes ? "" : S.notes_na;
    }
    paintKeys();
    presetSelect.disabled = !hasPresets;
    presetSelect.title = hasPresets ? "" : S.presets_na;
    const settings = notes || hasPresets;
    moreButton.setAttribute("aria-disabled", String(!settings));
    moreButton.title = settings ? S.bar_more : S.settings_na;
    if (!settings) more.open = false;
    bypass.disabled = !cfg.loops;
    bypass.title = cfg.loops ? S.effect_title : S.effect_na;
  }
  moreButton.addEventListener("click", (e) => {
    if (moreButton.getAttribute("aria-disabled") === "true") e.preventDefault();
  });
  document.addEventListener("click", (e) => {
    if (more.open && !more.contains(e.target)) more.open = false;
  });
  more.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && more.open) {
      more.open = false;
      moreButton.focus();
    }
  });
  // One row as Studio's top bar (player.css): the track and its layers, the effect's switch, tempo with the settings
  // button beside it (as Studio's ⋮ beside its metronome), full screen; the keys under it on every device.
  const bar = el(
    "div",
    { class: "player-bar", role: "group", "aria-label": S.bar_label },
    el(
      "div",
      { class: "player-bar-in" },
      sourceSlot,
      effectGroup,
      group("tempo", tempoReadout, more),
      group("view", fsButton),
      keysGroup,
    ),
  );
  // The line about the device sits under it, next to the controls.
  root.replaceChildren(stage, strip, bar);
  // On the page the bar is fixed to the bottom of the window (player.css); the page keeps its height free below its
  // content (--player-bar-h), so the bar never covers the end of the device or the page. A tutorial's frame keeps the
  // bar in its flow.
  if (!root.hasAttribute("data-embed")) {
    const html = document.documentElement;
    html.classList.add("has-player-bar");
    new ResizeObserver(() => {
      html.style.setProperty("--player-bar-h", `${bar.offsetHeight}px`);
      fit();
    }).observe(bar);
  }

  const keyboard = new Keyboard(keysEl, router, (s) => {
    octave.textContent = s.octave;
  });
  octave.textContent = keyboard.state().octave;
  let hintKeys = HINT_CODES.map((c) => c.replace("Key", "")).join(" ");
  keyLabels().then((labels) => {
    keyboard.setLabels(labels);
    hintKeys = HINT_CODES.map((c) => labels[c]).join(" ");
    showStart();
  });

  // --- the start line and the key hint ------------------------------------------------------------------------------
  /** The key hint goes after the first note of the visit, on any device. */
  let played = false;
  router.onChange((key, on) => {
    if (!on || played) return;
    played = true;
    keyHint.classList.add("is-gone");
    setTimeout(() => (keyHint.hidden = true), 400);
  });
  function showStart() {
    const ds = root.dataset;
    const touch = touchOnly();
    const role = ds.role || (cfg.loops ? "effect" : "instrument");
    const todo = ds.hint || S[`start_${role}${touch ? "_touch" : ""}`] || S.start_instrument;
    stripText.replaceChildren(
      ...(ds.potd !== undefined ? [el("span", { class: "player-strip-kicker", text: S.potd })] : []),
      el("b", { class: "player-strip-name", text: ds.name || "" }),
      ...(ds.kind ? [el("span", { class: "player-strip-kind", text: fill(S.strip_by, { kind: ds.kind, author: ds.author || "" }) })] : []),
      el("span", { class: "player-strip-do" }, ...rich(fill(todo, { keys: hintKeys }))),
    );
    tourStart.hidden = !ds.tour;
    tourStart.title = fill(S.tour_steps, { n: ds.tour || "" });
    keyHint.replaceChildren(...rich(fill(S[touch ? "keys_hint_touch" : "keys_hint"], { keys: hintKeys })));
    keyHint.hidden = played || !cfg.notes || !keysOn;
  }
  down.addEventListener("click", () => keyboard.shiftOctave(-1));
  up.addEventListener("click", () => keyboard.shiftOctave(1));
  panic.addEventListener("click", () => router.panic());

  let cfg = readConfig(root.dataset);
  if (cfg.octave !== DEFAULT_OCTAVE) keyboard.shiftOctave((cfg.octave - DEFAULT_OCTAVE) / 12);

  // --- on-screen keys on or off (remembered per device) -------------------------------------------------------------
  let keysOn = true;
  const keyModeKey = () => `aplugins.keyboard.${cfg.device}`;
  function paintKeys() {
    const row = keysRow({ notes: cfg.notes, on: keysOn }, S);
    keyZone.classList.toggle("is-off", row.off);
    keyZone.title = row.title;
  }
  function setKeysOn(on, remember) {
    keysOn = on;
    paintKeys();
    keysToggle.setAttribute("aria-pressed", String(on));
    keyHint.hidden = played || !cfg.notes || !on;
    if (remember) writeLocal(keyModeKey(), on ? "on" : "off");
    keyboard.layout();
    fit();
  }
  keysToggle.addEventListener("click", () => setKeysOn(!keysOn, true));

  // --- MIDI: one connection for the whole visit ----------------------------------------------------------------------
  const midi = new Midi(router, (inputs) => {
    const select = el("select", { class: "player-select", "aria-label": S.midi_label });
    select.append(el("option", { value: "all", text: inputs.length ? S.midi_all : S.midi_none }));
    for (const i of inputs) select.append(el("option", { value: i.id, text: i.name }));
    select.value = inputs.some((i) => i.id === midi.selected) ? midi.selected : "all";
    select.addEventListener("change", () => midi.select(select.value));
    midiBox.replaceChildren(el("span", { class: "player-label", text: "MIDI" }), select);
    paintApplies();
  });
  if (midiSupported()) {
    const connect = el("button", { type: "button", class: "player-btn" }, icon("midi"), S.midi_connect);
    const denied = () => {
      midi.forget();
      midiBox.replaceChildren(el("span", { class: "player-note", text: S.midi_denied }));
    };
    connect.addEventListener("click", () => midi.enable().catch(denied));
    midiBox.append(connect);
    if (midi.remembered) midi.enable().catch(() => midi.forget());
  } else {
    midiBox.append(el("span", { class: "player-note", text: S.midi_unsupported }));
  }

  // --- fitting: the device as wide as the page, the keys as wide as the device -------------------------------------
  let fitSize = cfg.size;
  let shown = null;
  // Every interface gets exactly the size it reports, as in Studio, and is scaled as a whole. The empty frame some
  // interfaces keep around their panel ([left, top, right, bottom] in reported pixels) is cut off.
  function fit() {
    const W = fitSize.w;
    const H = fitSize.h;
    const [cl, ct, cr, cb] = cfg.crop;
    const cw = W - cl - cr;
    const ch = H - ct - cb;
    const width = root.clientWidth;
    let boxW = width;
    let boxH = Math.round((width * ch) / cw);
    if (cfg.maxHeight && boxH > cfg.maxHeight) {
      boxH = cfg.maxHeight;
      boxW = Math.round((cfg.maxHeight * cw) / ch);
    }
    // The whole device in view, kept to its shape: in full screen above the bar; on the page below the sticky header,
    // with the line under it and above the fixed bar. A tutorial's frame grows to the player instead.
    const height = isFull() ? root.clientHeight - bar.offsetHeight : root.hasAttribute("data-embed") ? Infinity : pageRoom();
    if (boxH > height) {
      const s = Math.max(MIN_FIT_HEIGHT, height) / ch;
      boxW = Math.min(width, Math.floor(cw * s));
      boxH = Math.floor((boxW * ch) / cw);
    }
    box.style.width = `${boxW}px`;
    box.style.height = `${boxH}px`;
    // The line about the device stays under it: as wide as the device, unless that's too narrow to read.
    strip.style.maxWidth = boxW < width ? `${Math.max(boxW, STRIP_MIN_WIDTH)}px` : "";
    const frame = shown?.frame;
    if (!frame) return;
    const s = boxW / cw;
    frame.style.width = `${W}px`;
    frame.style.height = `${H}px`;
    frame.style.transform = `translate(${-cl * s}px, ${-ct * s}px) scale(${s})`;
  }
  /** The window's height for the device on the page: below the sticky header, above the start line and the bar. */
  function pageRoom() {
    const header = document.querySelector(".nav");
    const headerH = header && getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0;
    const gap = parseFloat(getComputedStyle(root).marginTop) || 0;
    const stripH = strip.offsetHeight ? strip.offsetHeight + STRIP_ROOM : 0;
    return window.innerHeight - headerH - gap - stripH - bar.offsetHeight;
  }
  new ResizeObserver(fit).observe(root);
  new ResizeObserver(fit).observe(strip);
  window.addEventListener("resize", fit);

  // --- full screen -------------------------------------------------------------------------------------------------
  // Where the browser has no full screen for elements (iPhone), the player covers the window instead.
  let pseudoFull = false;
  function isFull() {
    return pseudoFull || fullscreenElement() === root;
  }
  function setPseudoFull(on) {
    pseudoFull = on;
    root.classList.toggle("is-pseudo-full", on);
    document.documentElement.classList.toggle("player-covering", on);
    onFullscreen();
  }
  const toggleFull = () => {
    if (pseudoFull) setPseudoFull(false);
    else if (fullscreenElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (fullscreenEnabled()) (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
    else setPseudoFull(true);
  };
  fsButton.addEventListener("click", toggleFull);
  // A phone turns the device sideways for it, where the browser lets a page do that.
  fsPlay.addEventListener("click", async () => {
    if (isFull() || !fullscreenEnabled()) return toggleFull();
    try {
      await (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
    } catch {
      return setPseudoFull(true);
    }
    try {
      await screen.orientation?.lock?.("landscape");
    } catch {
      // no orientation lock here: the device just fills the screen as it is held
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pseudoFull) setPseudoFull(false);
  });
  const onFullscreen = () => {
    const on = isFull();
    root.classList.toggle("is-full", on);
    const label = on ? S.fullscreen_exit : S.fullscreen;
    fsButton.setAttribute("aria-label", label);
    fsButton.title = label;
    fit();
  };
  document.addEventListener("fullscreenchange", onFullscreen);
  document.addEventListener("webkitfullscreenchange", onFullscreen);

  // --- audio -------------------------------------------------------------------------------------------------------
  let ctx = null;
  let out = null;
  /** Effects: the source's sends through the effect or around it, and the On/Off switch (player/routing.js). */
  let bus = null;
  let audio = null;
  let running = false;
  /** Counts device loads: a slower load that a newer one overtook stops where it is. */
  let generation = 0;
  let ready = Promise.resolve();

  const say = (text) => {
    hint.textContent = text;
    hint.hidden = !text;
  };
  const onFault = () => {
    router.panic();
    say(S.fault);
  };
  if (!audioSupported()) say(S.error_browser);

  /** Starts the shown device's sound in the running context and routes notes and, on an effect, the source to it. */
  async function startDevice(host, gen) {
    say(fill(S.loading, { pct: 0 }));
    const wasm = await fetchDsp(`${base}devices/`, host.manifest, (f) => gen === generation && say(fill(S.loading, { pct: Math.round(f * 100) })));
    if (gen !== generation) return;
    host.setTempo(Number(tempo.value) || 120);
    await host.startAudio(ctx, wasm, { onFault });
    if (gen !== generation) return;
    if (cfg.loops) bus.setEffect(host.node);
    else host.node.connect(out);
    router.attach(host, keyboard.velocity);
    say("");
  }

  /** The first press, key or Play: audio context (in the gesture itself), worklet, then the device's DSP. Loading does
   *  not wait for the context to run: iOS Safari starts audio on touchend or click, not on pointerdown. */
  function startAudio() {
    if (audio || !audioSupported()) return audio;
    ctx = new AudioContext({ latencyHint: "interactive" });
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    ctx.resume().catch(() => {});
    audio = (async () => {
      say(fill(S.loading, { pct: 0 }));
      await ctx.audioWorklet.addModule(`${base}fmx-processor.js?v=${build}`);
      out = ctx.createGain();
      out.connect(ctx.destination);
      bus = new EffectBus(ctx, out);
      bus.setEnabled(effectOn);
      bus.onChange(showEffect);
      running = true;
      await ready;
      if (shown && !shown.node) await startDevice(shown, generation);
      window.__aPluginsPlayer = { ctx, out, bus, source, router, keyboard, midi, get device() { return shown; } };
    })().catch((err) => {
      console.warn(err);
      say(S.error_load);
    });
    return audio;
  }

  // --- the effect's On/Off switch -----------------------------------------------------------------------------------
  /** The switch before the audio runs; after that the bus holds it. */
  let effectOn = true;
  function showEffect(on) {
    effectOn = on;
    bypass.setAttribute("aria-pressed", String(on));
    bypass.querySelector(".player-bypass-state").textContent = on && cfg.loops ? S.effect_on : S.effect_off;
    root.classList.toggle("is-bypassed", !on);
    source.showEffect(on);
  }
  function setEffect(on) {
    if (bus) bus.setEnabled(on);
    else showEffect(on);
  }
  showEffect(true);
  bypass.addEventListener("click", () => setEffect(!effectOn));

  // --- devices -----------------------------------------------------------------------------------------------------
  const manifests = new Map();
  async function manifestOf(c) {
    const key = `${c.device}@${c.version}`;
    if (!manifests.has(key)) {
      const res = await fetch(`${base}devices/${c.device}.json?v=${c.version}`);
      if (!res.ok) throw new Error(`${c.device}: HTTP ${res.status}`);
      manifests.set(key, await res.json());
    }
    return manifests.get(key);
  }

  /** Shows the device a player section describes, in place of the current one. */
  function load(dataset) {
    const gen = ++generation;
    const before = cfg.octave;
    cfg = readConfig(dataset);
    // Moving to a device with another start octave keeps any shift the visitor made.
    if (cfg.octave !== before) keyboard.shiftOctave((cfg.octave - before) / 12);
    router.setTarget(null);
    bus?.setEffect(null);
    if (shown) shown.dispose();
    shown = null;
    fitSize = cfg.size;
    say("");

    // Effects: this effect's layer defaults (a running track goes on), and every new effect starts switched on.
    source.setChoices(cfg.loops, { playAlong: cfg.playAlong });
    setEffect(true);
    showEffect(effectOn);
    hasPresets = false;
    paintApplies();

    const storedKeys = readLocal(keyModeKey());
    setKeysOn(storedKeys ? storedKeys === "on" : cfg.keys, false);
    showStart();

    ready = (async () => {
      const manifest = await manifestOf(cfg);
      const html = await fetchUi(`${base}devices/`, manifest);
      if (gen !== generation) return;
      const host = new DeviceHost(manifest);
      if (saved?.device === cfg.device) setSound(host, saved.sound);
      saved = null;
      host.onResize = (w, h) => {
        if (w > 0 && h > 0) fitSize = { w: Math.min(w, STUDIO_MAX_WIDTH), h };
        fit();
      };
      host.onFrameEvent = onFrameEvent;
      shown = host;
      showPresets(manifest);
      host.showUi(box, html, [...RELAYED_CODES, BYPASS_CODE, SPACE_CODE]);
      fit();
      if (running) await startDevice(host, gen);
    })().catch((err) => {
      console.warn(err);
      if (gen === generation) say(S.error_load);
    });
    return ready;
  }

  function showPresets(manifest) {
    const list = manifest.presets ?? [];
    hasPresets = list.length > 0;
    paintApplies();
    presetSelect.replaceChildren(el("option", { value: "", text: S.preset_default }), ...list.map((p, i) => el("option", { value: String(i), text: p.name })));
    presetSelect.value = "";
  }
  /** The page's start sound as [id, plain value] pairs. */
  const startValues = (host) => Object.entries(host.manifest.start ?? {}).map(([id, n]) => [Number(id), denormalize(host.params.get(Number(id)), n)]);
  presetSelect.addEventListener("change", () => {
    const host = shown;
    if (!host) return;
    const m = host.manifest;
    const chosen = presetSelect.value === "" ? null : m.presets?.[Number(presetSelect.value)];
    if (chosen) host.applyPreset({ values: chosen.values, state: chosen.state });
    else {
      const stateful = m.presets?.some((p) => p.state !== undefined);
      host.applyPreset({ values: startValues(host), state: m.customState ?? (stateful ? null : undefined) });
    }
    presetSelect.blur();
  });

  /** The start sound with `values` ([id, plain value] pairs) on top, as a tutorial step sets it. */
  async function applySettings(values) {
    await ready;
    if (!shown) return;
    shown.applyPreset({ values: [...startValues(shown), ...values] });
    presetSelect.value = "";
  }

  /** The device's tempo and the track's: the track follows it (mini-mix.js setTempo). It holds through Play. */
  function setTempo(bpm) {
    tempo.value = String(bpm);
    tempoValue.textContent = tempo.value;
    tempoReadout.setAttribute("aria-valuenow", tempo.value);
    shown?.setTempo(bpm);
    source.setTempo?.(bpm);
  }
  const bpmNow = () => parseTempo(tempo.value) ?? 120;
  // Drag up or down; a press that doesn't move opens the field.
  let drag = null;
  tempoReadout.addEventListener("pointerdown", (e) => {
    if (!tempo.hidden || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    tempoReadout.focus();
    tempoReadout.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, start: bpmNow(), moved: false };
  });
  tempoReadout.addEventListener("pointermove", (e) => {
    if (drag?.id !== e.pointerId) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > DRAG_SLOP) drag.moved = true;
    if (drag.moved) setTempo(dragTempo(drag.start, dy));
    tempoReadout.classList.toggle("is-dragging", drag.moved);
  });
  const endDrag = (e, cancelled) => {
    if (drag?.id !== e.pointerId) return;
    const click = !drag.moved && !cancelled;
    drag = null;
    tempoReadout.classList.remove("is-dragging");
    if (click) editTempo();
  };
  tempoReadout.addEventListener("pointerup", (e) => endDrag(e, false));
  tempoReadout.addEventListener("pointercancel", (e) => endDrag(e, true));
  tempoReadout.addEventListener("dblclick", () => editTempo());
  tempoReadout.addEventListener("keydown", (e) => {
    if (e.target !== tempoReadout) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") setTempo(dragTempo(bpmNow(), e.key === "ArrowUp" ? -step : step));
    else if (e.key === "Enter") editTempo();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  let tempoBefore = 120;
  function editTempo() {
    if (!tempo.hidden) return;
    tempoBefore = bpmNow();
    tempo.hidden = false;
    tempoReadout.classList.add("is-editing");
    tempo.focus();
    tempo.select();
  }
  function closeTempo(keep) {
    if (tempo.hidden) return;
    const typed = parseTempo(tempo.value);
    setTempo(keep && typed !== null ? typed : tempoBefore);
    tempo.hidden = true;
    tempoReadout.classList.remove("is-editing");
  }
  tempo.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      closeTempo(e.key === "Enter");
      tempoReadout.focus();
    }
  });
  tempo.addEventListener("blur", () => closeTempo(true));

  // --- input --------------------------------------------------------------------------------------------------------
  const typing = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const playKey = (type, code, repeat) => {
    if (code === BYPASS_CODE && cfg.loops) {
      if (type === "keydown" && !repeat) setEffect(!effectOn);
      return true;
    }
    if (code in NOTE_CODES && !cfg.notes) return false;
    if (type === "keydown" && code in NOTE_CODES) startAudio();
    return keyboard.key(type, code, repeat);
  };
  // Space: a keydown the track took takes its keyup too, so a clicked button under the focus doesn't press as well.
  let spaceTaken = false;
  const pageOpen = () => !!document.querySelector(OPEN_PAGE_UI);
  const keyboardFocus = (t) => {
    try {
      return t instanceof Element && t.matches(":focus-visible");
    } catch {
      return false;
    }
  };
  const onSpace = (e) => {
    if (e.type === "keyup") {
      if (spaceTaken) e.preventDefault();
      spaceTaken = false;
      return;
    }
    if (!spacePlays(e.target, { keyboardFocus: keyboardFocus(e.target), open: pageOpen() })) return;
    e.preventDefault();
    spaceTaken = true;
    if (!e.repeat) source.toggle();
  };
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === SPACE_CODE) return onSpace(e);
    if (typing(e.target)) return;
    if (playKey(e.type, e.code, e.repeat)) e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);
  window.addEventListener("blur", () => {
    // Focus moving into the device frame keeps the keys: their key-ups arrive relayed from there.
    if (document.activeElement?.tagName !== "IFRAME") keyboard.releaseKeys();
  });
  root.addEventListener("pointerdown", () => startAudio(), true);

  function onFrameEvent(d) {
    if (d.np === "gesture") startAudio();
    else if (d.np === "blur") {
      if (!document.hasFocus()) keyboard.releaseKeys();
    } else if (d.code === SPACE_CODE) {
      if (d.type === "keydown" && !d.repeat && !pageOpen()) source.toggle();
    } else playKey(d.type, d.code, d.repeat);
  }

  // A hidden tab plays nothing: notes off, audio thread paused; back on the page it resumes (or on the next touch).
  document.addEventListener("visibilitychange", () => {
    if (!ctx || !running) return;
    if (document.hidden) {
      keyboard.releaseKeys();
      router.panic();
      ctx.suspend();
    } else ctx.resume();
  });
  const wake = () => ctx && ctx.state !== "running" && ctx.state !== "closed" && !document.hidden && ctx.resume().catch(() => {});
  for (const type of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) window.addEventListener(type, wake, { capture: true, passive: true });

  /**
   * The shown device as it is set now, for "Open in Audiotool" (open.js); null while it loads. A plugin's values are
   * normalized, a native device's plain (its fields hold plain values).
   */
  function snapshot() {
    if (!shown) return null;
    const name = root.dataset.name || shown.manifest.name;
    if (root.dataset.native) {
      const params = new Map(shown.manifest.params.map((p) => [p.id, p]));
      const values = Object.fromEntries([...shown.normalized].filter(([id]) => params.has(Number(id))).map(([id, n]) => [id, denormalize(params.get(Number(id)), n)]));
      return { native: root.dataset.native, name, values, state: shown.customState };
    }
    if (!root.dataset.plugin) return null;
    return { plugin: root.dataset.plugin, name, values: Object.fromEntries(shown.normalized), state: shown.customState };
  }

  /** A snapshot's values and custom state on `host` before its interface and DSP start from them. */
  function setSound(host, sound) {
    for (const [id, v] of Object.entries(sound.values ?? {})) {
      const p = host.params.get(Number(id));
      if (!p || !Number.isFinite(v)) continue;
      host.normalized.set(p.id, sound.native ? normalize(p, v) : Math.min(1, Math.max(0, v)));
    }
    if (sound.state !== undefined) host.customState = sound.state;
  }

  /** The device shows with a snapshot's sound (open.js: one the visitor left for Audiotool's sign-in with). */
  let saved = null;
  function restore(sound) {
    saved = { device: cfg.device, sound };
  }

  // In a tutorial's frame: the page sets a step's sound ("Set it for me") and sizes the frame to the player.
  if (root.hasAttribute("data-embed") && window.parent !== window) {
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (e.source !== window.parent || e.origin !== location.origin || d?.np !== "a-plugins") return;
      if (d.t === "set" && Array.isArray(d.values)) applySettings(d.values);
    });
    // The body's own height, not the frame's: the frame may be taller than the player and must be able to shrink.
    const report = () => window.parent.postMessage({ np: "a-plugins", t: "height", h: Math.ceil(document.body.getBoundingClientRect().height) + 8 }, location.origin);
    new ResizeObserver(report).observe(document.body);
  }

  load(root.dataset);
  /** `bar`, `sourceSlot` and `audio` (start(), ctx, bus) are for whatever else plays through the effect. */
  return { root, load, snapshot, restore, applySettings, bar, sourceSlot, source, audio: audioApi, setEffect };
}

const root = document.querySelector(".player[data-device]");
if (root) {
  const player = createPlayer(root);
  installNavigation(player);
  installOpen(player);
}
