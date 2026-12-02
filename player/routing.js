// How audio sources reach the output on an effect page: each source (a loop, or one layer of a mix) gets a send that
// goes through the effect or around it, and the effect's On/Off switch (the B key) takes every send around it at once.
//
//   send.input ─┬─ wet ─→ effect ─→ fxOut ─┐
//               └─ dry ─────────────────────┴─→ out
//
// A send goes through the effect only while it is set to (send.setThrough) and the effect is on (bus.setEnabled). The
// effect's own output fades with the switch too, so Off is the plain source, without the effect's tail or its own
// noise. Switching fades over a few milliseconds, so it doesn't click while the music plays.

/** Time constant of the fades (setTargetAtTime): about 30 ms to settle. */
const FADE = 0.008;

export class EffectBus {
  /** @param ctx AudioContext  @param out node everything ends in */
  constructor(ctx, out) {
    this.ctx = ctx;
    this.out = out;
    this.fxOut = ctx.createGain();
    this.fxOut.connect(out);
    this.effect = null;
    this.on = true;
    this.sends = new Set();
    this.listeners = new Set();
  }

  get enabled() {
    return this.on;
  }

  /** The effect's node (an AudioNode with one input), or null between devices. */
  setEffect(node) {
    for (const s of this.sends) s.wet.disconnect();
    this.effect = node;
    if (!node) return;
    node.connect(this.fxOut);
    for (const s of this.sends) s.wet.connect(node);
  }

  /** The On/Off switch: false takes every send around the effect and mutes the effect itself. */
  setEnabled(on) {
    on = !!on;
    if (on === this.on) return;
    this.on = on;
    this.fade(this.fxOut.gain, on ? 1 : 0);
    for (const s of this.sends) s.update();
    for (const fn of this.listeners) fn(on);
  }

  /** Called with the new state after every change of the switch. */
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A new way in for a source: connect the source to `send.input`. `level` is its gain, `through` whether it goes
   *  through the effect while the effect is on. */
  createSend({ level = 1, through = true } = {}) {
    const send = new Send(this, level, through);
    this.sends.add(send);
    if (this.effect) send.wet.connect(this.effect);
    return send;
  }

  fade(param, value) {
    param.cancelScheduledValues(this.ctx.currentTime);
    param.setTargetAtTime(value, this.ctx.currentTime, FADE);
  }
}

class Send {
  constructor(bus, level, through) {
    const { ctx } = bus;
    this.bus = bus;
    this.through = through;
    this.input = ctx.createGain();
    this.input.gain.value = level;
    this.wet = ctx.createGain();
    this.dry = ctx.createGain();
    this.input.connect(this.wet);
    this.input.connect(this.dry);
    this.dry.connect(bus.out);
    const wet = this.wetNow();
    this.wet.gain.value = wet ? 1 : 0;
    this.dry.gain.value = wet ? 0 : 1;
  }

  wetNow() {
    return this.through && this.bus.on;
  }

  update() {
    const wet = this.wetNow();
    this.bus.fade(this.wet.gain, wet ? 1 : 0);
    this.bus.fade(this.dry.gain, wet ? 0 : 1);
  }

  /** Whether this source goes through the effect (while the effect is on). */
  setThrough(on) {
    this.through = !!on;
    this.update();
  }

  setLevel(level) {
    this.bus.fade(this.input.gain, level);
  }

  dispose() {
    this.bus.sends.delete(this);
    for (const n of [this.input, this.wet, this.dry]) n.disconnect();
  }
}
