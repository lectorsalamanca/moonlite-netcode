import { describe, it, expect } from "vitest";
import {
  emptySession,
  applyControl,
  positionOf,
  rateOf,
  bpmOf,
  encodeControl,
  decodeControl,
  msgType,
  MsgType,
  BPM_MIN,
  BPM_MAX,
  MAX_CUES,
  watchPositionOf,
  WATCH_RATE_MAX,
  WORLD_HALF,
  SPRAY_MAX_PER_OWNER,
  type SprayItem,
  type MediaItem,
  type WatchRef,
} from "../src/index.js";

const item = (over: Partial<MediaItem> = {}): MediaItem => ({
  id: "a", kind: "audio", name: "Stem", ownerId: 1, ownerKey: "k", ref: "", gain: 0.8, playing: true,
  startedAt: 0, offset: 0, duration: 10, loop: true, bpm: null, warp: false, preservePitch: true, color: "#3399ff", cues: [], ...over,
});

const wref = (over: Partial<WatchRef> = {}): WatchRef => ({
  theaterId: "main", hostKey: "h", hostId: 1, videoId: "abcdefghijk", playing: false,
  startedAt: null, positionSec: 0, rate: 1, frozen: false, allowJam: false, ...over,
});

describe("emptySession", () => {
  it("starts at 120 bpm with no items", () => {
    const s = emptySession();
    expect(s.bpm).toBe(120);
    expect(s.items).toEqual([]);
  });
});

