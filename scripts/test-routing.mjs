// Checks player/routing.js against a stand-in for the Web Audio graph: where each send goes with the effect on and
// off, per-send "through effect" choices, and swapping the effect.   node scripts/test-routing.mjs
import assert from "node:assert/strict";
import { EffectBus } from "../player/routing.js";

class Param {
  constructor(v) {
    this.value = v;
  }
  cancelScheduledValues() {}
  setTargetAtTime(v) {
    this.value = v;
  }
}
class Node {
  constructor(name) {
    this.name = name;
    this.gain = new Param(1);
    this.outs = new Set();
  }
  connect(n) {
    this.outs.add(n);
  }
  disconnect() {
    this.outs.clear();
  }
}
const ctx = { currentTime: 0, createGain: () => new Node("gain") };

const level = (send) => ({ wet: send.wet.gain.value, dry: send.dry.gain.value });
const out = new Node("out");
const bus = new EffectBus(ctx, out);
const fx = new Node("fx");

const a = bus.createSend({ level: 0.5 });
assert.equal(a.input.gain.value, 0.5);
assert.deepEqual(level(a), { wet: 1, dry: 0 }, "a new send goes through the effect");
assert.ok(a.dry.outs.has(out));

bus.setEffect(fx);
assert.ok(a.wet.outs.has(fx) && fx.outs.has(bus.fxOut) && bus.fxOut.outs.has(out), "send → effect → out");
const b = bus.createSend({ through: false });
assert.ok(b.wet.outs.has(fx), "a later send is wired to the effect too");
assert.deepEqual(level(b), { wet: 0, dry: 1 }, "a send set around the effect stays dry");

const seen = [];
bus.onChange((on) => seen.push(on));
bus.setEnabled(false);
assert.equal(bus.enabled, false);
assert.deepEqual(level(a), { wet: 0, dry: 1 }, "Off takes every send around the effect");
assert.equal(bus.fxOut.gain.value, 0, "Off mutes the effect's own output");
bus.setEnabled(false);
assert.deepEqual(seen, [false], "listeners hear changes only");

b.setThrough(true);
assert.deepEqual(level(b), { wet: 0, dry: 1 }, "through waits for the effect to be on");
bus.setEnabled(true);
assert.deepEqual(level(a), { wet: 1, dry: 0 });
assert.deepEqual(level(b), { wet: 1, dry: 0 });
assert.equal(bus.fxOut.gain.value, 1);

bus.setEffect(null);
assert.equal(a.wet.outs.size, 0, "no effect, no wet path");
const fx2 = new Node("fx2");
bus.setEffect(fx2);
assert.ok(a.wet.outs.has(fx2) && b.wet.outs.has(fx2), "the next effect takes the sends");

b.dispose();
assert.ok(!bus.sends.has(b));
bus.setEnabled(false);
assert.deepEqual(level(b), { wet: 1, dry: 0 }, "a disposed send is left alone");

console.log("routing: ok");
