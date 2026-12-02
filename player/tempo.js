// The tempo readout in the control bar, as Studio's BPM (studio: ui/top-bar/top-bar-transport.svelte): drag it up or
// down to change the tempo, click or double-click it to type one.

export const TEMPO_MIN = 40;
export const TEMPO_MAX = 240;
/** Pixels a press may move and still count as a click (which opens the field to type in). */
export const DRAG_SLOP = 3;

export const clampTempo = (bpm) => Math.min(TEMPO_MAX, Math.max(TEMPO_MIN, Math.round(bpm)));

/** The tempo after dragging `dy` pixels down from where the drag began at `start` BPM: one BPM a pixel, up is faster. */
export const dragTempo = (start, dy) => clampTempo(start - dy);

/** A typed tempo, or null when it isn't a number (the field then keeps the tempo it had). */
export function parseTempo(text) {
  const n = Number(String(text).trim().replace(",", "."));
  return String(text).trim() !== "" && Number.isFinite(n) ? clampTempo(n) : null;
}
