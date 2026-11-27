// MIDI keyboards over Web MIDI: every channel, note on / off with velocity, sustain (CC64), all notes off
// (CC120 / CC123); pitch bend and the mod wheel only reach devices that export them. The first connection is asked
// for on a click (the browser shows its permission prompt then). After that the connection and the chosen input are
// remembered: switching devices keeps the same connection, and the next page load connects again on its own (the
// browser remembers the permission, so no prompt). Safari has no Web MIDI; midiSupported() tells the page.

export const midiSupported = () => typeof navigator.requestMIDIAccess === "function";

const STORE = "aplugins.midi";

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "null");
  } catch {
    return null;
  }
}

function writeStore(value) {
  try {
    if (value) localStorage.setItem(STORE, JSON.stringify(value));
    else localStorage.removeItem(STORE);
  } catch {
    // private mode: remembered for this page only
  }
}

export class Midi {
  /**
   * @param router NoteRouter
   * @param onInputs called with [{ id, name }] whenever the inputs change
   */
  constructor(router, onInputs) {
    this.router = router;
    this.onInputs = onInputs;
    this.access = null;
    /** "all" or an input id */
    this.selected = "all";
    /** the chosen input's name: ids can change between visits, names stay */
    this.selectedName = readStore()?.input ?? null;
  }

  /** Connected before: true when the page should connect again without a click. */
  get remembered() {
    return readStore()?.on === true;
  }

  async enable() {
    if (this.access) return;
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this.bind();
    writeStore({ on: true, input: this.selectedName });
    this.bind();
  }

  /** Forgets the connection (permission denied or revoked). */
  forget() {
    writeStore(null);
  }

  inputs() {
    return this.access ? [...this.access.inputs.values()].map((i) => ({ id: i.id, name: i.name || i.manufacturer || i.id })) : [];
  }

  select(id) {
    this.selected = id;
    this.selectedName = id === "all" ? null : (this.inputs().find((i) => i.id === id)?.name ?? null);
    writeStore({ on: true, input: this.selectedName });
    this.bind();
  }

  bind() {
    if (!this.access) return;
    if (this.selectedName) {
      const match = this.inputs().find((i) => i.name === this.selectedName);
      if (match) this.selected = match.id;
    }
    for (const input of this.access.inputs.values()) {
      const use = input.state !== "disconnected" && (this.selected === "all" || this.selected === input.id);
      const was = !!input.onmidimessage;
      input.onmidimessage = use ? (e) => this.message(input.id, e.data) : null;
      if (was && !use) this.router.releaseSource(`m${input.id}`);
    }
    this.onInputs?.(this.inputs());
  }

  message(id, data) {
    const [status, a = 0, b = 0] = data;
    const kind = status & 0xf0;
    const src = `m${id}`;
    if (kind === 0x90 && b > 0) this.router.press(src, a, b);
    else if (kind === 0x80 || kind === 0x90) this.router.release(src, a, b || 64);
    else if (kind === 0xb0) {
      if (a === 64) this.router.sustain(b >= 64);
      else if (a === 120 || a === 123) this.router.panic();
      else if (a === 1 && this.router.target?.can("controlChange")) this.router.target.controlChange(1, b / 127);
    } else if (kind === 0xe0 && this.router.target?.can("pitchBend")) {
      this.router.target.pitchBend(Math.max(-1, (((b << 7) | a) - 8192) / 8191));
    }
  }
}
