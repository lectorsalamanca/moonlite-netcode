import { describe, it, expect } from "vitest";
import {
  MsgType,
  msgType,
  encodeInput,
  decodeInput,
  encodeReaction,
  decodeReaction,
  encodePing,
  decodePing,
  encodePong,
  decodePong,
  encodeWelcome,
  decodeWelcome,
  encodeSnapshot,
  decodeSnapshot,
  encodeReactionBatch,
  decodeReactionBatch,
  encodeCrowdAggregate,
  decodeCrowdAggregate,
  encodeNote,
  decodeNote,
  encodeNoteRelay,
  decodeNoteRelay,
  encodeBball,
  encodeLift,
  decodeLift,
  encodeLiftRelay,
  decodeLiftRelay,
  LIFT_SUMMON,
  LIFT_ASCEND,
  decodeBball,
  encodeBballRelay,
  decodeBballRelay,
  encodePool,
  decodePool,
  encodePoolRelay,
  decodePoolRelay,
  encodePoolSync,
  decodePoolSync,
  encodePoolSyncRelay,
  decodePoolSyncRelay,
  encodeBowl,
  decodeBowl,
  encodeBowlRelay,
  decodeBowlRelay,
  encodeBowlSync,
  decodeBowlSync,
  encodeBowlSyncRelay,
  decodeBowlSyncRelay,
  encodeGolf,
  decodeGolf,
  encodeGolfRelay,
  decodeGolfRelay,
  encodeGolfSync,
  decodeGolfSync,
  encodeGolfSyncRelay,
  decodeGolfSyncRelay,
  encodeExpr,
  decodeExpr,
  encodeExprRelay,
  decodeExprRelay,
  spliceRelay,
  encodeAuth,
  decodeAuth,
  encodeProfile,
  decodeProfile,
  encodeProfileRelay,
  decodeProfileRelay,
  encodeReading,
  decodeReading,
  encodeReadingRelay,
  decodeReadingRelay,
  READING_ID_MAX,
  SKIN_ID_MAX,
  NOTE_ON,
  NOTE_ALL_OFF,
  WORLD_HALF,
  type PlayerState,
} from "../src/index.js";

// quantization step for int16 across the world; round trips land within this
const POS_EPS = (WORLD_HALF / 32767) * 1.01;

describe("profile", () => {
  it("round-trips a Profile (skin + identity) and clamps an over-long id", () => {
    const buf = encodeProfile({ skinId: "abc123", name: "Alice", alias: true, title: "Alpha Tester", titleStyle: 1 });
    expect(msgType(buf)).toBe(MsgType.Profile);
    expect(decodeProfile(buf)).toEqual({ skinId: "abc123", name: "Alice", username: "", avatar: "", alias: true, uid: "", title: "Alpha Tester", titleStyle: 1, vip: 0, aura: "" });
    expect(decodeProfileRelay(encodeProfileRelay(9, { skinId: "deadbeef", uid: "u_abc" }))).toEqual({ id: 9, skinId: "deadbeef", name: "", username: "", avatar: "", alias: false, uid: "u_abc", title: "", titleStyle: 0, vip: 0, aura: "" });
    const long = "x".repeat(SKIN_ID_MAX + 50);
    expect(decodeProfile(encodeProfile({ skinId: long })).skinId.length).toBe(SKIN_ID_MAX);
    // aura rides the same message: round-trips, and an over-long id is clamped to AURA_ID_MAX (16)
    expect(decodeProfile(encodeProfile({ skinId: "", aura: "raincloud" })).aura).toBe("raincloud");
    expect(decodeProfile(encodeProfile({ skinId: "", aura: "y".repeat(40) })).aura?.length).toBe(16);
  });

});