describe("applyControl", () => {
  it("clamps a per-owner bpm to range (lives on the owner's master entry, not the room default)", () => {
    const s = emptySession();
    applyControl(s, { t: "bpm", bpm: 9999, ownerKey: "k", ownerId: 1 });
    expect(bpmOf(s, "k")).toBe(BPM_MAX);
    applyControl(s, { t: "bpm", bpm: 1, ownerKey: "k", ownerId: 1 });
    expect(bpmOf(s, "k")).toBe(BPM_MIN);
    expect(s.bpm).toBe(120); // the room default is untouched by one owner's tempo
  });

  it("adds an item and dedupes by id", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "item.add", item: item() })).toBe(true);
    expect(applyControl(s, { t: "item.add", item: item({ name: "dup" }) })).toBe(false);
    expect(s.items).toHaveLength(1);
  });

  it("removes an item and reports change", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    expect(applyControl(s, { t: "item.remove", id: "a" })).toBe(true);
    expect(applyControl(s, { t: "item.remove", id: "a" })).toBe(false);
    expect(s.items).toHaveLength(0);
  });

  it("clamps item gain", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.gain", id: "a", gain: 5 });
    expect(s.items[0]!.gain).toBe(1);
    applyControl(s, { t: "item.gain", id: "a", gain: -1 });
    expect(s.items[0]!.gain).toBe(0);
  });

  it("sets + clamps item pan (networked Mixer pan)", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.pan", id: "a", pan: -0.5 });
    expect(s.items[0]!.pan).toBe(-0.5);
    applyControl(s, { t: "item.pan", id: "a", pan: 9 });
    expect(s.items[0]!.pan).toBe(1);
    applyControl(s, { t: "item.pan", id: "a", pan: -9 });
    expect(s.items[0]!.pan).toBe(-1);
  });

  it("sets item FX (networked), clamping intensity + capping count", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.fx", id: "a", fx: [{ id: "reverb", intensity: 0.4 }, { id: "delay", intensity: 5 }] });
    expect(s.items[0]!.fx).toEqual([{ id: "reverb", intensity: 0.4 }, { id: "delay", intensity: 1 }]);
    // capped at MAX_FX (16)
    const many = Array.from({ length: 30 }, (_, i) => ({ id: "fx" + i, intensity: 0.5 }));
    applyControl(s, { t: "item.fx", id: "a", fx: many });
    expect(s.items[0]!.fx!.length).toBe(16);
  });

  it("carries per-effect params, dropping non-numeric values", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.fx", id: "a", fx: [{ id: "eq", intensity: 0.6, params: { low: 5, mid: -3, bad: NaN, junk: "x" as unknown as number } }] });
    expect(s.items[0]!.fx![0]!.params).toEqual({ low: 5, mid: -3 });
  });

  it("sanitizes pan + fx on item.add", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item({ pan: 42, fx: [{ id: "x", intensity: -3 }] }) });
    expect(s.items[0]!.pan).toBe(1);
    expect(s.items[0]!.fx).toEqual([{ id: "x", intensity: 0 }]);
  });

  it("toggles play with a transport anchor + offset", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item({ playing: false, startedAt: null }) });
    applyControl(s, { t: "item.play", id: "a", playing: true, startedAt: 5000, offset: 0 });
    expect(s.items[0]!.playing).toBe(true);
    expect(s.items[0]!.startedAt).toBe(5000);
  });

  it("sets a track bpm", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.bpm", id: "a", bpm: 128 });
    expect(s.items[0]!.bpm).toBe(128);
  });

  it("toggles warp and preserve-pitch flags", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.warp", id: "a", warp: true });
    applyControl(s, { t: "item.preserve", id: "a", preservePitch: false });
    expect(s.items[0]!.warp).toBe(true);
    expect(s.items[0]!.preservePitch).toBe(false);
  });

  it("sets a track colour", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.color", id: "a", color: "#abcdef" });
    expect(s.items[0]!.color).toBe("#abcdef");
  });

  it("stores, sorts, clamps, and caps colored cue markers", () => {
    const s = emptySession();
    applyControl(s, { t: "item.add", item: item() });
    applyControl(s, { t: "item.cues", id: "a", cues: [
      { pos: 3, color: "#fff" }, { pos: 1, color: "#f00" }, { pos: -5, color: "#0f0" },
    ] });
    expect(s.items[0]!.cues.map((c) => c.pos)).toEqual([0, 1, 3]); // negative clamped, sorted
    expect(s.items[0]!.cues[0]!.color).toBe("#0f0");
    applyControl(s, { t: "item.cues", id: "a", cues: Array.from({ length: 50 }, (_, i) => ({ pos: i, color: "#fff" })) });
    expect(s.items[0]!.cues).toHaveLength(MAX_CUES);
  });

  it("replaces the whole state", () => {
    const s = emptySession();
    applyControl(s, { t: "state", state: { bpm: 140, items: [item()] } });
    expect(s.bpm).toBe(140);
    expect(s.items).toHaveLength(1);
  });

  // ---- master bus (apply-to-all FX + pan), per owner ----
  it("creates a per-owner master entry for FX, sanitising like item.fx", () => {
    const s = emptySession();
    applyControl(s, { t: "master.fx", ownerKey: "k1", ownerId: 1, fx: [{ id: "reverb", intensity: 0.4 }, { id: "delay", intensity: 9 }] });
    expect(s.masters).toHaveLength(1);
    expect(s.masters![0]).toMatchObject({ ownerKey: "k1", ownerId: 1, fx: [{ id: "reverb", intensity: 0.4 }, { id: "delay", intensity: 1 }] });
  });

  it("sets + clamps master pan and reuses the SAME owner entry", () => {
    const s = emptySession();
    applyControl(s, { t: "master.fx", ownerKey: "k1", ownerId: 1, fx: [{ id: "eq", intensity: 0.5 }] });
    applyControl(s, { t: "master.pan", ownerKey: "k1", ownerId: 1, pan: 9 });
    expect(s.masters).toHaveLength(1);               // updated, not duplicated
    expect(s.masters![0]!.pan).toBe(1);              // clamped
    expect(s.masters![0]!.fx).toHaveLength(1);       // fx preserved across a pan change
    applyControl(s, { t: "master.pan", ownerKey: "k1", ownerId: 1, pan: -5 });
    expect(s.masters![0]!.pan).toBe(-1);
  });

  it("keeps separate master entries per owner", () => {
    const s = emptySession();
    applyControl(s, { t: "master.pan", ownerKey: "k1", ownerId: 1, pan: 0.3 });
    applyControl(s, { t: "master.pan", ownerKey: "k2", ownerId: 2, pan: -0.3 });
    expect(s.masters).toHaveLength(2);
    expect(s.masters!.find((m) => m.ownerKey === "k1")!.pan).toBe(0.3);
    expect(s.masters!.find((m) => m.ownerKey === "k2")!.pan).toBe(-0.3);
  });

  it("carries masters through a full-state replace", () => {
    const s = emptySession();
    applyControl(s, { t: "state", state: { bpm: 120, items: [], masters: [{ ownerKey: "k", ownerId: 1, pan: 0.5, fx: [{ id: "eq", intensity: 0.5 }] }] } });
    expect(s.masters).toEqual([{ ownerKey: "k", ownerId: 1, pan: 0.5, fx: [{ id: "eq", intensity: 0.5 }] }]);
  });
});

