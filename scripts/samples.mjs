// The loops the effect pages play through the effect (data.mjs LOOPS), synthesized here so the site owns them: four
// bars at 120 BPM in A minor (Am7, Fmaj7, Cmaj7, G6), rendered twice and the second pass kept, so reverb and echo tails
// run on across the loop point. Written as 16-bit WAV, then AAC (.m4a) with macOS afconvert into site/media/loops/.
//
//   node scripts/samples.mjs                 every loop
//   node scripts/samples.mjs --only=speech   just these (comma-separated)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOOPS } from "./data.mjs";

const SR = 44100;
const BPM = 120;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
const LOOP = 4 * BAR;
const N = Math.round(LOOP * SR);
const outDir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "site", "media", "loops");

let seed = 12345;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 31 - 1;
};
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

/** Two passes of the loop; the second one is kept. */
const track = () => ({ L: new Float32Array(2 * N + SR * 4), R: new Float32Array(2 * N + SR * 4) });

function add(t, at, mono, gain = 1, pan = 0) {
  const i0 = Math.round(at * SR);
  const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < mono.length && i0 + i < t.L.length; i++) {
    t.L[i0 + i] += mono[i] * gl;
    t.R[i0 + i] += mono[i] * gr;
  }
}

/** RBJ biquad, processed in place. */
function biquad(x, type, f, q = 0.707, gainDb = 0) {
  const w = (2 * Math.PI * f) / SR;
  const a = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const A = 10 ** (gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === "lp") [b0, b1, b2, a0, a1, a2] = [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === "hp") [b0, b1, b2, a0, a1, a2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === "bp") [b0, b1, b2, a0, a1, a2] = [a, 0, -a, 1 + a, -2 * c, 1 - a];
  else [b0, b1, b2, a0, a1, a2] = [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

/** Band-limited saw (polyBLEP) with a per-sample frequency. */
function saw(len, hz) {
  const out = new Float32Array(len);
  let p = rand() * 0.5 + 0.5;
  for (let i = 0; i < len; i++) {
    const dt = (typeof hz === "function" ? hz(i / SR) : hz) / SR;
    p += dt;
    if (p >= 1) p -= 1;
    let v = 2 * p - 1;
    if (p < dt) { const t = p / dt; v -= t + t - t * t - 1; }
    else if (p > 1 - dt) { const t = (p - 1) / dt; v -= t * t + t + t + 1; }
    out[i] = v;
  }
  return out;
}

/** State-variable low-pass with a cutoff curve. */
function svf(x, cutoff, res = 0.2) {
  let lo = 0, band = 0;
  const damp = 2 - 2 * res;
  for (let i = 0; i < x.length; i++) {
    const f = 2 * Math.sin((Math.PI * Math.min(cutoff(i / SR), SR / 6)) / SR);
    const hi = x[i] - lo - damp * band;
    band += f * hi;
    lo += f * band;
    x[i] = lo;
  }
  return x;
}

function env(len, { a = 0.005, d = 0.2, s = 0.6, r = 0.2, hold = len / SR - r }) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let v = t < a ? t / a : s + (1 - s) * Math.exp(-(t - a) / d);
    if (t > hold) v *= Math.exp(-(t - hold) / (r / 4));
    out[i] = v;
  }
  return out;
}

const mul = (x, e) => { for (let i = 0; i < x.length; i++) x[i] *= e[i]; return x; };

/** A small stereo room: four combs and two allpasses per side (Schroeder). */
function reverb(t, wet, size = 1) {
  const combs = [1116, 1188, 1277, 1356].map((n) => Math.round(n * size));
  const passes = [556, 441];
  for (const [ch, spread] of [["L", 0], ["R", 23]]) {
    const x = t[ch];
    const out = new Float32Array(x.length);
    for (const n of combs) {
      const buf = new Float32Array(n + spread);
      let k = 0, lp = 0;
      for (let i = 0; i < x.length; i++) {
        const y = buf[k];
        lp = y * 0.8 + lp * 0.2;
        buf[k] = x[i] * 0.25 + lp * 0.84;
        k = (k + 1) % buf.length;
        out[i] += y;
      }
    }
    for (const n of passes) {
      const buf = new Float32Array(n + spread);
      let k = 0;
      for (let i = 0; i < out.length; i++) {
        const b = buf[k];
        const y = -out[i] + b;
        buf[k] = out[i] + b * 0.5;
        k = (k + 1) % buf.length;
        out[i] = y;
      }
    }
    for (let i = 0; i < x.length; i++) x[i] += out[i] * wet;
  }
}

