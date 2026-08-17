import { describe, it, expect } from "vitest";
import {
  newPinball, pinballOp, pinballTicks, pinballPower,
  PB_W, PB_H, PB_LANE_X, PB_HOME_X, PB_HOME_Y, PB_BALLS, PB_BALL_R, PB_BUMPERS, PB_SEGS, PB_ROLLOVERS,
  PB_FLIP_L, PB_FLIP_R_, PB_FLIP_LEN, PB_FLIP_R,
  PIN_START, PIN_L_DOWN, PIN_L_UP, PIN_R_DOWN, PIN_LAUNCH, PIN_NUDGE, PIN_END,
  PB_EV_DRAIN, PB_EV_GAMEOVER, PB_EV_START, PB_EV_LAUNCH,
  encodePinball, decodePinball, encodePinballRelay, decodePinballRelay,
  encodePinballSync, decodePinballSync, encodePinballSyncRelay, decodePinballSyncRelay,
  type PinballState,
} from "../src/index.js";

const drain = (s: PinballState): number[] => { const e = [...s.events]; s.events.length = 0; return e; };

describe("pinball layout", () => {
  it("keeps every fixture inside the table", () => {
    for (const b of PB_BUMPERS) { expect(b.x).toBeGreaterThan(3); expect(b.x).toBeLessThan(PB_LANE_X); expect(b.y).toBeGreaterThan(0); expect(b.y).toBeLessThan(70); }
    for (const g of PB_SEGS) for (const [x, y] of [[g.x0, g.y0], [g.x1, g.y1]] as const) {
      expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(PB_W);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(PB_H);
    }
    expect(PB_HOME_X).toBeGreaterThan(PB_LANE_X); // ball rests in the plunger lane
    for (const r of PB_ROLLOVERS) expect(r.y).toBeLessThan(20); // top lanes live in the arch
  });
  it("leaves a drainable gap between the resting flipper tip CAPSULES (wider than the ball)", () => {
    const tipL = PB_FLIP_L.px + PB_FLIP_LEN * Math.cos(PB_FLIP_L.rest);
    const tipR = PB_FLIP_R_.px + PB_FLIP_LEN * Math.cos(PB_FLIP_R_.rest);
    expect(tipR - tipL - 2 * PB_FLIP_R).toBeGreaterThan(2 * PB_BALL_R); // surface gap > ball diameter
  });
});

describe("pinball game flow", () => {
  it("START stages a fresh 3-ball game on the plunger", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    expect(drain(s)).toContain(PB_EV_START);
    expect(s.mode).toBe(1); expect(s.balls).toBe(PB_BALLS); expect(s.score).toBe(0);
    expect(s.bx).toBe(PB_HOME_X); expect(s.by).toBe(PB_HOME_Y);
    pinballTicks(s, 120); // a ready ball stays put
    expect(s.bx).toBe(PB_HOME_X); expect(s.by).toBe(PB_HOME_Y);
  });
  it("a full-power launch rides the lane up and enters the field", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    pinballOp(s, PIN_LAUNCH, 1);
    expect(drain(s)).toContain(PB_EV_LAUNCH);
    expect(s.mode).toBe(2);
    let entered = false;
    for (let i = 0; i < 600 && !entered; i++) { pinballTicks(s, 1); if (s.bx < PB_LANE_X - 1) entered = true; }
    expect(entered).toBe(true);
  });
  it("an unplayed ball drains and the next stages; three drains end the game", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    for (let ball = 0; ball < PB_BALLS; ball++) {
      pinballOp(s, PIN_LAUNCH, 0.6);
      let ev: number[] = [];
      for (let i = 0; i < 120 * 40 && !ev.includes(PB_EV_DRAIN); i++) { pinballTicks(s, 1); ev = ev.concat(drain(s)); }
      expect(ev).toContain(PB_EV_DRAIN);
      if (ball < PB_BALLS - 1) { expect(s.mode).toBe(1); expect(s.balls).toBe(PB_BALLS - 1 - ball); }
      else { expect(s.mode).toBe(3); expect(ev).toContain(PB_EV_GAMEOVER); }
    }
  });
  it("PIN_END resets to attract but keeps the tick clock", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    pinballTicks(s, 50);
    pinballOp(s, PIN_END, 0);
    expect(s.mode).toBe(0); expect(s.tick).toBe(50);
  });
});

