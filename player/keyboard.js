// On-screen keys (mouse and multi-touch, glide across keys, velocity from where the key is hit) and the computer
// keyboard in the usual layout: the home row plays the white keys from C, the row above the black keys, by physical
// key position (event.code), so QWERTY, QWERTZ and AZERTY play the same notes. Z / X shift the octave, C / V the
// velocity; the arrow keys left / right shift the octave too. Nothing animates: keys only change on events.

/** Physical key → semitone above the keyboard octave's C (C to E of the next octave). */
export const NOTE_CODES = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
};
export const CONTROL_CODES = ["KeyZ", "KeyX", "KeyC", "KeyV"];
export const RELAYED_CODES = [...Object.keys(NOTE_CODES), ...CONTROL_CODES];

const QWERTY = { Semicolon: ";" };
const FALLBACK = {
  de: { KeyY: "Z", KeyZ: "Y", Semicolon: "Ö" },
  fr: { KeyA: "Q", KeyW: "Z", KeyZ: "W", Semicolon: "M" },
};

/** Label of a physical key on the visitor's layout (navigator.keyboard where the browser has it). */
export async function keyLabels() {
  const codes = RELAYED_CODES;
  const lang = (navigator.language || "en").slice(0, 2).toLowerCase();
  const out = Object.fromEntries(codes.map((c) => [c, FALLBACK[lang]?.[c] ?? QWERTY[c] ?? c.replace("Key", "")]));
  try {
    const map = await navigator.keyboard?.getLayoutMap?.();
    if (map) for (const c of codes) if (map.get(c)) out[c] = map.get(c).toUpperCase();
  } catch {
    // keep the fallback labels
  }
  return out;
}

const BLACK = new Set([1, 3, 6, 8, 10]);
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
/**
 * How the bar's keys row shows: the piano is always drawn (the row keeps its height on every device), and dimmed with
 * the reason as its tooltip where the device plays no notes or the visitor switched the on-screen keys off.
 */
export function keysRow({ notes, on }, S) {
  if (!notes) return { off: true, title: S.notes_na };
  if (!on) return { off: true, title: S.keys_off };
  return { off: false, title: "" };
}

export const noteName = (key) => `${NAMES[key % 12]}${Math.floor(key / 12) - 1}`;

