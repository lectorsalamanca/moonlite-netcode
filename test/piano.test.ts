import { describe, it, expect } from "vitest";
import {
  emptySession,
  applyControl,
  judgeDelta,
  comboMultiplier,
  scoreFor,
  gradeFor,
  laneOfMidi,
  foldMidiToRange,
  chooseFocusBase,
  isBlackLane,
  chartDurationMs,
  PIANO_WINDOW_MS,
  PIANO_BASE_MIDI,
  type PianoChart,
} from "../src/index.js";

describe("piano judging", () => {
  it("buckets timing error into windows", () => {
    expect(judgeDelta(0)).toBe("perfect");
    expect(judgeDelta(PIANO_WINDOW_MS.perfect)).toBe("perfect");
    expect(judgeDelta(PIANO_WINDOW_MS.perfect + 1)).toBe("great");
    expect(judgeDelta(PIANO_WINDOW_MS.great + 1)).toBe("good");
    expect(judgeDelta(PIANO_WINDOW_MS.good + 1)).toBe("miss");
  });
  it("combo multiplier steps every 10 hits, capped at 4", () => {
    expect(comboMultiplier(0)).toBe(1);
    expect(comboMultiplier(9)).toBe(1);
    expect(comboMultiplier(10)).toBe(2);
    expect(comboMultiplier(30)).toBe(4);
    expect(comboMultiplier(1000)).toBe(4);
  });
  it("scoreFor scales points by the combo multiplier; misses score 0", () => {
    expect(scoreFor("perfect", 0)).toBe(100);
    expect(scoreFor("perfect", 20)).toBe(300);
    expect(scoreFor("miss", 50)).toBe(0);
  });
  it("grades by accuracy", () => {
    expect(gradeFor(1)).toBe("S");
    expect(gradeFor(0.9)).toBe("A");
    expect(gradeFor(0.61)).toBe("D");
    expect(gradeFor(0.2)).toBe("F");
  });
});

describe("piano lanes", () => {
  it("maps middle C to lane 0 and folds out-of-range notes by octaves", () => {
    expect(laneOfMidi(PIANO_BASE_MIDI, "normal")).toBe(0); // C4
    expect(laneOfMidi(PIANO_BASE_MIDI + 12, "normal")).toBe(0); // C5 folds down into the 1-octave window
    expect(laneOfMidi(PIANO_BASE_MIDI + 12, "hard")).toBe(12); // C5 has its own lane in 2 octaves
    expect(foldMidiToRange(36, PIANO_BASE_MIDI, 12)).toBe(PIANO_BASE_MIDI); // C2 -> C4
  });
  it("knows the black keys", () => {
    expect(isBlackLane(0)).toBe(false); // C
    expect(isBlackLane(1)).toBe(true);  // C#
    expect(isBlackLane(13)).toBe(true); // C# an octave up
  });
  it("chooseFocusBase picks the octave-aligned window holding the most notes", () => {
    expect(chooseFocusBase([], 12)).toBe(PIANO_BASE_MIDI);                       // empty → keyboard default
    // most notes in C5..B5 (72..83): a 1-octave window snaps to base 72
    expect(chooseFocusBase([60, 72, 73, 74, 75], 12)).toBe(72);
    // a 2-octave window prefers the C that captures the busier pair of octaves (48..71 here, not 60..83)
    expect(chooseFocusBase([48, 49, 50, 60, 72], 24)).toBe(48);
    // bases are octave-aligned (multiples of 12)
    expect(chooseFocusBase([65, 66, 67], 12) % 12).toBe(0);
  });
});

describe("chart duration", () => {
  it("is last note end + tail, 0 for empty", () => {
    const c: PianoChart = { id: "x", name: "x", bpm: 120, notes: [{ time: 1, midi: 60, dur: 0.5 }] };
    expect(chartDurationMs(c)).toBe(3500); // (1 + 0.5 + 2) * 1000
    expect(chartDurationMs({ id: "e", name: "e", bpm: 120, notes: [] })).toBe(0);
  });
});

describe("piano 1v1 control plane", () => {
  it("claims/leaves a versus box and only the owner can leave", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "piano.box", machine: 0, take: true, playerId: 7 })).toBe(true);
    expect(s.pianos!.players[0]).toBe(7);
    // someone else can't take it or release it
    expect(applyControl(s, { t: "piano.box", machine: 0, take: true, playerId: 8 })).toBe(false);
    expect(applyControl(s, { t: "piano.box", machine: 0, take: false, playerId: 8 })).toBe(false);
    // owner leaves -> box freed + match cancelled
    expect(applyControl(s, { t: "piano.box", machine: 0, take: false, playerId: 7 })).toBe(true);
    expect(s.pianos!.players[0]).toBeUndefined();
  });

  it("a box holder picks the song only while idle, server-clamps durMs", () => {
    const s = emptySession();
    applyControl(s, { t: "piano.box", machine: 0, take: true, playerId: 7 });
    expect(applyControl(s, { t: "piano.song", song: "odeToJoy", mode: "hard", durMs: 9e9, playerId: 7 })).toBe(true);
    expect(s.pianos!.song).toBe("odeToJoy");
    expect(s.pianos!.mode).toBe("hard");
    expect(s.pianos!.durMs).toBe(600_000); // clamped to PIANO_MAX_GAME_MS
    // a non-holder can't pick
    expect(applyControl(s, { t: "piano.song", song: "x", mode: "normal", durMs: 1000, playerId: 9 })).toBe(false);
    // once a match is armed, the song is locked
    s.pianos!.startAt = 1; s.pianos!.endAt = 2;
    expect(applyControl(s, { t: "piano.song", song: "y", mode: "normal", durMs: 1000, playerId: 7 })).toBe(false);
  });

  it("scores are monotonic + owner-only + match-gated", () => {
    const s = emptySession();
    applyControl(s, { t: "piano.box", machine: 0, take: true, playerId: 7 });
    // no live match yet -> rejected
    expect(applyControl(s, { t: "piano.score", machine: 0, score: 100, playerId: 7 })).toBe(false);
    s.pianos!.startAt = 1; s.pianos!.endAt = 999;
    expect(applyControl(s, { t: "piano.score", machine: 0, score: 100, playerId: 7 })).toBe(true);
    expect(applyControl(s, { t: "piano.score", machine: 0, score: 50, playerId: 7 })).toBe(false); // not monotonic
    expect(applyControl(s, { t: "piano.score", machine: 0, score: 1e9, playerId: 7 })).toBe(false); // anti-spike
  });
});
