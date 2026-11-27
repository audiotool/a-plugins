// Merges the note sources of the page (on-screen keys, computer keyboard, MIDI) into one stream for the device: a key
// sounds while any source holds it. The sustain pedal is played by the host here: the Studio builds take no
// controlChange (docs/pm/constraints.md), so note-offs wait while it is down. A device that exports controlChange
// gets CC64 itself instead.

export class NoteRouter {
  constructor() {
    /** key → set of source ids holding it */
    this.holders = new Map();
    /** keys the device currently sounds (note-on sent, no note-off yet) */
    this.sounding = new Set();
    this.sustained = new Set();
    this.pedal = false;
    this.target = null;
    this.listeners = new Set();
  }

  /** The device that gets the notes (or null). Releases everything on the old one. */
  setTarget(device) {
    this.panic();
    this.target = device;
  }

  /** First device for the notes: keys already held (pressed while the audio was starting) sound now. */
  attach(device, vel = 100) {
    this.target = device;
    for (const key of this.holders.keys()) if (!this.sounding.has(key)) this.on(key, vel);
  }

  onChange(fn) {
    this.listeners.add(fn);
  }

  held(key) {
    return this.holders.has(key);
  }

  emit(key) {
    for (const fn of this.listeners) fn(key, this.holders.has(key));
  }

  press(source, key, vel) {
    if (key < 0 || key > 127) return;
    let set = this.holders.get(key);
    if (set?.has(source)) return;
    const wasHeld = !!set;
    if (!set) this.holders.set(key, (set = new Set()));
    set.add(source);
    if (wasHeld) return;
    if (this.sustained.delete(key) || this.sounding.has(key)) this.off(key);
    this.on(key, vel);
    this.emit(key);
  }

  release(source, key, vel = 64) {
    const set = this.holders.get(key);
    if (!set || !set.delete(source)) return;
    if (set.size) return;
    this.holders.delete(key);
    if (this.pedal && !this.nativeSustain) this.sustained.add(key);
    else this.off(key, vel);
    this.emit(key);
  }

  /** Releases every key a source holds (window blur, MIDI input switched off). */
  releaseSource(source) {
    for (const [key, set] of [...this.holders]) if (set.has(source)) this.release(source, key);
  }

  get nativeSustain() {
    return !!this.target?.can("controlChange");
  }

  sustain(down) {
    if (down === this.pedal) return;
    this.pedal = down;
    if (this.nativeSustain) {
      this.target.controlChange(64, down ? 1 : 0);
      return;
    }
    if (down) return;
    for (const key of this.sustained) this.off(key);
    this.sustained.clear();
  }

  /** All notes off: every source lets go, the pedal comes up. */
  panic() {
    const keys = [...this.holders.keys()];
    this.holders.clear();
    this.sustained.clear();
    if (this.pedal && this.nativeSustain) this.target.controlChange(64, 0);
    this.pedal = false;
    for (const key of [...this.sounding]) this.off(key);
    for (const key of keys) this.emit(key);
  }

  on(key, vel) {
    if (!this.target) return;
    this.sounding.add(key);
    this.target.noteOn(key, vel);
  }

  off(key, vel = 64) {
    if (!this.sounding.delete(key)) return;
    this.target?.noteOff(key, vel);
  }
}
