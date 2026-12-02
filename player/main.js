// The playable device at the top of a device page (site/<id>/index.html, written by scripts/build.mjs): the real
// device with its own interface as wide as the page's content, on-screen keys below it (on or off) and a control bar,
// played from them, the computer keyboard or a MIDI keyboard. Effects play a loop through them (three per effect,
// chosen above the device). The interface loads at once; the sound (AudioWorklet and the device's wasm) only on the first
// press inside the player, the first key or Play (autoplay rules, download size).
//
// The player is built once per page load and only swaps the device: a link to another device page (navigate.js)
// keeps the audio context, the keys, the tempo, a running loop and the MIDI connection.
//
// <section class="player" data-device="…" data-base="../play/" data-build="…" data-version="…" data-keys="on|off"
//          data-size="W×H" data-crop="left,top,right,bottom" data-max-height="px" data-loops="id,id,id" data-octave="36"
//          data-loop-base="../media/loops/" data-plugin="uuid" data-name="…" data-login-origins="https://…,…"
//          data-strings="{…}">
// One of Audiotool's own devices has data-native="id" instead of data-plugin: Studio gets the native device.
import { denormalize, DeviceHost, fetchDsp, fetchUi } from "./host.js";
import { Keyboard, keyLabels, NOTE_CODES, RELAYED_CODES } from "./keyboard.js";
import { Midi, midiSupported } from "./midi.js";
import { installNavigation } from "./navigate.js";
import { NoteRouter } from "./notes.js";
import { installOpen } from "./open.js";

/** Audiotool Studio grants a device at most this width; wider interfaces lay out to it. */
const STUDIO_MAX_WIDTH = 1600;
/** MIDI note of the computer keyboard's lowest C (as keyboard.js), unless a device asks for another. */
const DEFAULT_OCTAVE = 48;
/** Loops are mastered to −1 dBFS; this leaves the effect room to add level. */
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