describe("spliceRelay (server-side zero-parse JSON relay)", () => {
  it("is byte-identical to the old decode + encodeXRelay path", () => {
    const e = { pitchBend: 0.25, modWheel: 0.5, glideOn: 1, glideTime: 0.1, atSharedMs: 1234.5 };
    const inbound = encodeExpr(e);
    const oldWay = encodeExprRelay(7, decodeExpr(inbound));
    const spliced = spliceRelay(MsgType.ExprRelay, 7, inbound.subarray(1))!;
    expect([...spliced]).toEqual([...oldWay]);
    expect(decodeExprRelay(spliced)).toEqual({ id: 7, ...e });
  });

  it("handles an empty-object payload and rejects a non-JSON-object payload", () => {
    const enc = new TextEncoder();
    const empty = enc.encode("{}");
    const spliced = spliceRelay(MsgType.ArrCtlRelay, 3, empty)!;
    expect(new TextDecoder().decode(spliced.subarray(1))).toBe('{"id":3}');
    expect(spliceRelay(MsgType.ArrCtlRelay, 3, enc.encode("[1,2]"))).toBeNull(); // arrays can't carry the id
    expect(spliceRelay(MsgType.ArrCtlRelay, 3, enc.encode(""))).toBeNull();
    expect(spliceRelay(MsgType.ArrCtlRelay, 3, enc.encode("x"))).toBeNull();
  });

  it("keeps the old spread semantics when a hostile payload carries its own id (last key wins)", () => {
    const enc = new TextEncoder();
    const body = enc.encode('{"id":99,"action":"play"}');
    const spliced = spliceRelay(MsgType.ArrCtlRelay, 7, body)!;
    // old path: { id: 7, ...{ id: 99, action } } -> id 99. JSON duplicate keys also resolve to the LAST.
    expect(JSON.parse(new TextDecoder().decode(spliced.subarray(1))).id).toBe(99);
  });
});

describe("auth frame", () => {
  it("round-trips a session token (and an empty guest token)", () => {
    const buf = encodeAuth("tok_secret-123");
    expect(msgType(buf)).toBe(MsgType.Auth);
    expect(decodeAuth(buf)).toEqual({ token: "tok_secret-123" });
    expect(decodeAuth(encodeAuth(""))).toEqual({ token: "" });
    expect(decodeAuth(encodeAuth("x".repeat(400))).token.length).toBe(256); // clamped
  });
});

describe("reading", () => {
  it("round-trips a Reading (now-reading cover) and clamps an over-long id", () => {
    const buf = encodeReading({ type: "paper", id: "r_abc123" });
    expect(msgType(buf)).toBe(MsgType.Reading);
    expect(decodeReading(buf)).toEqual({ type: "paper", id: "r_abc123" });
    // relay tags the reader's player id; an unknown type falls back to "book"
    expect(decodeReadingRelay(encodeReadingRelay(7, { type: "x" as never, id: "r_z" }))).toEqual({ player: 7, type: "book", id: "r_z" });
    // empty id = stopped reading (cover cleared)
    expect(decodeReading(encodeReading({ type: "book", id: "" }))).toEqual({ type: "book", id: "" });
    const long = "x".repeat(READING_ID_MAX + 50);
    expect(decodeReading(encodeReading({ type: "book", id: long })).id.length).toBe(READING_ID_MAX);
  });

});

describe("note message (live jam)", () => {
  it("round-trips a client note (note/on/vel/atSharedMs) in 12 bytes", () => {
    const buf = encodeNote(60, NOTE_ON, 100, 1234567.5);
    expect(msgType(buf)).toBe(MsgType.Note);
    expect(buf.byteLength).toBe(12);
    expect(decodeNote(buf)).toEqual({ note: 60, on: NOTE_ON, vel: 100, atSharedMs: 1234567.5 });
  });

  it("round-trips a server relay (adds playerId) in 14 bytes", () => {
    const buf = encodeNoteRelay(42, 67, NOTE_ON, 80, 999.25);
    expect(msgType(buf)).toBe(MsgType.NoteRelay);
    expect(buf.byteLength).toBe(14);
    expect(decodeNoteRelay(buf)).toEqual({ id: 42, note: 67, on: NOTE_ON, vel: 80, atSharedMs: 999.25 });
  });

  it("carries the all-off sentinel for disconnect safety", () => {
    const relay = decodeNoteRelay(encodeNoteRelay(7, 0, NOTE_ALL_OFF, 0, 0));
    expect(relay.id).toBe(7);
    expect(relay.on).toBe(NOTE_ALL_OFF);
  });
});