/** Stereo echo: left and right taps of `time` seconds, crossing over. */
function pingPong(t, time, fb, wet) {
  const n = Math.round(time * SR);
  const bl = new Float32Array(n), br = new Float32Array(n);
  let k = 0;
  for (let i = 0; i < t.L.length; i++) {
    const yl = bl[k], yr = br[k];
    bl[k] = (t.L[i] + t.R[i]) * 0.5 + yr * fb;
    br[k] = yl * fb;
    k = (k + 1) % n;
    t.L[i] += yl * wet;
    t.R[i] += yr * wet;
  }
}

const CHORDS = [
  [57, 60, 64, 67],
  [53, 57, 60, 64],
  [48, 52, 55, 59],
  [55, 59, 62, 64],
];
const ROOTS = [33, 29, 36, 31];

/** Every event at both passes. */
const twice = (fn) => { for (const pass of [0, 1]) fn(pass * LOOP); };

// --- instruments -----------------------------------------------------------------------------------------------

function kick() {
  const len = Math.round(0.5 * SR);
  const out = new Float32Array(len);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (44 + 120 * Math.exp(-t * 28))) / SR;
    out[i] = Math.sin(ph) * Math.exp(-t * 6.5) + (i < 60 ? rand() * 0.4 * (1 - i / 60) : 0);
  }
  return out;
}

function snare() {
  const len = Math.round(0.3 * SR);
  const noise = biquad(Float32Array.from({ length: len }, rand), "bp", 2200, 0.6);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    out[i] = noise[i] * 1.6 * Math.exp(-t * 16) + Math.sin(2 * Math.PI * 186 * t) * 0.6 * Math.exp(-t * 28);
  }
  return out;
}

function hat(open) {
  const len = Math.round((open ? 0.35 : 0.07) * SR);
  const x = biquad(biquad(Float32Array.from({ length: len }, rand), "hp", 7500, 0.8), "hp", 7500, 0.8);
  for (let i = 0; i < len; i++) x[i] *= Math.exp(-(i / SR) * (open ? 9 : 55));
  return x;
}

function drums() {
  const t = track();
  const k = kick(), s = snare(), ch = hat(false), oh = hat(true);
  twice((o) => {
    for (let bar = 0; bar < 4; bar++) {
      const b = o + bar * BAR;
      const kicks = bar % 2 ? [0, 1.5, 2, 2.75] : [0, 1.5, 2.5];
      if (bar === 3) kicks.push(3.5);
      for (const beat of kicks) add(t, b + beat * BEAT, k, 0.95);
      for (const beat of [1, 3]) add(t, b + beat * BEAT, s, 0.55, 0.05);
      for (let e = 0; e < 8; e++) {
        if (e === 7 && bar % 2) add(t, b + e * 0.5 * BEAT, oh, 0.22, 0.25);
        else add(t, b + e * 0.5 * BEAT + (e % 2 ? 0.012 : 0), ch, e % 2 ? 0.16 : 0.24, 0.25);
      }
    }
  });
  reverb(t, 0.12, 0.7);
  return t;
}

function bass() {
  const t = track();
  const pattern = [[0, 0.75, 0], [0.75, 0.25, 12], [1.5, 0.5, 0], [2.5, 0.25, 0], [2.75, 0.5, 7], [3.5, 0.5, 10]];
  twice((o) => {
    for (let bar = 0; bar < 4; bar++) {
      for (const [beat, dur, step] of pattern) {
        const len = Math.round((dur * BEAT + 0.08) * SR);
        const hz = midiHz(ROOTS[bar] + 12 + step);
        const x = saw(len, hz);
        const sub = saw(len, hz / 2);
        for (let i = 0; i < len; i++) x[i] = x[i] * 0.7 + sub[i] * 0.5;
        svf(x, (s) => 140 + 1500 * Math.exp(-s * 9), 0.35);
        mul(x, env(len, { a: 0.003, d: 0.15, s: 0.7, r: 0.06, hold: dur * BEAT }));
        add(t, o + bar * BAR + beat * BEAT, x, 0.75);
      }
    }
  });
  return t;
}

