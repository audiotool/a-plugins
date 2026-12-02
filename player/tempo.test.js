import assert from "node:assert/strict";
import { test } from "node:test";
import { clampTempo, dragTempo, parseTempo, TEMPO_MAX, TEMPO_MIN } from "./tempo.js";

test("dragging the tempo: one BPM a pixel, up is faster, held to 40–240", () => {
  assert.equal(dragTempo(120, -10), 130);
  assert.equal(dragTempo(120, 25), 95);
  assert.equal(dragTempo(120, -500), TEMPO_MAX);
  assert.equal(dragTempo(120, 500), TEMPO_MIN);
});

test("typing a tempo: numbers (a comma too) are rounded and held to range; anything else keeps the tempo", () => {
  assert.equal(parseTempo("128"), 128);
  assert.equal(parseTempo(" 99,6 "), 100);
  assert.equal(parseTempo("1000"), TEMPO_MAX);
  assert.equal(parseTempo("12"), TEMPO_MIN);
  assert.equal(parseTempo(""), null);
  assert.equal(parseTempo("fast"), null);
  assert.equal(clampTempo(120.4), 120);
});