describe("bpmOf (per-owner jam tempo)", () => {
  it("returns the owner's tempo, falling back to the session default for others", () => {
    const s = emptySession();
    expect(bpmOf(s, "k")).toBe(120); // no master entry -> room default
    applyControl(s, { t: "bpm", bpm: 140, ownerKey: "k", ownerId: 1 });
    expect(bpmOf(s, "k")).toBe(140);     // this owner runs their own tempo
    expect(bpmOf(s, "other")).toBe(120); // a different owner is unaffected
  });
});

describe("rateOf", () => {
  it("stays 1 (natural) until a track opts into warping", () => {
    expect(rateOf(item({ bpm: 60, warp: false }), 120)).toBe(1); // warp off -> natural
    expect(rateOf(item({ bpm: null, warp: true }), 120)).toBe(1); // no bpm -> natural
    expect(rateOf(item({ bpm: 120, warp: true }), 120)).toBe(1);
    expect(rateOf(item({ bpm: 60, warp: true }), 120)).toBe(2); // half-tempo clip plays 2x
    expect(rateOf(item({ bpm: 120, warp: true }), 60)).toBe(0.5);
  });
  it("clamps extreme ratios when warping", () => {
    expect(rateOf(item({ bpm: 40, warp: true }), 240)).toBe(4); // 6x clamped
    expect(rateOf(item({ bpm: 240, warp: true }), 40)).toBeCloseTo(0.25, 5);
  });
});

describe("positionOf", () => {
  it("advances with the shared clock while playing", () => {
    const it = item({ playing: true, startedAt: 1000, duration: 100, loop: false });
    expect(positionOf(it, 1000)).toBeCloseTo(0, 5);
    expect(positionOf(it, 4000)).toBeCloseTo(3, 5); // 3s elapsed
  });

  it("advances in buffer-seconds scaled by the warp rate", () => {
    const it = item({ playing: true, startedAt: 0, duration: 100, loop: false });
    expect(positionOf(it, 2000, 2)).toBeCloseTo(4, 5); // 2s real * 2x = 4 buffer-seconds
  });

  it("wraps within duration when looping", () => {
    const it = item({ playing: true, startedAt: 0, duration: 10, loop: true });
    expect(positionOf(it, 25000)).toBeCloseTo(5, 5); // 25s into a 10s loop -> 5s
  });

  it("returns the frozen offset while paused", () => {
    const it = item({ playing: false, startedAt: null, offset: 7.5 });
    expect(positionOf(it, 999999)).toBe(7.5);
  });
});

describe("control codec", () => {
  it("tags as Control and round-trips messages", () => {
    const msg = { t: "item.add", item: item() } as const;
    const buf = encodeControl(msg);
    expect(msgType(buf)).toBe(MsgType.Control);
    expect(decodeControl(buf)).toEqual(msg);
  });

  it("round-trips a full-state message", () => {
    const msg = { t: "state", state: { bpm: 128, items: [item({ id: "x" })] } } as const;
    expect(decodeControl(encodeControl(msg))).toEqual(msg);
  });

  it("round-trips master.fx and master.pan messages", () => {
    const fxMsg = { t: "master.fx", ownerKey: "k", ownerId: 3, fx: [{ id: "reverb", intensity: 0.5, params: { size: 0.7 } }] } as const;
    expect(decodeControl(encodeControl(fxMsg))).toEqual(fxMsg);
    const panMsg = { t: "master.pan", ownerKey: "k", ownerId: 3, pan: -0.4 } as const;
    expect(decodeControl(encodeControl(panMsg))).toEqual(panMsg);
  });

  it("round-trips watch.set / watch.clear and state-with-watches", () => {
    const setMsg = { t: "watch.set", ref: wref({ playing: true, startedAt: 1234, positionSec: 5 }) } as const;
    expect(decodeControl(encodeControl(setMsg))).toEqual(setMsg);
    const clearMsg = { t: "watch.clear", theaterId: "main" } as const;
    expect(decodeControl(encodeControl(clearMsg))).toEqual(clearMsg);
    const stateMsg = { t: "state", state: { bpm: 120, items: [], masters: [], watches: [wref()] } } as const;
    expect(decodeControl(encodeControl(stateMsg))).toEqual(stateMsg);
  });
});