describe("basketball throw (the arcade)", () => {
  // f32-exact values (dyadic) so the round-trip is bit-exact; launchMs is f64
  const t = { machine: 1, ox: 12.5, oy: 1.5, oz: -3.25, vx: 0.5, vy: 8.75, vz: 6.25, launchMs: 1234567.5 };
  it("round-trips a client throw in 34 bytes", () => {
    const buf = encodeBball(t);
    expect(msgType(buf)).toBe(MsgType.Bball);
    expect(buf.byteLength).toBe(34);
    expect(decodeBball(buf)).toEqual(t);
  });
  it("round-trips a server relay (adds playerId) in 36 bytes", () => {
    const buf = encodeBballRelay(42, t);
    expect(msgType(buf)).toBe(MsgType.BballRelay);
    expect(buf.byteLength).toBe(36);
    expect(decodeBballRelay(buf)).toEqual({ id: 42, ...t });
  });
});

describe("descent elevator (Lift)", () => {
  const e = { kind: LIFT_ASCEND, atMs: 1234567.5 };
  it("round-trips a client control event in 10 bytes", () => {
    const buf = encodeLift(e);
    expect(msgType(buf)).toBe(MsgType.Lift);
    expect(buf.byteLength).toBe(10);
    expect(decodeLift(buf)).toEqual(e);
  });
  it("round-trips a server relay (adds playerId)", () => {
    const buf = encodeLiftRelay(7, { kind: LIFT_SUMMON, atMs: 42.5 });
    expect(msgType(buf)).toBe(MsgType.LiftRelay);
    expect(decodeLiftRelay(buf)).toEqual({ id: 7, kind: LIFT_SUMMON, atMs: 42.5 });
  });
});

describe("billiards shot", () => {
  const s = { table: 1, kind: 0, vx: 3.5, vz: -6.25, shotMs: 987654.5 };
  it("round-trips a client shot", () => {
    const buf = encodePool(s);
    expect(msgType(buf)).toBe(MsgType.Pool);
    expect(decodePool(buf)).toEqual(s);
  });
  it("round-trips a server relay (adds playerId) + a rerack", () => {
    expect(decodePoolRelay(encodePoolRelay(7, s))).toEqual({ id: 7, ...s });
    const rerack = { table: 0, kind: 1, vx: 0, vz: 0, shotMs: 5 };
    expect(decodePoolRelay(encodePoolRelay(3, rerack))).toEqual({ id: 3, ...rerack });
  });
  it("round-trips the authoritative table sync (16 balls + game state)", () => {
    const balls = Array.from({ length: 16 }, (_, i) => ({ x: i * 0.25, z: -i * 0.5, sunk: i % 3 === 0 ? 1 : 0 }));
    const st = { table: 1, turn: 1, g0: 1, g1: 2, phase: 2, winner: 255, foul: 1, balls };
    expect(msgType(encodePoolSync(st))).toBe(MsgType.PoolSync);
    expect(decodePoolSync(encodePoolSync(st))).toEqual(st);
    expect(decodePoolSyncRelay(encodePoolSyncRelay(9, st))).toEqual({ id: 9, ...st });
  });
});

describe("bowling throw", () => {
  const t = { lane: 3, power: 0.75, spin: -0.5, mask: 0b1011010110 };
  it("round-trips a client throw", () => {
    const buf = encodeBowl(t);
    expect(msgType(buf)).toBe(MsgType.Bowl);
    expect(decodeBowl(buf)).toEqual(t);
  });
  it("round-trips a server relay (adds bowlerId)", () => {
    expect(decodeBowlRelay(encodeBowlRelay(12, t))).toEqual({ id: 12, ...t });
  });
  it("round-trips the authoritative board (variable-length per-bowler cards)", () => {
    const st = { lane: 2, mode: 1, cur: 1, frame: 4, ball: 0, over: 0, flash: 1, cards: [[10, 7, 3, 9, 0], [8, 1]] };
    expect(msgType(encodeBowlSync(st))).toBe(MsgType.BowlSync);
    expect(decodeBowlSync(encodeBowlSync(st))).toEqual(st);
    expect(decodeBowlSyncRelay(encodeBowlSyncRelay(5, st))).toEqual({ id: 5, ...st });
  });
});

