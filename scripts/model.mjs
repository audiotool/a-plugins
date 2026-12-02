// Every device of the site in one list: the curated ones (data.mjs DEVICES, featured in the menus when they are in
// INSTRUMENTS or EFFECTS) and every other public plugin from the registry snapshot (scripts/catalog.json), whose page
// text comes from its registry description.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AUTO, DAY_ONE, DEVICES, EFFECTS, INSTRUMENTS, MORE_EFFECTS, MORE_INSTRUMENTS, PACKS, PICKS } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "..");
const catalogFile = join(here, "catalog.json");
export const catalog = existsSync(catalogFile) ? JSON.parse(readFileSync(catalogFile, "utf8")).plugins : [];
const fromRegistry = new Map(catalog.map((p) => [p.id, p]));

/** The kind of each registry plugin without curated text, as its page names it. */
const KIND = {
  "ooough": "Saturator", "fearful-gain": "Gain", "duckflock": "Granular effect", "stompinski-pedalboard-fx": "Pedalboard",
  "duckbloom": "Reverb and delay", "ducking": "Sidechain compressor", "ducktame": "Resonance suppressor", "dynamic-eq": "Dynamic EQ",
  "hyla-h900": "Bass guitar", "studio-reverb": "Reverb", "vocal-rider": "Vocal level rider", "fuzzler-bass-guitars": "Bass guitar",
  "kickass-drum-kit": "Drum kit", "program-equalizer": "Tube equalizer", "76-compressor": "FET compressor", "british-lead": "Guitar amp",
  "colossus": "Analog polysynth", "electric-guitar": "Electric guitar", "master-precision": "Mastering chain", "punch": "Transient shaper",
  "rorschach-v0-1-8": "Electric guitar", "speaker-wreck": "Speaker distortion", "spectro-matic": "Spectral generator", "stompinski-ii-v0-2-2": "Pedalboard",
  "taster-piano-device": "Piano", "tonematrix-3000-sine-grid-sequencer": "Tone grid sequencer", "white": "Phase modulation synth", "boots-cats": "Drum machine",
  "brick-wall-limiter": "Limiter", "final-cat-pro": "Mastering chain", "leveling-amplifier": "Optical compressor", "lost-my-marbles": "Marble sequencer",
  "model-ac-1984": "Reverb", "nxs-synth": "Synth", "paintballs": "Toy effect", "schimmer": "Piano synth", "sedere-di-gatto": "Supersaw synth",
  "shitfer": "Pitch shifter", "sinusoidal-waveshaper": "Waveshaper", "snadpad-xy-performance-fx": "XY performance effect", "3d-dimension": "Stereo chorus",
  "acoustic-drum-studio": "Drum kit", "bassmaschine": "Acid bass synth", "de-esser": "De-esser", "demulsion-modular-effect-rack": "Granular rack",
  "g-bus-compressor": "Bus compressor", "graphical-delay": "Multi-tap delay", "horst-formant-filter": "Talking synth", "nxs-dj-rig-v3": "DJ effect",
  "parlour": "Rhythm box", "rec-sample": "Sampler", "rotary-speaker": "Rotary speaker", "screamfist-snamp": "Amp", "sine": "Sine synth", "tempc": "Sampler",
  "vari-mu": "Tube compressor", "al-dente": "Sequencer synth", "drum-gate": "Drum gate", "fk-lead": "Lead synth", "got-the-spins": "Pendulum sequencer",
  "juniz-8": "Synth", "mf-12-phaser": "Phaser", "octaver": "Octaver",
};

