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
  replaceChildren(...nodes) {
    this.children = [...nodes];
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
globalThis.document = { createElement: (tag) => new FakeElement(tag), createElementNS: (_, tag) => new FakeElement(tag), activeElement: null };

const { createMiniMix } = await import("./mini-mix.js");

const S = { mix_meta: "{key} · {bpm} BPM", mix_along: "Play along in {key}", play: "Play track", stop: "Stop", mix_label: "Layers", mix_on: "On or off", mix_fx: "FX", mix_fx_title: "Through the effect", mix_fx_na: "No effect here", mix_placeholder: "Placeholder" };
function make() {
  const calls = [];
  const mix = createMiniMix({ S, loopBase: "/", build: "", audio: { start: async () => {} }, setEffect: (on) => calls.push(on) });
  mix.setChoices(["drums"]);
  const layers = mix.el.find("mix-layers");
  const strip = (id) => layers.children.find((s) => s.attributes["data-layer"] === id);
  return { mix, calls, strip, btn: (id, cls) => strip(id).find(cls) };
}

test("the bar gets two groups: the track and the layers, every layer named (in full in its tooltip)", () => {
  const { mix } = make();
  assert.ok(mix.el.find("mix-transport").find("player-loop-play"));
  assert.equal(mix.el.find("mix-key").textContent, "A minor · 120 BPM");
  const speech = mix.el.find("mix-layers").children.find((s) => s.attributes["data-layer"] === "speech");
  assert.equal(speech.find("mix-on").attributes["aria-label"], "Spoken vocal");
  assert.equal(speech.find("mix-name").textContent, "Speech");
  for (const cls of ["mix-mute", "mix-solo", "mix-level"]) assert.equal(speech.find(cls), null);
});

test("the name switches a layer on and off: pressed while on, the strip marked", () => {
  const { btn, strip, mix } = make();
  assert.equal(btn("bass", "mix-on").getAttribute("aria-pressed"), "true");
  btn("bass", "mix-on").click();
  assert.equal(btn("bass", "mix-on").getAttribute("aria-pressed"), "false");
  assert.equal(strip("bass").dataset.on, "false");
  assert.equal(mix.state().find((s) => s.id === "bass").muted, true);
  btn("bass", "mix-on").click();
  assert.equal(strip("bass").dataset.on, "true");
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
  assert.equal(strip("pad").dataset.on, "true");
});

test("on an instrument the track plays along: all dry, the instrument's part off, a running track goes on", () => {
  const { mix, strip } = make();
  mix.play();
  mix.setChoices(null, { playAlong: "keys" });
  assert.equal(mix.playing, true);
  assert.equal(mix.el.dataset.mode, "along");
  assert.equal(mix.el.find("mix-key").textContent, "Play along in A minor");
  assert.equal(strip("keys").dataset.on, "false");
  assert.equal(strip("drums").dataset.on, "true");
  for (const s of mix.state()) assert.equal(s.through, false);
  for (const s of mix.el.find("mix-layers").children) {
    const fx = s.find("mix-fx");
    assert.equal(fx.disabled, true, "FX shown but disabled on an instrument");
    assert.equal(fx.title, "No effect here");
  }
  mix.setChoices(["drums"]);
  assert.equal(strip("drums").find("mix-fx").disabled, false);
  mix.stop();
  assert.equal(mix.playing, false);
});

test("Play is an icon button: play while stopped, stop while playing, its name for screen readers", () => {
  const { mix } = make();
  const play = mix.el.find("player-loop-play");
  const iconOf = () => play.children[0].children[0].attributes.href;
  assert.equal(iconOf(), "#tribe-play-filled");
  assert.equal(play.title, "Play track");
  mix.play();
  assert.equal(iconOf(), "#tribe-stop-filled");
  assert.equal(play.title, "Stop");
  mix.stop();
  assert.equal(iconOf(), "#tribe-play-filled");
});

test("a layer pill: its name only; FX with its lamp ahead of the label, lit while the layer goes through", () => {
  const { mix, strip } = make();
  assert.equal(strip("drums").find("mix-name").textContent, "Drums");
  const fx = strip("drums").find("mix-fx");
  assert.deepEqual(fx.children.map((c) => c.className), ["mix-led", "mix-fx-label"]);
  assert.equal(fx.children[1].textContent, "FX");
  mix.setChoices(["drums"]);
  assert.equal(strip("drums").dataset.through, "true");
  mix.showEffect(false);
  assert.equal(strip("drums").dataset.through, "false", "the lamp goes dark while the effect is Off");
});

test("the track follows the player's tempo: its readout shows it", () => {
  const { mix } = make();
  mix.setChoices(["drums"]);
  mix.setTempo(96);
  assert.equal(mix.el.find("mix-key").textContent, "A minor · 96 BPM");
});