const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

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
    /** MIDI note of the computer keyboard's lowest C: drum machines start their pads lower than melodic devices. */
    octave: Number(ds.octave) || DEFAULT_OCTAVE,
  };
}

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
  const fsButton = el("button", { type: "button", class: "player-fs", "aria-label": S.fullscreen, title: S.fullscreen });
  fsButton.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M1 5V1h4M11 1h4v4M15 11v4h-4M5 15H1v-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
  const box = el("div", { class: "player-box" });
  const stage = el("div", { class: "player-stage" }, box, hint);

  const octave = el("output", { class: "player-out", text: "C3" });
  const down = el("button", { type: "button", class: "player-step", "aria-label": `${S.octave} −`, text: "−" });
  const up = el("button", { type: "button", class: "player-step", "aria-label": `${S.octave} +`, text: "+" });
  const tempo = el("input", { type: "number", min: "40", max: "240", step: "1", value: "120", class: "player-num", "aria-label": S.tempo });
  const panic = el("button", { type: "button", class: "player-btn", text: S.panic });
  const midiBox = el("div", { class: "player-ctl player-midi" });
  // The device's factory presets (manifest.presets), where it has some; "Default" is the sound the page starts with.
  const presetSelect = el("select", { class: "player-select", "aria-label": S.preset });
  const presetBox = el("label", { class: "player-ctl player-presets", hidden: "" }, el("span", { class: "player-label", text: S.preset }), presetSelect);
  // Effects: the loops above the device, a big Play and one button per loop (a click on a loop plays it).
  const loopPlay = el("button", { type: "button", class: "player-loop-play player-play", "aria-pressed": "false", text: S.play });
  const loopChoices = el("div", { class: "player-loop-choices", role: "group", "aria-label": S.loop });
  const loopCtl = el("div", { class: "player-loops" }, loopPlay, el("span", { class: "player-label", text: S.loop }), loopChoices);
  let loopId = null;
  const keysToggle = el("button", { type: "button", class: "player-btn player-keys-toggle", "aria-pressed": "false", text: S.keys_mode });
  const bar = el(
    "div",
    { class: "player-bar" },
    el("div", { class: "player-ctl" }, el("span", { class: "player-label", text: S.octave }), down, octave, up),
    el("label", { class: "player-ctl" }, el("span", { class: "player-label", text: S.tempo }), tempo, el("span", { class: "player-label", text: "BPM" })),
    keysToggle,
    midiBox,
    presetBox,
    el("span", { class: "player-spacer" }),
    panic,
    fsButton,
  );
  const keysEl = el("div", { class: "player-keys", role: "group", "aria-label": S.keys_label });
  root.replaceChildren(loopCtl, stage, keysEl, bar);

  const keyboard = new Keyboard(keysEl, router, (s) => {
    octave.textContent = s.octave;
  });
  octave.textContent = keyboard.state().octave;
  keyLabels().then((labels) => keyboard.setLabels(labels));
  down.addEventListener("click", () => keyboard.shiftOctave(-1));
  up.addEventListener("click", () => keyboard.shiftOctave(1));
  panic.addEventListener("click", () => router.panic());

  let cfg = readConfig(root.dataset);
  if (cfg.octave !== DEFAULT_OCTAVE) keyboard.shiftOctave((cfg.octave - DEFAULT_OCTAVE) / 12);

  // --- on-screen keys on or off (remembered per device) -------------------------------------------------------------
  let keysOn = true;
  const keyModeKey = () => `aplugins.keyboard.${cfg.device}`;
  function setKeysOn(on, remember) {
    keysOn = on;
    keysEl.hidden = !on;
    keysToggle.setAttribute("aria-pressed", String(on));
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
  });
  if (midiSupported()) {
    const connect = el("button", { type: "button", class: "player-btn", text: S.midi_connect });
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
    if (isFull()) {
      const height = Math.max(120, root.clientHeight - (keysEl.hidden ? 0 : keysEl.offsetHeight) - bar.offsetHeight);
      const s = Math.min(width / cw, height / ch);
      boxW = Math.floor(cw * s);
      boxH = Math.floor(ch * s);
    }
    box.style.width = `${boxW}px`;
    box.style.height = `${boxH}px`;
    keysEl.style.width = `${boxW}px`;
    const frame = shown?.frame;
    if (!frame) return;
    const s = boxW / cw;
    frame.style.width = `${W}px`;
    frame.style.height = `${H}px`;
    frame.style.transform = `translate(${-cl * s}px, ${-ct * s}px) scale(${s})`;
  }
  new ResizeObserver(fit).observe(root);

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
  fsButton.addEventListener("click", () => {
    if (pseudoFull) setPseudoFull(false);
    else if (fullscreenElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (fullscreenEnabled()) (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
    else setPseudoFull(true);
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
  let loopIn = null;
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

  /** Starts the shown device's sound in the running context and routes notes and the loop to it. */
  async function startDevice(host, gen) {
    say(fill(S.loading, { pct: 0 }));
    const wasm = await fetchDsp(`${base}devices/`, host.manifest, (f) => gen === generation && say(fill(S.loading, { pct: Math.round(f * 100) })));
    if (gen !== generation) return;
    host.setTempo(Number(tempo.value) || 120);
    await host.startAudio(ctx, wasm, { onFault });
    if (gen !== generation) return;
    host.node.connect(out);
    if (cfg.loops) loopIn.connect(host.node);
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
      loopIn = ctx.createGain();
      loopIn.gain.value = LOOP_GAIN;
      running = true;
      await ready;
      if (shown && !shown.node) await startDevice(shown, generation);
      window.__aPluginsPlayer = { ctx, out, router, keyboard, midi, get device() { return shown; }, get loop() { return loop; } };
    })().catch((err) => {
      console.warn(err);
      say(S.error_load);
    });
    return audio;
  }

  // --- loops (effects) ---------------------------------------------------------------------------------------------
  const loop = { playing: false, source: null, buffers: new Map() };

  function loopBuffer(id) {
    if (!loop.buffers.has(id)) {
      loop.buffers.set(
        id,
        fetch(`${loopBase}${id}.m4a?v=${build}`)
          .then((r) => {
            if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
            return r.arrayBuffer();
          })
          .then((b) => ctx.decodeAudioData(b)),
      );
      loop.buffers.get(id).catch(() => loop.buffers.delete(id));
    }
    return loop.buffers.get(id);
  }

  function stopSource() {
    loop.source?.stop();
    loop.source?.disconnect();
    loop.source = null;
  }

  function showPlaying() {
    loopPlay.setAttribute("aria-pressed", String(loop.playing));
    loopPlay.textContent = loop.playing ? S.stop : S.play;
  }

  async function playLoop() {
    loop.playing = true;
    showPlaying();
    await startAudio();
    const id = loopId;
    try {
      const buffer = await loopBuffer(id);
      if (!loop.playing || loopId !== id || !cfg.loops) return;
      stopSource();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(loopIn);
      src.start();
      loop.source = src;
    } catch (err) {
      console.warn(err);
      say(S.error_load);
    }
  }

  function stopLoop() {
    loop.playing = false;
    stopSource();
    showPlaying();
  }

  loopPlay.addEventListener("click", () => (loop.playing ? stopLoop() : playLoop()));
  function chooseLoop(id) {
    loopId = id;
    for (const b of loopChoices.children) b.setAttribute("aria-pressed", String(b.dataset.loop === id));
  }
  loopChoices.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-loop]");
    if (!b) return;
    chooseLoop(b.dataset.loop);
    playLoop();
  });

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
    loopIn?.disconnect();
    if (shown) shown.dispose();
    shown = null;
    fitSize = cfg.size;
    say("");

    // Effects: the loop choice of this effect; a running loop goes on if this effect offers it too.
    loopCtl.hidden = !cfg.loops;
    if (cfg.loops) {
      const current = loopId;
      loopChoices.replaceChildren(...cfg.loops.map((id) => el("button", { type: "button", class: "player-loop-choice", "data-loop": id, "aria-pressed": "false", text: S.loops[id] ?? id })));
      const keep = cfg.loops.includes(current);
      chooseLoop(keep ? current : cfg.loops[0]);
      if (!keep && loop.playing) playLoop();
    } else if (loop.playing) stopLoop();

    const storedKeys = readLocal(keyModeKey());
    setKeysOn(storedKeys ? storedKeys === "on" : cfg.keys, false);

    ready = (async () => {
      const manifest = await manifestOf(cfg);
      const html = await fetchUi(`${base}devices/`, manifest);
      if (gen !== generation) return;
      const host = new DeviceHost(manifest);
      host.onResize = (w, h) => {
        if (w > 0 && h > 0) fitSize = { w: Math.min(w, STUDIO_MAX_WIDTH), h };
        fit();
      };
      host.onFrameEvent = onFrameEvent;
      shown = host;
      showPresets(manifest);
      host.showUi(box, html, RELAYED_CODES);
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
    presetBox.hidden = !list.length;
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

  function setTempo() {
    const bpm = Math.max(40, Math.min(240, Math.round(Number(tempo.value) || 120)));
    tempo.value = String(bpm);
    shown?.setTempo(bpm);
  }
  tempo.addEventListener("change", setTempo);

  // --- input --------------------------------------------------------------------------------------------------------
  const typing = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const playKey = (type, code, repeat) => {
    if (type === "keydown" && code in NOTE_CODES) startAudio();
    return keyboard.key(type, code, repeat);
  };
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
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
  return { root, load, snapshot, applySettings };
}

const root = document.querySelector(".player[data-device]");
if (root) {
  const player = createPlayer(root);
  installNavigation(player);
  installOpen(player);
}