describe("watch rooms", () => {
  it("watch.set upserts one theater and sanitises a bad id / out-of-range rate", () => {
    const s = emptySession();
    applyControl(s, { t: "watch.set", ref: wref({ videoId: "not a valid id", rate: 99 }) });
    expect(s.watches!.length).toBe(1);
    expect(s.watches![0]!.videoId).toBe("");         // forged id rejected
    expect(s.watches![0]!.rate).toBe(WATCH_RATE_MAX); // clamped
    // same theaterId -> replace, not duplicate
    applyControl(s, { t: "watch.set", ref: wref({ videoId: "abcdefghijk", playing: true }) });
    expect(s.watches!.length).toBe(1);
    expect(s.watches![0]!.playing).toBe(true);
    expect(s.watches![0]!.videoId).toBe("abcdefghijk");
  });

  it("watch.clear removes the theater (and no-ops when already gone)", () => {
    const s = emptySession();
    applyControl(s, { t: "watch.set", ref: wref() });
    expect(applyControl(s, { t: "watch.clear", theaterId: "main" })).toBe(true);
    expect(s.watches).toEqual([]);
    expect(applyControl(s, { t: "watch.clear", theaterId: "main" })).toBe(false);
  });

  it("watch.queue.move reorders by gap index (mirrors the FX-chain drop gaps)", () => {
    const s = emptySession();
    applyControl(s, { t: "watch.set", ref: wref() });
    const q = (n: string) => ({ videoId: n.repeat(11).slice(0, 11), title: n, byId: 1, byName: "a" });
    for (const n of ["a", "b", "c"]) applyControl(s, { t: "watch.queue.add", theaterId: "main", item: q(n) });
    const titles = () => s.watches![0]!.queue!.map((v) => v.title);
    expect(titles()).toEqual(["a", "b", "c"]);
    // move item 0 ("a") to the end gap (idx 3) -> b, c, a
    expect(applyControl(s, { t: "watch.queue.move", theaterId: "main", from: 0, to: 3 })).toBe(true);
    expect(titles()).toEqual(["b", "c", "a"]);
    // move item 2 ("a") to the front gap (idx 0) -> a, b, c
    expect(applyControl(s, { t: "watch.queue.move", theaterId: "main", from: 2, to: 0 })).toBe(true);
    expect(titles()).toEqual(["a", "b", "c"]);
    // dropping into its own adjacent gap is a no-op; out-of-range `from` is rejected
    expect(applyControl(s, { t: "watch.queue.move", theaterId: "main", from: 1, to: 1 })).toBe(false);
    expect(applyControl(s, { t: "watch.queue.move", theaterId: "main", from: 1, to: 2 })).toBe(false);
    expect(applyControl(s, { t: "watch.queue.move", theaterId: "main", from: 9, to: 0 })).toBe(false);
    expect(titles()).toEqual(["a", "b", "c"]);
  });

  it("chess.seat takes/releases a balcony, one player per side, only your own to release", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "chess.seat", side: "w", take: true, playerId: 1 })).toBe(true);
    expect(s.chessSeats!.w).toBe(1);
    expect(applyControl(s, { t: "chess.seat", side: "w", take: true, playerId: 2 })).toBe(false); // held by 1
    expect(applyControl(s, { t: "chess.seat", side: "w", take: true, playerId: 1 })).toBe(false); // already mine, no change
    expect(applyControl(s, { t: "chess.seat", side: "e", take: true, playerId: 2 })).toBe(true);  // other side is free
    expect(applyControl(s, { t: "chess.seat", side: "w", take: false, playerId: 2 })).toBe(false); // can't release someone else's
    expect(applyControl(s, { t: "chess.seat", side: "w", take: false, playerId: 1 })).toBe(true);
    expect(s.chessSeats!.w).toBeUndefined();
    expect(s.chessSeats!.e).toBe(2);
  });

  it("chess.move only lets the seated side-to-move play; chess.reset needs a seat", () => {
    const s = emptySession();
    s.chessSeats = { w: 1, e: 2 };
    const sq = (file: number, rank: number) => rank * 8 + file; // idx = rank*8 + file
    const e2 = sq(4, 1), e4 = sq(4, 3), e7 = sq(4, 6), e5 = sq(4, 4);
    expect(applyControl(s, { t: "chess.move", from: e2, to: e4, playerId: 2 })).toBe(false); // black tries on white's turn
    expect(applyControl(s, { t: "chess.move", from: e2, to: e4, playerId: 1 })).toBe(true);  // white (seat w) moves
    expect(s.chess!.turn).toBe("b");
    expect(applyControl(s, { t: "chess.move", from: e7, to: e5, playerId: 1 })).toBe(false); // white tries on black's turn
    expect(applyControl(s, { t: "chess.move", from: e7, to: e5, playerId: 2 })).toBe(true);  // black (seat e) moves
    expect(applyControl(s, { t: "chess.reset", playerId: 9 })).toBe(false); // a non-seated player can't reset
    expect(applyControl(s, { t: "chess.reset", playerId: 1 })).toBe(true);
    expect(s.chess!.turn).toBe("w");
  });

  it("CHESS END: leaving the balcony resets a finished game, but not an ongoing one", () => {
    const s = emptySession();
    s.chessSeats = { w: 1, e: 2 };
    s.chess!.status = "checkmate";
    expect(applyControl(s, { t: "chess.seat", side: "e", take: false, playerId: 2 })).toBe(true); // black walks off after losing
    expect(s.chess!.status).toBe("play"); // field reset for the next pair
    expect(s.chessSeats!.e).toBeUndefined();
    // an ongoing game is NOT reset when a player steps away
    const s2 = emptySession();
    s2.chessSeats = { w: 1 };
    s2.chess!.status = "check";
    expect(applyControl(s2, { t: "chess.seat", side: "w", take: false, playerId: 1 })).toBe(true);
    expect(s2.chess!.status).toBe("check");
  });

  it("coaster.seat takes/releases a seat (one per seat, own-release); coaster.ready needs that seat", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "coaster.seat", index: 0, take: true, playerId: 1 })).toBe(true);
    expect(s.coaster!.seats[0]).toBe(1);
    expect(applyControl(s, { t: "coaster.seat", index: 0, take: true, playerId: 2 })).toBe(false); // seat taken
    expect(applyControl(s, { t: "coaster.ready", index: 0, playerId: 2 })).toBe(false);            // not my seat
    expect(applyControl(s, { t: "coaster.ready", index: 0, playerId: 1 })).toBe(true);
    expect(s.coaster!.ready).toContain(0);
    expect(applyControl(s, { t: "coaster.ready", index: 0, playerId: 1 })).toBe(false);            // already ready
    expect(applyControl(s, { t: "coaster.seat", index: 0, take: false, playerId: 1 })).toBe(true);
    expect(s.coaster!.seats[0]).toBeUndefined();
    expect(s.coaster!.ready).not.toContain(0); // releasing a seat clears its ready flag
  });

  it("coaster: can't board a running train; emptying the train resets the ride", () => {
    const s = emptySession();
    applyControl(s, { t: "coaster.seat", index: 1, take: true, playerId: 5 });
    s.coaster!.startedAt = 1000; // pretend the server launched it
    expect(applyControl(s, { t: "coaster.seat", index: 2, take: true, playerId: 6 })).toBe(false); // moving train
    expect(applyControl(s, { t: "coaster.ready", index: 1, playerId: 5 })).toBe(false);            // already running
    expect(applyControl(s, { t: "coaster.seat", index: 1, take: false, playerId: 5 })).toBe(true); // last rider off
    expect(Object.keys(s.coaster!.seats).length).toBe(0);
    expect(s.coaster!.startedAt).toBeUndefined(); // empty -> ride reset
  });

  it("swing.seat takes/releases a seat (one per seat, own-release); swing.ready needs that seat", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "swing.seat", index: 0, take: true, playerId: 1 })).toBe(true);
    expect(s.swing!.seats[0]).toBe(1);
    expect(applyControl(s, { t: "swing.seat", index: 0, take: true, playerId: 2 })).toBe(false); // taken
    expect(applyControl(s, { t: "swing.ready", index: 0, playerId: 2 })).toBe(false);            // not my seat
    expect(applyControl(s, { t: "swing.ready", index: 0, playerId: 1 })).toBe(true);
    expect(s.swing!.ready).toContain(0);
    expect(applyControl(s, { t: "swing.seat", index: 0, take: false, playerId: 1 })).toBe(true);
    expect(s.swing!.seats[0]).toBeUndefined();
    expect(s.swing!.ready).not.toContain(0); // releasing clears the ready flag
  });

  it("swing: can't board a spinning ride; emptying it resets the ride", () => {
    const s = emptySession();
    applyControl(s, { t: "swing.seat", index: 2, take: true, playerId: 5 });
    s.swing!.startedAt = 1000; // pretend the server launched it
    expect(applyControl(s, { t: "swing.seat", index: 3, take: true, playerId: 6 })).toBe(false); // spinning
    expect(applyControl(s, { t: "swing.ready", index: 2, playerId: 5 })).toBe(false);            // already running
    expect(applyControl(s, { t: "swing.seat", index: 2, take: false, playerId: 5 })).toBe(true); // last rider off
    expect(Object.keys(s.swing!.seats).length).toBe(0);
    expect(s.swing!.startedAt).toBeUndefined(); // empty -> reset
  });

  it("ghost.seat boards/leaves a car (one per car, own-release, one car per rider)", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "ghost.seat", index: 0, take: true, playerId: 1 })).toBe(true);
    expect(s.ghost!.seats[0]).toBe(1);
    expect(applyControl(s, { t: "ghost.seat", index: 0, take: true, playerId: 2 })).toBe(false); // car taken
    expect(applyControl(s, { t: "ghost.seat", index: 1, take: true, playerId: 2 })).toBe(true);  // a free car
    // a rider holds ONE car: boarding a new car releases the old one
    expect(applyControl(s, { t: "ghost.seat", index: 2, take: true, playerId: 1 })).toBe(true);
    expect(s.ghost!.seats[0]).toBeUndefined(); // car 0 freed
    expect(s.ghost!.seats[2]).toBe(1);
    expect(applyControl(s, { t: "ghost.seat", index: 2, take: false, playerId: 2 })).toBe(false); // not my car
    expect(applyControl(s, { t: "ghost.ready", index: 2, playerId: 1 })).toBe(true);             // ready up
    expect(s.ghost!.ready).toContain(2);
    expect(applyControl(s, { t: "ghost.seat", index: 2, take: false, playerId: 1 })).toBe(true);
    expect(s.ghost!.seats[2]).toBeUndefined();
    expect(s.ghost!.ready).not.toContain(2); // leaving clears the ready flag
  });

  it("ghost: can't board a running train; emptying resets the ride", () => {
    const s = emptySession();
    applyControl(s, { t: "ghost.seat", index: 1, take: true, playerId: 5 });
    s.ghost!.startedAt = 1000; // pretend the server launched it
    expect(applyControl(s, { t: "ghost.seat", index: 2, take: true, playerId: 6 })).toBe(false); // moving
    expect(applyControl(s, { t: "ghost.ready", index: 1, playerId: 5 })).toBe(false);            // already running
    expect(applyControl(s, { t: "ghost.seat", index: 1, take: false, playerId: 5 })).toBe(true); // last rider off
    expect(Object.keys(s.ghost!.seats).length).toBe(0);
    expect(s.ghost!.startedAt).toBeUndefined(); // empty -> reset
  });

  it("arcade.box takes/releases a cabinet box (one per box, own-release); leaving aborts the match", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "arcade.box", machine: 0, take: true, playerId: 1 })).toBe(true);
    expect(s.arcades!.players[0]).toBe(1);
    expect(applyControl(s, { t: "arcade.box", machine: 0, take: true, playerId: 2 })).toBe(false); // box taken
    expect(applyControl(s, { t: "arcade.box", machine: 9, take: true, playerId: 2 })).toBe(false); // no such cabinet
    expect(applyControl(s, { t: "arcade.box", machine: 1, take: true, playerId: 2 })).toBe(true);
    s.arcades!.startAt = 1000; s.arcades!.endAt = 61000; s.arcades!.scores = { 0: 4, 1: 2 }; // pretend the server armed a match
    expect(applyControl(s, { t: "arcade.box", machine: 1, take: false, playerId: 2 })).toBe(true); // player 2 walks out
    expect(s.arcades!.players[1]).toBeUndefined();
    expect(s.arcades!.startAt).toBeUndefined(); // leaving aborts the match + clears scores
    expect(Object.keys(s.arcades!.scores).length).toBe(0);
  });

  it("arcade.score is monotonic, owner-only, and only during a live match", () => {
    const s = emptySession();
    applyControl(s, { t: "arcade.box", machine: 0, take: true, playerId: 1 });
    expect(applyControl(s, { t: "arcade.score", machine: 0, score: 2, playerId: 1 })).toBe(false); // no match armed yet
    s.arcades!.startAt = 1000; s.arcades!.endAt = 61000; s.arcades!.scores = { 0: 0, 1: 0 };
    expect(applyControl(s, { t: "arcade.score", machine: 0, score: 2, playerId: 1 })).toBe(true);
    expect(s.arcades!.scores[0]).toBe(2);
    expect(applyControl(s, { t: "arcade.score", machine: 0, score: 2, playerId: 1 })).toBe(false); // not strictly increasing
    expect(applyControl(s, { t: "arcade.score", machine: 0, score: 99, playerId: 1 })).toBe(false); // anti-spike (>+3)
    expect(applyControl(s, { t: "arcade.score", machine: 0, score: 4, playerId: 2 })).toBe(false); // not the box owner
  });

  it("watchPositionOf advances on the shared clock, holds when frozen or paused", () => {
    expect(watchPositionOf(wref({ playing: true, startedAt: 1000, rate: 1 }), 4000)).toBeCloseTo(3, 5);
    expect(watchPositionOf(wref({ playing: true, startedAt: 0, rate: 2 }), 2000)).toBeCloseTo(4, 5); // 2s * 2x
    expect(watchPositionOf(wref({ playing: true, startedAt: 0, frozen: true, positionSec: 12 }), 9999)).toBe(12);
    expect(watchPositionOf(wref({ playing: false, startedAt: null, positionSec: 8 }), 9999)).toBe(8);
  });
});

