import assert from "node:assert/strict";
import { test } from "node:test";

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.style = { setProperty: (k, v) => (this.style[k] = v) };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click ?? []) fn();
  }
  find(cls) {
    if (this.className.split(" ").includes(cls)) return this;
    for (const c of this.children) {
      const hit = c instanceof FakeElement && c.find(cls);
      if (hit) return hit;
    }
    return null;
  }
}
globalThis.document = { createElement: (tag) => new FakeElement(tag), activeElement: null };

const { createMiniMix } = await import("./mini-mix.js");

const S = { mix_meta: "{key} · {bpm} BPM", mix_along: "Play along in {key}", play: "Play track", stop: "Stop", mix_label: "Layers", mix_mute: "Mute", mix_fx: "FX", mix_fx_title: "Through the effect", mix_solo: "Solo", mix_level: "Level", mix_placeholder: "Placeholder" };
function make() {
  const calls = [];
  const playing = [];
  const mix = createMiniMix({ S, loopBase: "/", build: "", audio: { start: async () => {} }, setEffect: (on) => calls.push(on), onPlaying: (on) => playing.push(on) });
  mix.setChoices(["drums"]);
  const layers = mix.el.find("mix-layers");
  const strip = (id) => layers.children.find((s) => s.attributes["data-layer"] === id);
  return { mix, calls, playing, strip, btn: (id, cls) => strip(id).find(cls) };
}

test("the bar gets two groups: the track and the layers, every layer named (in full in its tooltip)", () => {
  const { mix } = make();
  assert.ok(mix.el.find("mix-transport").find("player-loop-play"));
  assert.equal(mix.el.find("mix-key").textContent, "A minor · 120 BPM");
  const names = mix.el.find("mix-layers").children.map((s) => s.find("mix-name"));
  const speech = names.find((n) => n.attributes.title === "Spoken vocal");
  assert.equal(speech.textContent, "Speech");
});

test("M mutes a layer: pressed, strip marked muted and silent", () => {
  const { btn, strip } = make();
  btn("bass", "mix-mute").click();
  assert.equal(btn("bass", "mix-mute").getAttribute("aria-pressed"), "true");
  assert.equal(strip("bass").dataset.muted, "true");
  assert.equal(strip("bass").dataset.audible, "false");
  btn("bass", "mix-mute").click();
  assert.equal(strip("bass").dataset.audible, "true");
});

test("S solos a layer and silences the others", () => {
  const { btn, strip } = make();
  btn("keys", "mix-solo").click();
  assert.equal(strip("keys").dataset.solo, "true");
  assert.equal(strip("keys").dataset.audible, "true");
  assert.equal(strip("drums").dataset.audible, "false");
});

test("Effect Off holds the FX choices; FX on a layer while Off switches the effect back on", () => {
  const { mix, btn, strip, calls } = make();
  assert.equal(strip("drums").dataset.through, "true");
  mix.showEffect(false);
  assert.equal(mix.el.dataset.effect, "off");
  assert.equal(strip("drums").dataset.through, "false");
  assert.equal(btn("drums", "mix-fx").getAttribute("aria-pressed"), "true");
  btn("pad", "mix-fx").click();
  assert.deepEqual(calls, [true]);
  assert.equal(strip("pad").dataset.muted, "false");
});

test("on an instrument the track plays along: all dry, the instrument's part muted, a running track goes on", () => {
  const { mix, strip, playing } = make();
  mix.play();
  mix.setChoices(null, { playAlong: "keys" });
  assert.equal(mix.playing, true);
  assert.equal(mix.el.dataset.mode, "along");
  assert.equal(mix.el.find("mix-key").textContent, "Play along in A minor");
  assert.equal(strip("keys").dataset.muted, "true");
  assert.equal(strip("drums").dataset.audible, "true");
  for (const s of mix.state()) assert.equal(s.through, false);
  mix.stop();
  assert.deepEqual(playing, [true, false]);
});