/** Two-operator FM electric piano note. */
function epNote(m, dur, vel) {
  const len = Math.round((dur + 1.2) * SR);
  const f = midiHz(m);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const s = i / SR;
    const index = (1.6 * vel + 0.6) * Math.exp(-s * 3.5);
    const tine = 0.25 * vel * Math.exp(-s * 40) * Math.sin(2 * Math.PI * f * 14 * s);
    out[i] = Math.sin(2 * Math.PI * f * s + index * Math.sin(2 * Math.PI * f * s) + tine) * Math.exp(-s * 1.1);
  }
  return mul(out, env(len, { a: 0.002, d: 10, s: 1, r: 0.25, hold: dur }));
}

function keys() {
  const t = track();
  const comp = [[0, 1.4, 0.8], [1.5, 0.4, 0.55], [2.5, 1.4, 0.7]];
  twice((o) => {
    for (let bar = 0; bar < 4; bar++) {
      for (const [beat, dur, vel] of comp) {
        CHORDS[bar].forEach((m, j) => add(t, o + bar * BAR + beat * BEAT + j * 0.008, epNote(m, dur * BEAT, vel), 0.22, j % 2 ? 0.25 : -0.25));
      }
    }
  });
  // Stereo tremolo.
  for (let i = 0; i < t.L.length; i++) {
    const lfo = Math.sin((2 * Math.PI * 4 * i) / SR) * 0.35;
    t.L[i] *= 1 + lfo;
    t.R[i] *= 1 - lfo;
  }
  reverb(t, 0.18);
  return t;
}

function pad() {
  const t = track();
  twice((o) => {
    for (let bar = 0; bar < 4; bar++) {
      CHORDS[bar].forEach((m, j) => {
        const len = Math.round((BAR + 1.2) * SR);
        for (let v = 0; v < 4; v++) {
          const detune = (v - 1.5) * 0.09;
          const x = saw(len, midiHz(m + detune));
          svf(x, (s) => 900 + 600 * Math.sin(2 * Math.PI * 0.25 * (s + bar * BAR)), 0.1);
          mul(x, env(len, { a: 0.7, d: 1, s: 1, r: 1, hold: BAR }));
          add(t, o + bar * BAR, x, 0.06, ((v + j) % 4) / 1.5 - 1);
        }
      });
    }
  });
  reverb(t, 0.35, 1.3);
  return t;
}

/** Plucked string (Karplus-Strong). */
function pluckNote(m, dur) {
  const len = Math.round((dur + 0.8) * SR);
  const p = Math.round(SR / midiHz(m));
  const buf = Float32Array.from({ length: p }, () => rand());
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const k = i % p;
    const y = buf[k];
    buf[k] = 0.996 * 0.5 * (y + buf[(k + 1) % p]);
    out[i] = y;
  }
  return biquad(out, "lp", 4500, 0.7);
}

function pluck() {
  const t = track();
  const order = [0, 1, 2, 3, 2, 1, 3, 2];
  twice((o) => {
    for (let bar = 0; bar < 4; bar++) {
      order.forEach((j, e) => add(t, o + bar * BAR + e * 0.5 * BEAT, pluckNote(CHORDS[bar][j] + 12, 0.5 * BEAT), 0.32, e % 2 ? 0.7 : -0.7));
    }
  });
  pingPong(t, 0.75 * BEAT, 0.45, 0.4);
  reverb(t, 0.12);
  return t;
}

const VOWELS = { a: [730, 1090, 2440], o: [570, 840, 2410], e: [530, 1840, 2480], u: [300, 870, 2240] };

