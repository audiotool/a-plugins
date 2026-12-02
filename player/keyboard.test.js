import assert from "node:assert/strict";
import { test } from "node:test";
import { keysRow } from "./keyboard.js";

const S = { notes_na: "No notes", keys_off: "Keys off" };

test("the keys row is drawn on every device; off only dims it, with the reason", () => {
  assert.deepEqual(keysRow({ notes: true, on: true }, S), { off: false, title: "" });
  // Vocoder: plays notes, its on-screen keys off by default (it has its own); the row used to be an empty band.
  assert.deepEqual(keysRow({ notes: true, on: false }, S), { off: true, title: "Keys off" });
  assert.deepEqual(keysRow({ notes: false, on: true }, S), { off: true, title: "No notes" });
  assert.deepEqual(keysRow({ notes: false, on: false }, S), { off: true, title: "No notes" });
});