/** What kind of device a new registry entry is, from its tags and first sentence; the first match wins. */
const KINDS = [
  ["instrument", /vocoder/, "Vocoder"],
  ["instrument", /talkbox|speaks what you type/, "Talking synth"],
  ["instrument", /sequencer|marble|pendulum|tone grid/, "Sequencer synth"],
  ["instrument", /drum|rhythm box|beatbox|\bmpc\b|kick/, "Drum machine"],
  ["instrument", /sampler|sampling/, "Sampler"],
  ["instrument", /bass guitar|bassguitar/, "Bass guitar"],
  ["instrument", /guitar/, "Guitar"],
  ["instrument", /piano/, "Piano"],
  ["instrument", /organ/, "Organ"],
  ["instrument", /spectrogra/, "Spectral generator"],
  ["instrument", /\bbass\b/, "Bass synth"],
  ["instrument", /synth|oscillator|wave/, "Synth"],
  ["effect", /mastering|master-bus|master bus/, "Mastering chain"],
  ["effect", /pedalboard|stomp box|stompbox/, "Pedalboard"],
  ["effect", /xy ?pad|performance/, "Performance effect"],
  ["effect", /granular|grains/, "Granular effect"],
  ["effect", /vocoder/, "Vocoder"],
  ["effect", /de-?ess/, "De-esser"],
  ["effect", /limiter/, "Limiter"],
  ["effect", /\bgate\b/, "Gate"],
  ["effect", /level rider|rider/, "Level rider"],
  ["effect", /transient/, "Transient shaper"],
  ["effect", /dynamic eq|equalizer where every band/, "Dynamic EQ"],
  ["effect", /reverb/, "Reverb"],
  ["effect", /delay|echo/, "Delay"],
  ["effect", /compressor|leveling|ducking/, "Compressor"],
  ["effect", /\beq\b|equalizer/, "Equalizer"],
  ["effect", /phaser/, "Phaser"],
  ["effect", /rotary|rotating speaker/, "Rotary speaker"],
  ["effect", /chorus|widener|dimension/, "Chorus"],
  ["effect", /octave|pitch|shifter/, "Pitch effect"],
  ["effect", /amp\b|distortion|saturation|waveshaper|fuzz/, "Distortion"],
  ["effect", /dynamics/, "Dynamics"],
];

function kindOf(p) {
  if (KIND[p.id]) return KIND[p.id];
  const text = `${p.tags.join(" ")} ${opening(p.description, 120)}`.toLowerCase();
  for (const [type, re, kind] of KINDS) if (type === p.type && re.test(text)) return kind;
  return p.type === "instrument" ? "Instrument" : "Effect";
}