describe("golf putt", () => {
  const t = { hole: 6, bx: 1.5, bz: -2.25, angle: -1.5, power: 0.625 }; // f32-exact values → toEqual round-trips
  it("round-trips a client putt", () => {
    const buf = encodeGolf(t);
    expect(msgType(buf)).toBe(MsgType.Golf);
    expect(decodeGolf(buf)).toEqual(t);
  });
  it("round-trips a server relay (adds putterId)", () => {
    expect(decodeGolfRelay(encodeGolfRelay(9, t))).toEqual({ id: 9, ...t });
  });
  it("round-trips the authoritative card (variable-length per-player cards + the lie)", () => {
    const st = { mode: 1, cur: 2, hole: 3, stroke: 1, over: 0, flash: 2, bx: -0.5, bz: 3.5, cards: [[2, 3, 4], [3, 2], [5, 4, 2]] };
    expect(msgType(encodeGolfSync(st))).toBe(MsgType.GolfSync);
    expect(decodeGolfSync(encodeGolfSync(st))).toEqual(st);
    expect(decodeGolfSyncRelay(encodeGolfSyncRelay(7, st))).toEqual({ id: 7, ...st });
  });
});

describe("expression message (bend/mod/glide)", () => {
  const e = { pitchBend: 1.5, modWheel: 0.8, glideOn: 1, glideTime: 0.2, atSharedMs: 4242.5 };
  it("round-trips a client expression frame", () => {
    const buf = encodeExpr(e);
    expect(msgType(buf)).toBe(MsgType.Expr);
    expect(decodeExpr(buf)).toEqual(e);
  });
  it("round-trips a server relay with playerId", () => {
    const buf = encodeExprRelay(9, e);
    expect(msgType(buf)).toBe(MsgType.ExprRelay);
    expect(decodeExprRelay(buf)).toEqual({ id: 9, ...e });
  });
});

describe("input message", () => {
  it("round-trips position + heading within quantization tolerance", () => {
    const buf = encodeInput(12.5, -77.25, 1.2);
    expect(msgType(buf)).toBe(MsgType.Input);
    const out = decodeInput(buf);
    expect(out.x).toBeCloseTo(12.5, 1);
    expect(out.z).toBeCloseTo(-77.25, 1);
    expect(Math.abs(out.x - 12.5)).toBeLessThan(POS_EPS);
    expect(out.heading).toBeCloseTo(1.2, 1);
  });

  it("round-trips vertical position (y), including DEEP underground (i16, same quantizer as x/z)", () => {
    expect(decodeInput(encodeInput(0, 0, 0, 1.6)).y).toBeCloseTo(1.6, 2);
    expect(decodeInput(encodeInput(0, 0, 0)).y).toBeCloseTo(0, 2); // default grounded (~0)
    expect(decodeInput(encodeInput(0, 0, 0, -6)).y).toBeCloseTo(-6, 2); // negative: descending the ghost-train stairs
    // the −60 m descent surveillance room — the old u8 window clamped at −32, which made two players down
    // there invisible to each other (each rendered the other 28 m above the room, inside the rock)
    expect(decodeInput(encodeInput(0, 0, 0, -60)).y).toBeCloseTo(-60, 2);
  });

  it("clamps out-of-world positions to the bounds", () => {
    const out = decodeInput(encodeInput(99999, -99999, 0));
    expect(out.x).toBeCloseTo(WORLD_HALF, 0);
    expect(out.z).toBeCloseTo(-WORLD_HALF, 0);
  });

  it("is exactly 8 bytes", () => {
    expect(encodeInput(1, 2, 3).byteLength).toBe(8);
  });
});

