import assert from "node:assert/strict";
import { test } from "node:test";
import { spacePlays } from "./space.js";

/** An element as far as spacePlays looks: its tag, and which of its ancestors (itself included) match a selector. */
const node = (tagName, { inside = [], role = null, editable = false } = {}) => ({
  tagName,
  isContentEditable: editable,
  closest(selector) {
    const names = selector.split(",").map((s) => s.trim());
    const own = [tagName.toLowerCase(), ...(role ? [`[role=${role}]`] : []), ...(tagName === "A" ? ["a[href]"] : [])];
    return [...own, ...inside].some((n) => names.includes(n)) ? this : null;
  },
});

test("Space plays from the page, the device's surroundings and the BPM readout", () => {
  assert.equal(spacePlays(node("BODY")), true);
  assert.equal(spacePlays(node("DIV", { role: "spinbutton" })), true);
  assert.equal(spacePlays(null), true);
});

test("Space types in search, text and number fields, BPM typing, selects and contenteditable", () => {
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(spacePlays(node(tag)), false, tag);
  assert.equal(spacePlays(node("DIV", { editable: true })), false);
});

test("Space stays with an open dialog or menu", () => {
  assert.equal(spacePlays(node("BODY"), { open: true }), false);
  assert.equal(spacePlays(node("BUTTON", { inside: ["dialog"] })), false);
  assert.equal(spacePlays(node("A", { inside: ["[role=listbox]"] })), false);
  assert.equal(spacePlays(node("BUTTON", { inside: ["details.nav-menu[open]"] })), false);
  assert.equal(spacePlays(node("BODY", { inside: ["details[open]"] })), true, "an open FAQ entry is not a menu");
});

test("a control reached with the keyboard keeps Space (no double press); one focused by a click gives it to the track", () => {
  for (const t of [node("BUTTON"), node("SUMMARY"), node("A"), node("DIV", { role: "switch" })]) {
    assert.equal(spacePlays(t, { keyboardFocus: true }), false, t.tagName);
    assert.equal(spacePlays(t, { keyboardFocus: false }), true, t.tagName);
  }
});
