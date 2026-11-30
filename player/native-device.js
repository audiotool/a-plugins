// Audiotool's own devices into a project as themselves, not as their .fmx: the nexus entity, its fields set from the
// page's param values (natives.json, written by scripts/natives.mjs, says which param sets which field) and what the
// .fmx keeps in custom state, decoded into fields and entities: patterns, Waveshaper anchors, modes. The formats are
// the ones the .fmx interfaces write (native-nxs/*/src/lib.rs documents each).
import NATIVES from "./natives.json" with { type: "json" };

export const isNative = (id) => Object.hasOwn(NATIVES, id);

/** Bars a pattern device's first region covers, so Play in Studio plays the pattern set on the page. */
const PATTERN_BARS = 16;
const BAR_TICKS = 15360;

/** The field at `path` ("operatorA.gain", "filters[0].isActive") of `entity`. */
function fieldAt(entity, path) {
  let f = entity;
  for (const part of path.split(".")) {
    const m = part.match(/^(\w+)(?:\[(\d+)\])?$/);
    f = f.fields[m[1]];
    if (m[2] !== undefined) f = f.array[Number(m[2])];
  }
  return f;
}

function setField(t, field, kind, min, max, v) {
  if (!Number.isFinite(v)) return;
  const next = kind === "b" ? v >= 0.5 : Math.min(max, Math.max(min, kind === "i" ? Math.round(v) : v));
  if (field.value !== next) t.update(field, next);
}

function setFields(t, entity, fields, values) {
  for (const [id, [path, kind, min, max]] of Object.entries(fields)) setField(t, fieldAt(entity, path), kind, min, max, Number(values[id]));
}

const parseState = (state) => {
  if (state && typeof state === "object") return state;
  try {
    return JSON.parse(state ?? "null") ?? {};
  } catch {
    return {};
  }
};
const hex = (s) => parseInt(s, 16) || 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// --- patterns: each decoder gives the pattern entities' constructor fields, by slot ---------------------------------

const BEATBOX8_STEP = ["isAccented", "bassdrumIsActive", "snaredrumIsActive", "tomCongaLowIsActive", "tomCongaMidIsActive", "tomCongaHighIsActive", "rimClavesIsActive", "clapMaracasIsActive", "cowbellIsActive", "cymbalIsActive", "openHihatIsActive", "closedHihatIsActive"];
const BEATBOX9_STEP = ["bassdrum", "snaredrum", "tomLow", "tomMid", "tomHigh", "rim", "clap", "closedHihat", "openHihat", "crash", "ride"].map((k) => `${k}StepIndex`);

/** `p`: 8 × 16 steps of a 16-bit row mask (row 0 the top, as nexus' notes); `s`: a bitmask of the patterns with shuffle. */
function tonematrixPatterns(s) {
  const p = typeof s.p === "string" ? s.p : "";
  return Array.from({ length: 8 }, (_, i) => ({
    steps: Array.from({ length: 16 }, (_, c) => {
      const mask = hex(p.substr((i * 16 + c) * 4, 4));
      return { notes: Array.from({ length: 16 }, (_, r) => ((mask >> r) & 1) === 1) };
    }),
    groove: ((Number(s.s) >> i) & 1) === 1,
    used: true,
  }));
}

/** `p`: per pattern 64 steps of a 12-bit mask (BEATBOX8_STEP's bits); `l` lengths (2 hex), `s` scales, `g` grooves. */
function beatbox8Patterns(s) {
  const str = (k) => (typeof s[k] === "string" ? s[k] : "");
  const [p, l, sc, g] = ["p", "l", "s", "g"].map(str);
  return Array.from({ length: 28 }, (_, i) => {
    const masks = Array.from({ length: 64 }, (_, k) => hex(p.substr((i * 64 + k) * 3, 3)));
    return {
      steps: masks.map((m) => Object.fromEntries(BEATBOX8_STEP.map((name, bit) => [name, ((m >> bit) & 1) === 1]))),
      length: clamp(hex(l.substr(i * 2, 2)) || 16, 1, 64),
      stepScaleIndex: clamp(Number(sc[i]) || 3, 1, 4),
      groove: g[i] === "1",
      used: masks.some(Boolean),
    };
  });
}

/** `p`: the patterns separated by ",": length (2 hex), scale, groove, then 64 steps of 2 bits per instrument (6 hex). */
function beatbox9Patterns(s) {
  const texts = (typeof s.p === "string" ? s.p : "").split(",");
  return Array.from({ length: 28 }, (_, i) => {
    const text = texts[i] ?? "";
    const packed = Array.from({ length: 64 }, (_, k) => (text.length >= 4 ? hex(text.substr(4 + k * 6, 6)) : 0));
    return {
      steps: packed.map((v) => Object.fromEntries(BEATBOX9_STEP.map((name, k) => [name, Math.min(2, (v >> (2 * k)) & 3)]))),
      length: text.length >= 4 ? clamp(hex(text.substr(0, 2)), 1, 64) : 16,
      stepScaleIndex: text.length >= 4 ? clamp(Number(text[2]) || 3, 1, 4) : 3,
      groove: text.length >= 4 ? text[3] !== "0" : true,
      used: packed.some(Boolean),
    };
  });
}