describe("reaction message", () => {
  it("round-trips the emote id", () => {
    const buf = encodeReaction(5);
    expect(msgType(buf)).toBe(MsgType.Reaction);
    expect(decodeReaction(buf)).toBe(5);
  });
});

describe("clock sync messages", () => {
  it("ping carries t0", () => {
    expect(decodePing(encodePing(123.5)).t0).toBe(123.5);
  });
  it("pong carries t0 + serverTime", () => {
    const out = decodePong(encodePong(123.5, 999.25));
    expect(out.t0).toBe(123.5);
    expect(out.serverTime).toBe(999.25);
  });
});

describe("welcome message", () => {
  it("round-trips id + epoch", () => {
    const out = decodeWelcome(encodeWelcome(4242, 1700.5));
    expect(out.id).toBe(4242);
    expect(out.serverEpoch).toBe(1700.5);
  });
  it("round-trips ownerKey + roomId and tolerates their absence (old-server frame)", () => {
    const out = decodeWelcome(encodeWelcome(7, 12.25, "acct:abc", "lobby-3"));
    expect(out.ownerKey).toBe("acct:abc");
    expect(out.roomId).toBe("lobby-3");
    const old = decodeWelcome(encodeWelcome(7, 12.25).slice(0, 13)); // pre-ownerKey/roomId layout
    expect(old.id).toBe(7);
    expect(old.ownerKey).toBe("");
    expect(old.roomId).toBe("");
  });
});

describe("snapshot message", () => {
  it("round-trips a batch of players", () => {
    const players: PlayerState[] = [
      { id: 1, x: 0, z: 0, heading: 0, y: 0 },
      { id: 2, x: 33.3, z: -10.1, heading: 2.0, y: 1.2 },
      { id: 65535, x: -50, z: 50, heading: -1.5, y: 0 },
    ];
    const buf = encodeSnapshot(7, players, true);
    expect(msgType(buf)).toBe(MsgType.Snapshot);
    const out = decodeSnapshot(buf);
    expect(out.tick).toBe(7);
    expect(out.keyframe).toBe(true);
    expect(out.players).toHaveLength(3);
    for (let i = 0; i < players.length; i++) {
      expect(out.players[i]!.id).toBe(players[i]!.id);
      expect(Math.abs(out.players[i]!.x - players[i]!.x)).toBeLessThan(POS_EPS);
      expect(Math.abs(out.players[i]!.z - players[i]!.z)).toBeLessThan(POS_EPS);
      // y is i16 now (same quantizer as x/z, ~8 mm steps over ±WORLD_HALF) — reaches the −60 m descent room
      expect(Math.abs(out.players[i]!.y - players[i]!.y)).toBeLessThan(POS_EPS);
    }
  });

  it("handles an empty snapshot + carries the delta (keyframe=false) flag", () => {
    const out = decodeSnapshot(encodeSnapshot(0, [], false));
    expect(out.players).toHaveLength(0);
    expect(out.keyframe).toBe(false);
  });

  it("stays at 9 bytes per player + 8 header (tag+flags+tick+count)", () => {
    const buf = encodeSnapshot(1, [
      { id: 1, x: 0, z: 0, heading: 0, y: 0 },
      { id: 2, x: 0, z: 0, heading: 0, y: 0 },
    ], true);
    expect(buf.byteLength).toBe(8 + 2 * 9);
  });
});

describe("reaction batch message", () => {
  it("round-trips events", () => {
    const events = [
      { id: 10, emote: 1 },
      { id: 20, emote: 6 },
    ];
    const out = decodeReactionBatch(encodeReactionBatch(events));
    expect(out).toEqual(events);
  });
});

describe("crowd aggregate message", () => {
  it("round-trips density cells", () => {
    const cells = [{ x: 10, z: -10, density: 42 }];
    const out = decodeCrowdAggregate(encodeCrowdAggregate(cells));
    expect(out[0]!.density).toBe(42);
    expect(Math.abs(out[0]!.x - 10)).toBeLessThan(POS_EPS);
  });
});
