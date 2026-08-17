/**
 * Piano-Hero arcade — pure types + scoring math for the falling-notes rhythm game (Synthesia / Guitar-Hero
 * style, but the lanes are REAL piano notes the player performs). This module is intentionally pure (no DOM,
 * no audio, no Three.js) so the same judging/grading is unit-tested AND shared between the solo game, the 1v1
 * match, and any future replay/leaderboard. The chart DATA (note lists) lives client-side — the server only
 * ever syncs a song id + score + clock (see `PianoState` in session.ts), never note bytes.
 */

/** Difficulty: NORMAL = one octave (12 semitone lanes, C..B), HARD = two octaves (24 lanes). */
export type PianoMode = "normal" | "hard";

/** One note in a chart. `time` = seconds from the song start, `dur` = hold length (s), `midi` = MIDI note number. */
export interface PianoNote {
  time: number;
  midi: number;
  dur: number;
}

/** A playable song: an id (built-in key, or "" for a local upload), display name, tempo, and time-ordered notes. */
export interface PianoChart {
  id: string;
  name: string;
  bpm: number;
  notes: PianoNote[];
}

/** Lane geometry. NORMAL spans one octave from `PIANO_BASE_MIDI`; HARD spans two. White/black is derived from the
 *  semitone (a chromatic 12-lane keyboard), so charts with sharps render faithfully. Notes outside the window are
 *  octave-folded into it (`foldMidiToRange`) so any song is playable on either difficulty. */
export const PIANO_BASE_MIDI = 60; // C4 = the lowest lane
export const PIANO_LANES: Record<PianoMode, number> = { normal: 12, hard: 24 };

/** Which of the 12 chromatic semitones are black keys (C#, D#, F#, G#, A#). */
const BLACK = new Set([1, 3, 6, 8, 10]);
export function isBlackLane(lane: number): boolean {
  return BLACK.has(((lane % 12) + 12) % 12);
}

/** Fold a MIDI note into the playable window [base, base + lanes) by shifting whole octaves — so a song that
 *  ranges wider than the difficulty's keyboard still maps every note onto a lane (transposed, never dropped). */
export function foldMidiToRange(midi: number, base: number, lanes: number): number {
  let m = midi;
  while (m < base) m += 12;
  while (m >= base + lanes) m -= 12;
  // if the window is < 1 octave this can still overshoot low; clamp as a final guard
  return Math.max(base, Math.min(base + lanes - 1, m));
}

/** Map a MIDI note to a 0-based lane index for a difficulty, or -1 if it can't fit (window < 1 lane). */
export function laneOfMidi(midi: number, mode: PianoMode): number {
  const lanes = PIANO_LANES[mode];
  const folded = foldMidiToRange(midi, PIANO_BASE_MIDI, lanes);
  const lane = folded - PIANO_BASE_MIDI;
  return lane >= 0 && lane < lanes ? lane : -1;
}

/**
 * Pick the octave-aligned window base (a multiple of 12 — a C) of width `lanes` semitones that captures the MOST
 * of `midis`. A multi-octave MIDI (an uploaded song, or a full classical piece) won't fit on the 1- or 2-octave
 * keyboard, so instead of octave-FOLDING everything onto the same lanes (which stacks notes into an unplayable
 * wall), we FOCUS on the busiest octave(s): notes inside the chosen window are playable lanes, notes outside are
 * auto-played for the player and never judged. Returns PIANO_BASE_MIDI for an empty chart. (Aligning to a C keeps
 * the chosen window in phase with the keyboard's C0 lane, so white/black keys land where the layout draws them.) */
export function chooseFocusBase(midis: number[], lanes: number): number {
  if (!midis.length) return PIANO_BASE_MIDI;
  let lo = Infinity, hi = -Infinity;
  for (const m of midis) { if (m < lo) lo = m; if (m > hi) hi = m; }
  const firstK = Math.floor(lo / 12), lastK = Math.floor(hi / 12);
  let bestBase = firstK * 12, bestCount = -1;
  for (let k = firstK; k <= lastK; k++) {
    const base = k * 12;
    let count = 0;
    for (const m of midis) if (m >= base && m < base + lanes) count++;
    if (count > bestCount) { bestCount = count; bestBase = base; } // ties → the lower (first) window
  }
  return bestBase;
}

// ---- Judging -------------------------------------------------------------------------------------------------

export type HitJudgement = "perfect" | "great" | "good" | "miss";

/** Timing windows (ms) for a key press relative to a note's HEAD. Generous on purpose: people read the note then
 *  react, so presses land a bit late — and a note also stays hittable along its whole bar (see PianoGame.press),
 *  so the right key registers even when it isn't dead-on the head. `miss` is just the lower bound of judgeDelta. */
export const PIANO_WINDOW_MS = { perfect: 75, great: 150, good: 250, miss: 250 } as const;

/** Points awarded per judgement (before the combo multiplier). */
export const PIANO_POINTS: Record<HitJudgement, number> = { perfect: 100, great: 70, good: 40, miss: 0 };

/** Accuracy weight per judgement (0..1) — averaged over every note to get the run's accuracy. */
export const PIANO_ACCURACY: Record<HitJudgement, number> = { perfect: 1, great: 0.75, good: 0.4, miss: 0 };

/** Judge a press whose absolute timing error (ms) from the nearest note is `absDeltaMs`. Caller has already
 *  matched the press to the closest in-window note on that lane; a value beyond `miss` should not be passed
 *  (treat as no-match), but we clamp to "miss" defensively. */
export function judgeDelta(absDeltaMs: number): HitJudgement {
  if (absDeltaMs <= PIANO_WINDOW_MS.perfect) return "perfect";
  if (absDeltaMs <= PIANO_WINDOW_MS.great) return "great";
  if (absDeltaMs <= PIANO_WINDOW_MS.good) return "good";
  return "miss";
}

/** Combo multiplier: every 10 unbroken hits steps the multiplier up (×1, ×2, ×3, ×4 cap), like classic rhythm games. */
export function comboMultiplier(combo: number): number {
  return Math.min(4, 1 + Math.floor(Math.max(0, combo) / 10));
}

/** Score delta for a judgement at a given (pre-hit) combo length. A miss scores nothing and breaks the combo. */
export function scoreFor(j: HitJudgement, combo: number): number {
  return PIANO_POINTS[j] * comboMultiplier(combo);
}

/** A run's letter grade from its 0..1 accuracy (S/A/B/C/D/F), Synthesia-ish thresholds. */
export function gradeFor(accuracy01: number): "S" | "A" | "B" | "C" | "D" | "F" {
  const a = accuracy01;
  if (a >= 0.95) return "S";
  if (a >= 0.9) return "A";
  if (a >= 0.8) return "B";
  if (a >= 0.7) return "C";
  if (a >= 0.6) return "D";
  return "F";
}

/** Total play length (ms): the end of the last note, plus a short tail so the final note can resolve. 0 if empty. */
export function chartDurationMs(chart: PianoChart): number {
  let end = 0;
  for (const n of chart.notes) end = Math.max(end, n.time + Math.max(0, n.dur));
  return chart.notes.length ? Math.round((end + 2) * 1000) : 0; // +2s tail
}