/** `p0` … `p27`, one per pattern that exists: length (2 hex), groove, then 99 steps of key, octave + 1 and flags. */
function basslinePatterns(s, defaultPattern) {
  const texts = s.v === undefined ? { p0: defaultPattern } : s;
  return Array.from({ length: 28 }, (_, i) => {
    const text = typeof texts[`p${i}`] === "string" ? texts[`p${i}`] : "";
    if (text.length < 3) return { used: false };
    return {
      length: clamp(hex(text.substr(0, 2)), 1, 99),
      groove: text[2] === "1",
      steps: Array.from({ length: 99 }, (_, k) => {
        const at = 3 + k * 3;
        if (at + 3 > text.length) return { key: 36, transposeOctaves: 0, isActive: true, doesSlide: false, isAccented: false };
        const flags = hex(text[at + 2]);
        return { key: 36 + Math.min(12, hex(text[at])), transposeOctaves: Math.min(2, hex(text[at + 1])) - 1, isActive: (flags & 1) !== 0, isAccented: (flags & 2) !== 0, doesSlide: (flags & 4) !== 0 };
      }),
      used: true,
    };
  });
}

const PATTERNS = { tonematrix: tonematrixPatterns, beatbox8: beatbox8Patterns, beatbox9: beatbox9Patterns, bassline: basslinePatterns };

function createPatterns(t, id, device, s, groove) {
  const selected = device.fields.patternIndex.value;
  const list = PATTERNS[id](s, NATIVES[id].defaultPattern);
  list.forEach(({ used, groove: grooved, ...fields }, i) => {
    if (!used && i !== selected) return;
    if (!used) fields = {};
    t.create(`${NATIVES[id].type}Pattern`, { ...fields, slot: device.fields.patternSlots.array[i].location, ...(grooved && groove ? { groove: groove.location } : {}) });
  });
}

/** What the rest of the custom state sets: fields the .fmx couldn't make params, and the Waveshaper's anchors. */
function applyState(t, id, device, s) {
  switch (id) {
    case "heisenberg":
      if (s.detuneMode !== undefined) setField(t, device.fields.operatorDetuneModeIndex, "i", 1, 2, Number(s.detuneMode));
      break;
    case "curve":
    case "quantum":
      if (s.spectrumMode !== undefined) setField(t, device.fields.spectrumModeIndex, "i", 1, 3, Number(s.spectrumMode));
      break;
    case "waveshaper":
      if (s.finalY !== undefined) setField(t, device.fields.finalY, "f", 0, 1, Number(s.finalY));
      if (s.finalSlope !== undefined) setField(t, device.fields.finalSlope, "f", -1, 1, Number(s.finalSlope));
      if (s.disableOversampling !== undefined) setField(t, device.fields.disableOversampling, "b", 0, 1, Number(s.disableOversampling));
      for (const a of Array.isArray(s.anchors) ? s.anchors : []) {
        const [x, y, slope] = a.map(Number);
        if ([x, y, slope].every(Number.isFinite)) t.create("waveshaperAnchor", { x: clamp(x, 0, 1), y: clamp(y, 0, 1), slope: clamp(slope, -1, 1), waveshaper: device.location });
      }
      break;
    default:
      break;
  }
}

/**
 * The native device behind page device `id` in transaction `t`, set as on the page: `values` are the .fmx's plain param
 * values by id, `state` its custom state. Returns the device and the track it wants: "notes", "patterns" or null.
 */
export function createNative(t, id, { name, positionX, positionY, values = {}, state }) {
  const native = NATIVES[id];
  const s = parseState(state);
  const at = { displayName: name, positionX, positionY };
  if (native.pedals) {
    const pedal = native.pedals[clamp(Math.round(Number(values[0] ?? 3)), 0, native.pedals.length - 1)];
    const device = t.create(pedal.type, at);
    setFields(t, device, pedal.fields, values);
    return { device, track: null };
  }
  const device = t.create(native.type, at);
  setFields(t, device, native.fields, values);
  applyState(t, id, device, s);
  if (PATTERNS[id]) createPatterns(t, id, device, s, t.entities.ofTypes("groove").get()[0]);
  return { device, track: native.track };
}

/** The pattern track for a pattern device, with a region playing its selected pattern from the start. */
export function createPatternTrack(t, device, orderAmongTracks) {
  const track = t.create("patternTrack", { player: device.location, orderAmongTracks });
  const ticks = PATTERN_BARS * BAR_TICKS;
  t.create("patternRegion", { track: track.location, patternIndex: device.fields.patternIndex.value, region: { positionTicks: 0, durationTicks: ticks, loopDurationTicks: ticks } });
  return track;
}