/** A sung note: a buzzing glottis through three vowel formants, with vibrato. */
function voiceNote(m, dur, vowel) {
  const len = Math.round((dur + 0.3) * SR);
  const f = midiHz(m);
  const src = saw(len, (s) => f * (1 + 0.012 * Math.sin(2 * Math.PI * 5.4 * s) * Math.min(1, s / 0.4)));
  biquad(src, "lp", 3200, 0.5);
  for (let i = 0; i < len; i++) src[i] += rand() * 0.04;
  const out = new Float32Array(len);
  VOWELS[vowel].forEach((fr, k) => {
    const band = biquad(Float32Array.from(src), "bp", fr, 8 + k * 4);
    for (let i = 0; i < len; i++) out[i] += band[i] * [1, 0.6, 0.35][k];
  });
  return mul(out, env(len, { a: 0.08, d: 0.5, s: 0.85, r: 0.25, hold: dur }));
}

function voice() {
  const t = track();
  const melody = [[0, 1.5, 69, "a"], [1.5, 0.5, 72, "o"], [2, 2, 76, "a"], [4, 1, 74, "e"], [5, 1, 72, "o"], [6, 2, 69, "u"], [8, 1.5, 67, "a"], [9.5, 0.5, 69, "e"], [10, 2, 72, "o"], [12, 1, 71, "a"], [13, 1, 74, "e"], [14, 2, 76, "a"]];
  twice((o) => {
    for (const [beat, dur, m, v] of melody) add(t, o + beat * BEAT, voiceNote(m, dur * BEAT, v), 0.5, 0);
  });
  pingPong(t, 0.75 * BEAT, 0.3, 0.2);
  reverb(t, 0.3, 1.2);
  return t;
}

/** A spoken line per bar from macOS speech (say), dry, so a vocoder hears clear words. */
const LINES = ["Make the synth talk", "every word you say", "turns into sound", "try it right here"];
function speech() {
  const t = track();
  const lines = LINES.map((text, i) => {
    const wav = join("/tmp", `a-plugins-speech-${i}.wav`);
    execFileSync("say", ["-v", "Samantha", "-r", "165", "--file-format=WAVE", `--data-format=LEF32@${SR}`, "-o", wav, text]);
    const buf = readFileSync(wav);
    rmSync(wav);
    let at = 12;
    while (buf.toString("ascii", at, at + 4) !== "data") at += 8 + buf.readUInt32LE(at + 4);
    const n = buf.readUInt32LE(at + 4) / 4;
    const x = new Float32Array(n);
    for (let j = 0; j < n; j++) x[j] = buf.readFloatLE(at + 8 + j * 4);
    return x;
  });
  twice((o) => lines.forEach((x, bar) => add(t, o + bar * BAR + 0.05, x, 1, 0)));
  return t;
}

function mix(parts) {
  const t = track();
  for (const [p, g] of parts) for (let i = 0; i < t.L.length; i++) { t.L[i] += p.L[i] * g; t.R[i] += p.R[i] * g; }
  return t;
}

// --- render ----------------------------------------------------------------------------------------------------

function writeWav(file, t) {
  const L = t.L.subarray(N, 2 * N), R = t.R.subarray(N, 2 * N);
  let peak = 1e-9;
  for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.89 / peak;
  const buf = Buffer.alloc(44 + N * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(N * 4, 40);
  for (let i = 0; i < N; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * g)) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * g)) * 32767), 46 + i * 4);
  }
  writeFileSync(file, buf);
}

mkdirSync(outDir, { recursive: true });
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const d = drums(), b = bass(), k = keys();
const rendered = { drums: d, bass: b, keys: k, pad: pad(), pluck: pluck(), voice: voice(), speech: speech(), mix: mix([[d, 0.9], [b, 0.8], [k, 0.75]]) };
for (const id of Object.keys(LOOPS)) {
  if (only && !only.includes(id)) continue;
  const wav = join("/tmp", `a-plugins-loop-${id}.wav`);
  writeWav(wav, rendered[id]);
  const out = join(outDir, `${id}.m4a`);
  execFileSync("afconvert", ["-f", "m4af", "-d", "aac", "-b", "160000", wav, out]);
  rmSync(wav);
  console.log(`${id}: ${out}`);
}