describe("pinball physics", () => {
  it("stays inside the table through a long flailing game", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    pinballOp(s, PIN_LAUNCH, 1);
    for (let t = 0; t < 120 * 60; t++) {
      // deterministic "flailing player": flip on a fixed cadence, nudge occasionally
      if (t % 37 === 0) pinballOp(s, PIN_L_DOWN, 0);
      if (t % 37 === 20) pinballOp(s, PIN_L_UP, 0);
      if (t % 53 === 0) pinballOp(s, PIN_R_DOWN, 0);
      if (t % 53 === 25) pinballOp(s, PIN_NUDGE, t % 2 ? 1 : -1);
      pinballTicks(s, 1);
      drain(s);
      if (s.mode === 1) pinballOp(s, PIN_LAUNCH, ((t % 7) + 3) / 10);
      if (s.mode === 3) pinballOp(s, PIN_START, 0);
      expect(s.bx).toBeGreaterThan(-1); expect(s.bx).toBeLessThan(PB_W + 1);
      expect(s.by).toBeGreaterThan(-3); expect(s.by).toBeLessThan(PB_H + 1);
      expect(Number.isFinite(s.vx) && Number.isFinite(s.vy)).toBe(true);
    }
  });
  it("a rising flipper flings a resting ball upward", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    s.mode = 2;
    // park the ball on the left flipper's mid-arm
    const a = PB_FLIP_L.rest;
    s.bx = PB_FLIP_L.px + 5 * Math.cos(a); s.by = PB_FLIP_L.py + 5 * Math.sin(a) - 2.6;
    s.vx = 0; s.vy = 0;
    pinballOp(s, PIN_L_DOWN, 0);
    pinballTicks(s, 2); // read the velocity right off the blade (before it can smack the sling above)
    expect(s.vy).toBeLessThan(-50); // flung hard up-field by the rising blade's surface speed
  });
  it("a bumper hit kicks the ball away and scores 100", () => {
    const s = newPinball();
    pinballOp(s, PIN_START, 0);
    s.mode = 2;
    const b = PB_BUMPERS[0]!;
    s.bx = b.x - (b.r + 1.5) - 0.5; s.by = b.y; s.vx = 30; s.vy = 0;
    pinballTicks(s, 6);
    expect(s.score).toBeGreaterThanOrEqual(100);
    expect(s.vx).toBeLessThan(0); // bounced back
  });
  it("re-simulates bit-identically from the same op script (the netcode contract)", () => {
    const script: [number, number, number][] = [ // [tick, kind, arg]
      [0, PIN_START, 0], [10, PIN_LAUNCH, 0.9], [140, PIN_L_DOWN, 0], [170, PIN_L_UP, 0],
      [260, PIN_R_DOWN, 0], [300, PIN_NUDGE, 1], [310, PIN_R_DOWN, 0], [420, PIN_L_DOWN, 0],
    ];
    const run = (): PinballState => {
      const s = newPinball();
      let at = 0;
      for (const [tick, kind, arg] of script) { pinballTicks(s, tick - at); at = tick; pinballOp(s, kind, arg); }
      pinballTicks(s, 1200);
      return s;
    };
    const a = run(), b = run();
    expect(a.bx).toBe(b.bx); expect(a.by).toBe(b.by);
    expect(a.vx).toBe(b.vx); expect(a.vy).toBe(b.vy);
    expect(a.score).toBe(b.score); expect(a.balls).toBe(b.balls);
    expect(a.angL).toBe(b.angL); expect(a.angR).toBe(b.angR);
    expect(a.tick).toBe(b.tick); expect(a.lanes).toBe(b.lanes);
  });
  it("maps plunger hold-time to a clamped power", () => {
    expect(pinballPower(0)).toBeCloseTo(0.15);
    expect(pinballPower(700)).toBeCloseTo(0.5);
    expect(pinballPower(99999)).toBe(1);
  });
});

describe("pinball protocol", () => {
  it("round-trips an input op (plain + relay)", () => {
    const op = { kind: PIN_LAUNCH, tick: 123456, arg: 0.62890625 };
    expect(decodePinball(encodePinball(op))).toEqual(op);
    expect(decodePinballRelay(encodePinballRelay(42, op))).toEqual({ id: 42, ...op });
  });
  it("round-trips a sync snapshot (plain + relay)", () => {
    const s = { tick: 987654, score: 123450, mode: 2, balls: 2, lanes: 5, flags: 3, bx: 12.5, by: 33.25, vx: -14.5, vy: 88.75, angL: 0.5, angR: 2.625 }; // all f32-exact values (the wire is f32)
    expect(decodePinballSync(encodePinballSync(s))).toEqual(s);
    expect(decodePinballSyncRelay(encodePinballSyncRelay(7, s))).toEqual({ id: 7, ...s });
  });
});