describe("sprays (world graffiti)", () => {
  const spray = (over: Partial<SprayItem> = {}): SprayItem => ({
    id: "sp1", ownerId: 1, ownerKey: "k", cid: "a1b2c3d4e5f60718", x: 1, z: 2, rot: 0.5, at: 1000, ...over,
  });

  it("adds a sanitized spray", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "spray.add", item: spray() })).toBe(true);
    expect(s.sprays).toHaveLength(1);
    expect(s.sprays![0]!.cid).toBe("a1b2c3d4e5f60718");
  });

  it("rejects a bad cid and non-finite pose", () => {
    const s = emptySession();
    expect(applyControl(s, { t: "spray.add", item: spray({ cid: "../../etc" }) })).toBe(false);
    expect(applyControl(s, { t: "spray.add", item: spray({ x: Number.NaN }) })).toBe(false);
    expect(s.sprays ?? []).toHaveLength(0);
  });

  it("caps per owner at SPRAY_MAX_PER_OWNER (oldest replaced), others untouched", () => {
    const s = emptySession();
    for (let i = 0; i < SPRAY_MAX_PER_OWNER + 1; i++) {
      applyControl(s, { t: "spray.add", item: spray({ id: `m${i}`, at: 1000 + i }) });
    }
    applyControl(s, { t: "spray.add", item: spray({ id: "other", ownerKey: "z", at: 50 }) });
    const mine = s.sprays!.filter((x) => x.ownerKey === "k");
    expect(mine).toHaveLength(SPRAY_MAX_PER_OWNER);
    expect(mine.some((x) => x.id === "m0")).toBe(false); // oldest replaced
    expect(s.sprays!.some((x) => x.id === "other")).toBe(true);
  });

  it("clamps the pose into the world", () => {
    const s = emptySession();
    applyControl(s, { t: "spray.add", item: spray({ x: 99999, z: -99999 }) });
    expect(Math.abs(s.sprays![0]!.x)).toBeLessThanOrEqual(WORLD_HALF);
    expect(Math.abs(s.sprays![0]!.z)).toBeLessThanOrEqual(WORLD_HALF);
  });
});
