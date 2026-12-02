import assert from "node:assert/strict";
import { test } from "node:test";
import { LayeredTrack, layerDefaults, phase } from "./layered-track.js";
import { EffectBus } from "./routing.js";
import { loopSeconds, TRACKS } from "./tracks.js";

const groove = TRACKS.groove;

class FakeParam {
  constructor(v) {
    this.value = v;
  }
  cancelScheduledValues() {}
  setTargetAtTime(v) {
    this.value = v;
  }
}
class FakeNode {
  constructor() {
    this.outputs = new Set();
  }
  connect(n) {
    this.outputs.add(n);
    return n;
  }
  disconnect() {
    this.outputs.clear();
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}
class FakeSource extends FakeNode {
  playbackRate = Object.assign(new FakeParam(1), {
    setValueAtTime(v) {
      this.value = v;
    },
  });
  start(when, offset) {
    this.started = { when, offset };
  }
  stop() {
    this.stopped = true;
  }
}
class FakeBuffer {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(c) {
    return this.data[c];
  }
  copyToChannel(src, c) {
    this.data[c].set(src);
  }
}
class FakeContext {
  sampleRate = 48000;
  currentTime = 10;
  sources = [];
  createGain() {
    return new FakeGain();
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createBuffer(c, l, sr) {
    return new FakeBuffer(c, l, sr);
  }
}

const gate = (t, id) => t.layers.find((l) => l.id === id).gate.gain.value;
const sends = (t, id) => {
  const { send } = t.layers.find((x) => x.id === id);
  return { through: send.wet.gain.value, dry: send.dry.gain.value };
};
const busOf = (ctx) => new EffectBus(ctx, new FakeGain());

test("phase keeps late layers in step with the track", () => {
  assert.deepEqual(phase(1, 2, 8), { when: 2, offset: 0 });
  assert.deepEqual(phase(13, 2, 8), { when: 13, offset: 3 });
});

test("the groove is 8 seconds and its layers are the synthesized loops", () => {
  assert.equal(loopSeconds(groove), 8);
  assert.deepEqual(groove.layers.map((l) => l.id), ["drums", "bass", "keys", "pad", "pluck", "voice", "speech"]);
});

test("defaults: the effect's first loop goes through, its others and the core layers play dry, the rest is muted", () => {
  const s = Object.fromEntries(layerDefaults(groove, ["voice", "drums", "pluck"]).map((l) => [l.id, l]));
  assert.equal(s.voice.through, true);
  assert.equal(s.voice.muted, false);
  assert.equal(s.drums.through, false);
  assert.equal(s.pluck.through, false);
  assert.equal(s.pluck.muted, false);
  assert.equal(s.bass.through, false);
  assert.equal(s.bass.muted, false);
  assert.equal(s.pad.muted, true);
  assert.equal(s.speech.muted, true);
});

test("defaults: a first loop the track lacks is skipped", () => {
  const through = layerDefaults(groove, ["nothing", "pad"]).filter((l) => l.through).map((l) => l.id);
  assert.deepEqual(through, ["pad"]);
});

test("defaults: 'mix' means drums, bass and keys", () => {
  const through = layerDefaults(groove, ["mix"]).filter((l) => l.through).map((l) => l.id);
  assert.deepEqual(through, ["drums", "bass", "keys"]);
});

test("defaults: with no matching loop every heard layer goes through", () => {
  const s = layerDefaults(groove, []);
  assert.deepEqual(s.filter((l) => l.through).map((l) => l.id), ["drums", "bass", "keys"]);
});

test("defaults: play along mutes the visitor's part and sends nothing through", () => {
  const s = layerDefaults(groove, ["mix"], { playAlong: "bass" });
  assert.equal(s.find((l) => l.id === "bass").muted, true);
  assert.ok(s.every((l) => !l.through));
});

test("through toggles route a layer between the effect and the dry output", () => {
  const ctx = new FakeContext();
  const fx = new FakeGain();
  const bus = busOf(ctx);
  bus.setEffect(fx);
  const t = new LayeredTrack(ctx, groove, { fetchBuffer: async () => null, bus, state: layerDefaults(groove, ["drums"]) });
  assert.deepEqual(sends(t, "drums"), { through: 1, dry: 0 });
  assert.deepEqual(sends(t, "bass"), { through: 0, dry: 1 });
  assert.ok(t.layers.find((l) => l.id === "drums").send.wet.outputs.has(fx));
  t.set("drums", { through: false });
  assert.deepEqual(sends(t, "drums"), { through: 0, dry: 1 });
});

test("the effect's Off takes every layer around it and On brings back each layer's choice", () => {
  const ctx = new FakeContext();
  const bus = busOf(ctx);
  bus.setEffect(new FakeGain());
  const t = new LayeredTrack(ctx, groove, { fetchBuffer: async () => null, bus, state: layerDefaults(groove, ["drums"]) });
  bus.setEnabled(false);
  assert.deepEqual(sends(t, "drums"), { through: 0, dry: 1 });
  assert.equal(t.state().find((l) => l.id === "drums").through, true);
  t.set("bass", { through: true });
  assert.deepEqual(sends(t, "bass"), { through: 0, dry: 1 });
  bus.setEnabled(true);
  assert.deepEqual(sends(t, "drums"), { through: 1, dry: 0 });
  assert.deepEqual(sends(t, "bass"), { through: 1, dry: 0 });
  assert.deepEqual(sends(t, "keys"), { through: 0, dry: 1 });
});

test("each layer's send carries the track's gain", () => {
  const ctx = new FakeContext();
  const t = new LayeredTrack(ctx, groove, { fetchBuffer: async () => null, bus: busOf(ctx), gain: 0.5 });
  assert.ok(t.layers.every((l) => Math.abs(l.send.input.gain.value - groove.gain * 0.5) < 1e-9));
});

test("a layer switched off is silent, the others play on", () => {
  const ctx = new FakeContext();
  const t = new LayeredTrack(ctx, groove, { fetchBuffer: async () => null, bus: busOf(ctx) });
  t.set("drums", { muted: true });
  assert.equal(gate(t, "drums"), 0);
  assert.equal(gate(t, "bass"), 1);
  t.set("drums", { muted: false });
  assert.equal(gate(t, "drums"), 1);
});

test("every layer starts at one moment; a late one joins in phase with an exact loop length", async () => {
  const ctx = new FakeContext();
  const pending = new Map();
  const fetchBuffer = (id) => {
    const length = id === "voice" ? 47000 * 8 : 48000 * 8 + 2112;
    if (id === "voice") return new Promise((r) => pending.set(id, () => r(new FakeBuffer(2, length, 48000))));
    return Promise.resolve(new FakeBuffer(2, length, 48000));
  };
  const t = new LayeredTrack(ctx, groove, { fetchBuffer, bus: busOf(ctx) });
  const others = t.layers.filter((l) => l.id !== "voice");
  t.load().catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(others.every((l) => l.buffer && l.buffer.length === 48000 * 8));
  t.play();
  const t0 = t.t0;
  assert.ok(ctx.sources.every((s) => s.started.when === t0 && s.started.offset === 0));
  ctx.currentTime = t0 + 11;
  pending.get("voice")();
  await new Promise((r) => setTimeout(r, 0));
  const voice = t.layers.find((l) => l.id === "voice");
  assert.equal(voice.buffer.length, 48000 * 8);
  assert.equal(voice.source.started.when, t0 + 11);
  assert.ok(Math.abs(voice.source.started.offset - 3) < 1e-9);
  t.stop();
  assert.ok(ctx.sources.every((s) => s.stopped));
});

test("defaults: play along with no layer to stand in for keeps the core layers, all dry", () => {
  const s = layerDefaults(groove, [], { playAlong: "" });
  assert.deepEqual(s.filter((l) => !l.muted).map((l) => l.id), ["drums", "bass", "keys"]);
  assert.ok(s.every((l) => !l.through));
});

test("a chosen tempo: the track plays faster or slower, every layer at the new rate and in phase", async () => {
  const ctx = new FakeContext();
  const fetchBuffer = (id) => (id === "voice" ? new Promise(() => {}) : Promise.resolve(new FakeBuffer(2, 48000 * 8, 48000)));
  const t = new LayeredTrack(ctx, groove, { fetchBuffer, bus: busOf(ctx) });
  t.setRate(1.5);
  t.load().catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  t.play();
  assert.ok(ctx.sources.every((s) => s.playbackRate.value === 1.5));
  // 2 s at 1.5× is 3 s into the loop; from there at 0.5×, 4 s more is another 2 s.
  ctx.currentTime = t.t0 + 2;
  t.setRate(0.5);
  assert.ok(Math.abs(t.at - 3) < 1e-9);
  assert.ok(ctx.sources.every((s) => s.playbackRate.value === 0.5));
  ctx.currentTime += 4;
  const late = t.layers.find((l) => l.id === "drums");
  t.set("drums", { muted: false });
  assert.ok(Math.abs(phase(ctx.currentTime, t.t0, t.loop, t.rate, t.at).offset - 5) < 1e-9);
  assert.ok(late.source);
});

test("phase at a rate: offsets count in the track's own seconds", () => {
  assert.deepEqual(phase(4, 2, 8, 2, 1), { when: 4, offset: 5 });
  assert.deepEqual(phase(1, 2, 8, 2, 1), { when: 2, offset: 1 });
});