function span(cls, text) {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

export class Keyboard {
  /**
   * @param el container for the keys
   * @param router NoteRouter
   * @param onState called with { octave, velocity } after Z / X / C / V or the buttons
   */
  constructor(el, router, onState) {
    this.el = el;
    this.router = router;
    this.onState = onState;
    /** MIDI key of the computer keyboard's C */
    this.base = 48;
    this.velocity = 100;
    this.labels = Object.fromEntries(RELAYED_CODES.map((c) => [c, c.replace("Key", "")]));
    this.keyEls = new Map();
    this.pointers = new Map();
    this.codesDown = new Map();
    this.octaves = 0;
    this.first = 0;
    router.onChange((key, on) => this.keyEls.get(key)?.classList.toggle("on", on));
    el.addEventListener("pointerdown", (e) => this.pointerDown(e));
    el.addEventListener("pointermove", (e) => this.pointerMove(e));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) el.addEventListener(type, (e) => this.pointerUp(e));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    new ResizeObserver(() => this.layout()).observe(el);
  }

  setLabels(labels) {
    this.labels = labels;
    this.render();
  }

  /** Octaves on screen from the width; with three or more the keys start an octave below the computer keyboard, with five two. */
  layout() {
    const w = this.el.clientWidth;
    if (!w) return;
    const octaves = w < 560 ? 2 : w < 900 ? 3 : w < 1300 ? 4 : 5;
    if (octaves === this.octaves) return;
    this.octaves = octaves;
    this.render();
  }

  render() {
    if (!this.octaves) return;
    const below = this.octaves >= 5 ? 24 : this.octaves >= 3 ? 12 : 0;
    this.first = Math.max(0, Math.min(127 - 12 * this.octaves, this.base - below));
    const last = this.first + 12 * this.octaves;
    const labelOf = new Map(Object.entries(NOTE_CODES).map(([code, semi]) => [this.base + semi, this.labels[code]]));
    const whites = [];
    for (let k = this.first; k <= last; k++) if (!BLACK.has(k % 12)) whites.push(k);
    const ww = 100 / whites.length;
    const frag = document.createDocumentFragment();
    this.keyEls.clear();
    for (let k = this.first; k <= last; k++) {
      const black = BLACK.has(k % 12);
      const key = document.createElement("div");
      key.className = black ? "pk black" : "pk white";
      key.dataset.key = String(k);
      const i = whites.indexOf(black ? k - 1 : k);
      key.style.left = black ? `${(i + 1) * ww - ww * 0.31}%` : `${i * ww}%`;
      key.style.width = black ? `${ww * 0.62}%` : `${ww}%`;
      if (this.router.held(k)) key.classList.add("on");
      const label = labelOf.get(k);
      if (label) key.append(span("pk-kbd", label));
      if (k % 12 === 0) key.append(span("pk-name", noteName(k)));
      key.setAttribute("aria-hidden", "true");
      frag.append(key);
      this.keyEls.set(k, key);
    }
    this.el.replaceChildren(frag);
  }

  keyAt(x, y) {
    const t = document.elementFromPoint(x, y)?.closest?.(".pk");
    return t && this.el.contains(t) ? Number(t.dataset.key) : null;
  }

  velocityAt(key, y) {
    const r = this.keyEls.get(key)?.getBoundingClientRect();
    if (!r) return this.velocity;
    const f = Math.min(1, Math.max(0, (y - r.top) / r.height));
    return Math.round(36 + f * 91);
  }

  pointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const key = this.keyAt(e.clientX, e.clientY);
    if (key === null) return;
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, key);
    this.router.press(`p${e.pointerId}`, key, this.velocityAt(key, e.clientY));
  }

  pointerMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const key = this.keyAt(e.clientX, e.clientY);
    const was = this.pointers.get(e.pointerId);
    if (key === was) return;
    const src = `p${e.pointerId}`;
    if (was !== null) this.router.release(src, was);
    this.pointers.set(e.pointerId, key);
    if (key !== null) this.router.press(src, key, this.velocityAt(key, e.clientY));
  }

  pointerUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const key = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (key !== null) this.router.release(`p${e.pointerId}`, key);
  }

  shiftOctave(delta) {
    const base = Math.max(12, Math.min(96, this.base + 12 * delta));
    if (base === this.base) return;
    this.base = base;
    this.render();
    this.onState?.(this.state());
  }

  shiftVelocity(delta) {
    this.velocity = Math.max(1, Math.min(127, this.velocity + delta));
    this.onState?.(this.state());
  }

  state() {
    return { octave: noteName(this.base), velocity: this.velocity };
  }

  /** A key event from the page or relayed from the device frame; returns true when it was ours. */
  key(type, code, repeat) {
    if (type === "keydown") {
      if (repeat) return code in NOTE_CODES || CONTROL_CODES.includes(code);
      if (code === "KeyZ" || code === "ArrowLeft") return this.shiftOctave(-1), true;
      if (code === "KeyX" || code === "ArrowRight") return this.shiftOctave(1), true;
      if (code === "KeyC") return this.shiftVelocity(-20), true;
      if (code === "KeyV") return this.shiftVelocity(20), true;
      if (!(code in NOTE_CODES) || this.codesDown.has(code)) return code in NOTE_CODES;
      const key = this.base + NOTE_CODES[code];
      this.codesDown.set(code, key);
      this.router.press(`k${code}`, key, this.velocity);
      return true;
    }
    if (type === "keyup" && this.codesDown.has(code)) {
      this.router.release(`k${code}`, this.codesDown.get(code));
      this.codesDown.delete(code);
      return true;
    }
    return false;
  }

  releaseKeys() {
    for (const [code, key] of this.codesDown) this.router.release(`k${code}`, key);
    this.codesDown.clear();
  }
}
