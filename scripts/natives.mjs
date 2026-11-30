// Writes player/natives.json: for each of Audiotool's own devices on the site (data.mjs, `local`), the nexus entity
// behind its .fmx and which entity field each param sets, so "Open in Audiotool" and "Add to project" put the native
// device into the project, not the .fmx (player/native-device.js).
//
//   node scripts/natives.mjs
//
// The .fmx params follow the nexus schema (native-nxs/*/scripts/pack.mjs): same ranges and defaults, named after
// Studio's controllers. A param goes to the field with its range and default whose path its name matches best; a
// number in the name picks the array element (Filter 1 → filters[0]). Run it again when a native .fmx changes.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getSchemaLocationDetails } from "@audiotool/nexus/document";
import { createOfflineDocument } from "@audiotool/nexus/node";
import { ALL } from "./model.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const TYPES = {
  tonematrix: "tonematrix", quasar: "quasar", pulsar: "pulsar", waveshaper: "waveshaper", helmholtz: "helmholtz", exciter: "exciter",
  gravity: "gravity", quantum: "quantum", curve: "curve", "graphical-eq": "graphicalEQ", "auto-filter": "autoFilter", beatbox8: "beatbox8",
  beatbox9: "beatbox9", bassline: "bassline", heisenberg: "heisenberg", pulverisateur: "pulverisateur", space: "space",
};
/** The Stompbox's Pedal param (0) in its order, each pedal's params named "<Pedal> …". */
const PEDALS = [
  ["Chorus", "stompboxChorus"], ["Compressor", "stompboxCompressor"], ["Crusher", "stompboxCrusher"], ["Delay", "stompboxDelay"],
  ["Flanger", "stompboxFlanger"], ["Parametric EQ", "stompboxParametricEqualizer"], ["Phaser", "stompboxPhaser"], ["Pitch Delay", "stompboxPitchDelay"],
  ["Reverb", "stompboxReverb"], ["Slope", "stompboxSlope"], ["Stereo Detune", "stompboxStereoDetune"], ["Tube", "stompboxTube"],
];
const PATTERN_DEVICES = new Set(["tonematrix", "beatbox8", "beatbox9", "bassline"]);
/** Params whose field the matching can't find (a different range): param id → field path. */
const FIXED = { "auto-filter": { 4: "filterModeIndex" } };
/** Params with no field on the device: the groove's swing lives in the project's groove. */
const NO_FIELD = new Set(["Swing"]);
const SKIP = new Set(["displayName", "positionX", "positionY", "presetName"]);

const SYN = { level: "gain", volume: "gain", dry: "mix", wet: "mix", bypass: "active", hold: "sustain", tune: "tuning" };
const words = (s) => s.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** How well a param name fits a field path; -1 when its number names another array element. */
function fit(path, name) {
  const idx = [...path.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]) + 1);
  const nums = (name.match(/\d+/g) ?? []).map(Number);
  if (idx.length && !idx.every((i) => nums.includes(i))) return -1;
  const have = new Set(words(path.replace(/\[\d+\]/g, "")));
  const ws = words(name).filter((w) => !/^\d+$/.test(w) || !idx.length);
  let s = 0;
  ws.forEach((w0, k) => {
    const w = SYN[w0] ?? w0;
    if (have.has(w) || have.has(w0) || [...have].some((x) => x.length > 3 && (x.startsWith(w) || w.startsWith(x)))) s += k === ws.length - 1 ? 2 : 1;
  });
  return s;
}

/** The entity's settable primitive fields: path, kind (b boolean, i integer, f float), range and default. */
function fieldsOf(entity) {
  const out = [];
  const walk = (f, path) => {
    if (f?.fields && typeof f.fields === "object") return Object.entries(f.fields).forEach(([k, v]) => walk(v, path ? `${path}.${k}` : k));
    if (Array.isArray(f?.array)) return f.array.forEach((v, i) => walk(v, `${path}[${i}]`));
    const v = f?.value;
    if ((typeof v !== "number" && typeof v !== "boolean") || SKIP.has(path)) return;
    const d = getSchemaLocationDetails(f.location);
    if (d.immutable) return;
    if (typeof v === "boolean") return out.push({ path, kind: "b", min: 0, max: 1, def: Number(v) });
    const { range, scalarType } = d.primitive;
    out.push({ path, kind: scalarType === 1 || scalarType === 2 ? "f" : "i", min: range.min, max: range.max, def: v });
  };
  walk(entity, "");
  return out;
}

const close = (a, b) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a), Math.abs(b));

/** param id → [path, kind, min, max] for `params` (names without the pedal prefix) on `fields`. */
function match(id, params, fields, fixed = {}) {
  const used = new Set();
  const map = {};
  let last = -1;
  for (const p of params) {
    if (fixed[p.id]) {
      const i = fields.findIndex((f) => f.path === fixed[p.id]);
      if (i < 0) throw new Error(`${id}: no field ${fixed[p.id]}`);
      used.add(i);
      map[p.id] = [fields[i].path, fields[i].kind, fields[i].min, fields[i].max];
      continue;
    }
    if (NO_FIELD.has(p.name)) continue;
    const cands = fields
      .map((f, i) => ({ f, i, s: fit(f.path, p.name) }))
      .filter(({ f, i, s }) => !used.has(i) && s >= 0 && close(f.def, p.default) && close(f.min, p.min) && close(f.max, p.max))
      .sort((a, b) => b.s - a.s || (a.i > last ? 0 : 1) - (b.i > last ? 0 : 1) || a.i - b.i);
    if (!cands.length) throw new Error(`${id}: no field for param ${p.id} ${p.name} [${p.min}..${p.max}] = ${p.default}`);
    const { f, i } = cands[0];
    used.add(i);
    last = i;
    map[p.id] = [f.path, f.kind, f.min, f.max];
  }
  return map;
}

const paramsOf = (fmx) => JSON.parse(JSON.parse(readFileSync(fmx, "utf8")).metadata).params;

const doc = await createOfflineDocument();
const out = {};
for (const [id, d] of Object.entries(ALL)) {
  if (!d.local) continue;
  const params = paramsOf(resolve(root, d.local));
  if (id === "stompbox") {
    const pedals = [];
    for (const [name, type] of PEDALS) {
      const own = params.filter((p) => p.name.startsWith(`${name} `)).map((p) => ({ ...p, name: p.name.slice(name.length + 1) }));
      const entity = await doc.modify((t) => t.create(type, {}));
      pedals.push({ type, fields: match(`${id} ${name}`, own, fieldsOf(entity)) });
    }
    out[id] = { track: null, pedals };
    continue;
  }
  const type = TYPES[id];
  if (!type) throw new Error(`${id}: no nexus entity type known; add it to TYPES`);
  const entity = await doc.modify((t) => t.create(type, {}));
  const fields = match(id, params, fieldsOf(entity), FIXED[id]);
  out[id] = { type, track: PATTERN_DEVICES.has(id) ? "patterns" : d.type === "effect" ? null : "notes", fields };
}
// A Bassline the visitor hasn't edited plays the pattern its DSP starts with (a new Studio device's random draw).
const basslineRs = readFileSync(resolve(root, dirname(ALL.bassline.local), "src", "lib.rs"), "utf8");
out.bassline.defaultPattern = basslineRs.match(/const DEFAULT_PATTERN: &\[u8\] = b"([0-9a-f]+)"/)[1];
writeFileSync(join(root, "player", "natives.json"), JSON.stringify(out) + "\n");
console.log(`player/natives.json: ${Object.keys(out).length} devices`);
process.exit(0);
