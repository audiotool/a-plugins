// Multi-layer tracks for the mini mix (player/layered-track.js): one piece of music split into layers that start
// together and loop together, so the visitor can choose which of them run through the effect.
//
// PLACEHOLDER: "Groove in A minor" is made of the loops scripts/samples.mjs synthesizes (site/media/loops/<id>.m4a).
// They were written as parts of one four-bar, 120 BPM piece (same chords, same length), so they line up as layers.
// Real tracks (an Audiotool community track rendered per mixer channel, with its creator's consent) replace it; see
// docs/loop-options.md in the project store.
//
// A layer: `id` (also its file, <id>.m4a under the page's loop base), `name`, `short` (on its strip in the control bar,
// where `name` doesn't fit; `name` is its tooltip), `level` (0…1, its gain in the mix),
// `core` (heard by default even where the effect doesn't ask for it).
//
// On an instrument the track plays dry and the instrument on top; the layer the instrument stands in for
// (data-play-along, pages.mjs) is muted, and the player holds the device's tempo at the track's while it plays.
export const TRACKS = {
  groove: {
    name: "Groove in A minor",
    /** What the visitor plays along in: A minor is the white keys. */
    key: "A minor",
    credit: "Placeholder layers synthesized by a-plugins",
    placeholder: true,
    bpm: 120,
    bars: 4,
    /** The effect's loop list (data.mjs `loops`) may say "mix": these layers. */
    mix: ["drums", "bass", "keys"],
    /** Every layer is mastered to −1 dBFS on its own; this keeps all of them together below clipping. */
    gain: 0.42,
    layers: [
      { id: "drums", name: "Drums", level: 0.85, core: true },
      { id: "bass", name: "Bass", level: 0.75, core: true },
      { id: "keys", name: "Keys", level: 0.55, core: true },
      { id: "pad", name: "Pad", level: 0.4 },
      { id: "pluck", name: "Pluck", level: 0.45 },
      { id: "voice", name: "Lead voice", short: "Voice", level: 0.5 },
      { id: "speech", name: "Spoken vocal", short: "Speech", level: 0.7 },
    ],
  },
};

/** The track's length in seconds. */
export const loopSeconds = (track) => (track.bars * 4 * 60) / track.bpm;