const clean = (s) => s.replace(/\*\*/g, "").replace(/\r/g, "").trim();
function sentences(text) {
  return clean(text)
    .split(/\n+/)
    .flatMap((line) => line.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}
/** The first sentences up to about `max` characters. */
function opening(text, max) {
  let out = "";
  for (const s of sentences(text)) {
    if (out && out.length + s.length > max) break;
    out = out ? `${out} ${s}` : s;
  }
  return out;
}
function paragraphs(text) {
  const parts = clean(text).split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
  if (parts.length > 1) return parts;
  const all = sentences(text);
  const out = [];
  for (let i = 0; i < all.length; i += 3) out.push(all.slice(i, i + 3).join(" "));
  return out;
}

const LOOPS_FOR = (text) => (/vocal|voice|speech|sibilan|de-?ess/.test(text) ? ["speech", "mix", "drums"] : /guitar|bass|amp\b|fuzz|octave/.test(text) ? ["bass", "pluck", "drums"] : /drum|transient|gate|punch/.test(text) ? ["drums", "mix", "bass"] : /reverb|delay|echo|granular|chorus|phaser|rotary/.test(text) ? ["pluck", "keys", "drums"] : ["mix", "drums", "pad"]);
const prettyDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** A page's data for a registry plugin without curated text. */
function generated(p) {
  const extra = AUTO[p.id] ?? {};
  const kind = extra.kind ?? kindOf(p);
  const desc = p.description || `${p.name} is a free ${p.type} by ${p.author} for Audiotool.`;
  const lede = opening(desc, 220);
  const fx = p.type === "effect";
  const text = `${p.tags.join(" ")} ${desc}`.toLowerCase();
  return {
    plugin: p.plugin,
    asset: p.asset,
    name: p.name,
    navLabel: p.name,
    author: p.author,
    kind,
    keys: fx ? "off" : "on",
    loops: fx ? LOOPS_FOR(text) : undefined,
    lede,
    card: opening(desc, 110),
    about: paragraphs(desc),
    specs: [
      ["Type", fx ? "Effect" : "Instrument"],
      ["Made by", p.author],
      ["Published", prettyDate(p.created)],
      ...(p.tags.length ? [["Tags", p.tags.slice(0, 8).join(", ")]] : []),
    ],
    tour: [{ title: p.name, body: `${esc(opening(desc, 140))}\n${fx ? "Pick a loop below the device and press Play loop." : "Play a few notes."}` }],
    generated: true,
    ...extra,
  };
}
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const featured = [...INSTRUMENTS, ...EFFECTS];
const curatedIds = new Set(Object.keys(DEVICES));

const more = [...MORE_INSTRUMENTS, ...MORE_EFFECTS];

let built = null;
const lastBuild = () => (built ??= (() => {
  const file = join(repoRoot, "site", "play", "build.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).devices ?? {} : {};
})());

/** All devices: featured first in their menu order, then Audiotool's own unfeatured ones, then the rest by likes. */
export const ALL = {};
for (const id of [...featured, ...more]) ALL[id] = DEVICES[id];
const rest = catalog.filter((p) => !featured.includes(p.id) && !more.includes(p.id) && p.asset).sort((a, b) => b.likes - a.likes || a.name.localeCompare(b.name));
for (const p of rest) ALL[p.id] = curatedIds.has(p.id) ? DEVICES[p.id] : generated(p);
for (const [id, d] of Object.entries(ALL)) {
  const r = fromRegistry.get(id);
  d.type ??= INSTRUMENTS.includes(id) || MORE_INSTRUMENTS.includes(id) ? "instrument" : EFFECTS.includes(id) || MORE_EFFECTS.includes(id) ? "effect" : r?.type ?? "instrument";
  d.featured = featured.includes(id);
  d.likes = r?.likes ?? 0;
  d.created = r?.created ?? null;
  d.tags = r?.tags ?? [];
  d.pack = Object.keys(PACKS).find((k) => PACKS[k].ids.includes(id)) ?? null;
  // A local .fmx is versioned by its content and its presets.json beside it, so a new build or new presets count as a
  // new asset. Without native-nxs next to this repo (the Pages workflow), the asset of the last build.
  if (d.local) {
    const file = resolve(repoRoot, d.local);
    if (!existsSync(file)) {
      d.presetsFile = null;
      d.asset = lastBuild()[id]?.asset ?? null;
      continue;
    }
    const hash = createHash("sha1").update(readFileSync(file));
    d.presetsFile = join(dirname(file), "presets.json");
    if (existsSync(d.presetsFile)) hash.update(readFileSync(d.presetsFile));
    else d.presetsFile = null;
    d.asset = `l${hash.digest("hex").slice(0, 7)}`;
  }
}
export const ids = Object.keys(ALL);
export const isEffect = (id) => ALL[id].type === "effect";

/** Coarse categories, as Audiotool's device pages group "More {category}": the plural for "More …" and titles, the
 *  singular for "Next …". Each belongs to one type, so a category never mixes instruments and effects. */
export const CATEGORIES = {
  synth: { type: "instrument", plural: "synths", one: "synth" },
  bass: { type: "instrument", plural: "bass synths", one: "bass synth" },
  keys: { type: "instrument", plural: "pianos and keys", one: "piano or organ" },
  drums: { type: "instrument", plural: "drum machines", one: "drum machine" },
  guitar: { type: "instrument", plural: "guitars", one: "guitar" },
  vocal: { type: "instrument", plural: "voice synths", one: "voice synth" },
  sequencer: { type: "instrument", plural: "samplers and sequencers", one: "sampler or sequencer" },
  space: { type: "effect", plural: "reverbs and delays", one: "reverb or delay" },
  dynamics: { type: "effect", plural: "compressors and dynamics", one: "dynamics effect" },
  eq: { type: "effect", plural: "EQs and filters", one: "EQ or filter" },
  distortion: { type: "effect", plural: "distortion and amps", one: "distortion" },
  modulation: { type: "effect", plural: "modulation effects", one: "modulation effect" },
  pitch: { type: "effect", plural: "pitch and voice effects", one: "pitch or voice effect" },
  creative: { type: "effect", plural: "creative effects", one: "creative effect" },
  utility: { type: "effect", plural: "mixing tools", one: "mixing tool" },
};
/** A device's category from its kind; the first match of its type wins, and `category` in the data overrides it. */
const CATEGORY_OF_KIND = [
  ["instrument", /drum|rhythm box|kick/, "drums"],
  ["instrument", /piano|organ|keys|clav/, "keys"],
  ["instrument", /guitar/, "guitar"],
  ["instrument", /vocal|voice|talking/, "vocal"],
  ["instrument", /bass/, "bass"],
  ["instrument", /sampler|sequencer|tone grid|spectral/, "sequencer"],
  ["effect", /reverb|delay|echo/, "space"],
  ["effect", /chorus|phaser|flanger|rotary|modulation/, "modulation"],
  ["effect", /compressor|limiter|gate|rider|transient|de-?esser|mastering|dynamics/, "dynamics"],
  ["effect", /\beq\b|equalizer|filter|resona|wah/, "eq"],
  ["effect", /distortion|saturat|\bamp\b|waveshaper|exciter|tape machine|vinyl|pedal/, "distortion"],
  ["effect", /pitch|tuner|octave|shifter|vocoder/, "pitch"],
  ["effect", /stereo|mix|noise|gain/, "utility"],
];
for (const d of Object.values(ALL)) {
  const kind = d.kind.toLowerCase();
  d.category ??= CATEGORY_OF_KIND.find(([type, re]) => type === d.type && re.test(kind))?.[2] ?? (d.type === "effect" ? "creative" : "synth");
}

/** Related devices for a page: same category first, then same kind, then same type, the most liked first. */
export function related(id, n = 4) {
  const d = ALL[id];
  const score = (o) => (ALL[o].category === d.category ? 4 : 0) + (ALL[o].kind === d.kind ? 2 : 0) + (ALL[o].type === d.type ? 1 : 0) + (ALL[o].featured ? 0.5 : 0);
  return ids.filter((o) => o !== id).sort((a, b) => score(b) - score(a) || ALL[b].likes - ALL[a].likes).slice(0, n);
}

/** Plugin of the day for a date (YYYY-MM-DD): a hand pick, else the featured plugins (not Audiotool's own devices) in a
 *  fixed shuffled turn. */
const DAY = 86400000;
const turn = (() => {
  let seed = 20261123;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const a = featured.filter((id) => !DEVICES[id].local);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
})();
/** What pickOf needs, for the start page to pick again in the browser when it is older than a day. */
export const pickRule = { dayOne: DAY_ONE, picks: Object.fromEntries(Object.entries(PICKS).filter(([, id]) => ALL[id])), turn };
export function pickOf(date) {
  if (PICKS[date] && ALL[PICKS[date]]) return PICKS[date];
  const n = Math.round((Date.parse(date) - Date.parse(DAY_ONE)) / DAY);
  return turn[((n % turn.length) + turn.length) % turn.length];
}
export function recentPicks(date, n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const day = new Date(Date.parse(date) - i * DAY).toISOString().slice(0, 10);
    out.push({ day, id: pickOf(day) });
  }
  return out;
}
