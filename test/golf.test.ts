import { describe, it, expect } from "vitest";
import {
  GOLF_HOLES, GOLF_PAR_TOTAL, GOLF_GW, GOLF_GD, GOLF_TEE_Z, GOLF_CUP_Z, GOLF_BALL_R,
  newGolfBall, golfPutt, stepGolf, golfSettled, golfTotal, golfToPar, type GolfBall,
} from "../src/golf.js";

/** Putt from wherever the ball lies on hole `h`, run to rest (capped), return it. */
function putt(h: number, b: GolfBall, angle: number, power: number, maxS = 15): GolfBall {
  golfPutt(b, angle, power);
  for (let t = 0; t < maxS; t += 1 / 60) { stepGolf(GOLF_HOLES[h]!, b, 1 / 60); if (golfSettled(b)) break; }
  return b;
}
const AT_CUP = -Math.PI / 2; // straight down-green from the tee toward the cup (−z)

describe("golf course data", () => {
  it("has 9 holes with sane pars and in-bounds obstacles", () => {
    expect(GOLF_HOLES.length).toBe(9);
    expect(GOLF_PAR_TOTAL).toBe(GOLF_HOLES.reduce((s, h) => s + h.par, 0));
    for (const h of GOLF_HOLES) {
      expect(h.par).toBeGreaterThanOrEqual(2);
      expect(h.par).toBeLessThanOrEqual(6);
      for (const o of [...h.sands, ...h.mounds, ...h.posts]) {
        expect(Math.abs(o.x)).toBeLessThan(GOLF_GW / 2 + o.r);
        expect(Math.abs(o.z)).toBeLessThan(GOLF_GD / 2);
      }
    }
    expect(GOLF_TEE_Z).toBeGreaterThan(0);
    expect(GOLF_CUP_Z).toBeLessThan(0);
  });

  it("leaves a passable gap around the crater ring on hole 9", () => {
    const ring = GOLF_HOLES[8]!.ring!;
    const gap = GOLF_GW / 2 - (ring.r + 0.16); // to the side wall
    expect(gap).toBeGreaterThan(GOLF_BALL_R * 4); // comfortably wider than the ball
  });
});

describe("golf physics", () => {
  it("a well-judged straight putt on the flat hole sinks", () => {
    // sweep power: some power must hole out from the tee on hole 1 (dead straight at the cup)
    let sunk = false;
    for (let p = 0.2; p <= 1 && !sunk; p += 0.05) sunk = putt(0, newGolfBall(), AT_CUP, p).sunk;
    expect(sunk).toBe(true);
  });

  it("a scorcher rolls straight over the cup (speed gate)", () => {
    const b = putt(0, newGolfBall(), AT_CUP, 1);
    expect(b.sunk).toBe(false); // flew over the cup at speed (it may bounce around the walls after)
  });

  it("the ball never leaves the green (walls contain every angle)", () => {
    for (const a of [0.3, 1.2, 2.5, 4.0, 5.5]) {
      const b = newGolfBall(); golfPutt(b, a, 1);
      for (let t = 0; t < 15 && !b.done; t += 1 / 60) {
        stepGolf(GOLF_HOLES[0]!, b, 1 / 60);
        expect(Math.abs(b.x)).toBeLessThanOrEqual(GOLF_GW / 2 - GOLF_BALL_R + 1e-6);
        expect(Math.abs(b.z)).toBeLessThanOrEqual(GOLF_GD / 2 - GOLF_BALL_R + 1e-6);
      }
    }
  });

  it("sand kills the roll (shorter carry than clean turf)", () => {
    // hole 2's sand sits right of centre — aim through it vs. past it at the same power
    const through = putt(1, newGolfBall(0.7, GOLF_TEE_Z), AT_CUP, 0.5);   // tee shifted onto the sand's lane
    const clean = putt(1, newGolfBall(-1.6, GOLF_TEE_Z), AT_CUP, 0.5);    // clear lane at the same power
    const carry = (b: GolfBall, sx: number) => Math.hypot(b.x - sx, b.z - GOLF_TEE_Z);
    expect(carry(through, 0.7)).toBeLessThan(carry(clean, -1.6) - 0.5);
  });

  it("a mound deflects a straight putt off the centreline", () => {
    const b = putt(3, newGolfBall(0.3, GOLF_TEE_Z), AT_CUP, 0.55); // hole 4's central hill, slightly off-axis
    expect(Math.abs(b.x)).toBeGreaterThan(0.35); // pushed outward, not still on its lane
  });

  it("a bumper reflects the ball (dogleg forces the detour)", () => {
    // hole 3's bumper spans x −1.7..0.9 at z=1.0 — a dead-straight tee putt must bounce back to +z
    const b = putt(2, newGolfBall(-0.4, GOLF_TEE_Z), AT_CUP, 0.9);
    expect(b.z).toBeGreaterThan(1.0); // still on the tee side of the bumper
  });

  it("the crater ring is solid — a dead-centre putt on 9 never enters the pit", () => {
    const ring = GOLF_HOLES[8]!.ring!;
    const b = newGolfBall(); golfPutt(b, AT_CUP, 1);
    for (let t = 0; t < 15 && !b.done; t += 1 / 60) {
      stepGolf(GOLF_HOLES[8]!, b, 1 / 60);
      expect(Math.hypot(b.x - ring.x, b.z - ring.z)).toBeGreaterThan(ring.r);
    }
  });

  it("is reproducible (same inputs → identical resting spot)", () => {
    const a = putt(6, newGolfBall(), 4.2, 0.8), b = putt(6, newGolfBall(), 4.2, 0.8);
    expect(a.x).toBeCloseTo(b.x, 9);
    expect(a.z).toBeCloseTo(b.z, 9);
    expect(a.sunk).toBe(b.sunk);
  });
});

describe("golf scoring", () => {
  it("totals strokes and compares to par", () => {
    const card = [2, 2, 3, 3, 3, 3, 4, 4, 4]; // exactly par everywhere
    expect(golfTotal(card)).toBe(GOLF_PAR_TOTAL);
    expect(golfToPar(card)).toBe(0);
  });
  it("tracks a live (incomplete) card against par of the holes played", () => {
    expect(golfToPar([1, 4])).toBe(1 - GOLF_HOLES[0]!.par + (4 - GOLF_HOLES[1]!.par));
    expect(golfTotal([])).toBe(0);
    expect(golfToPar([])).toBe(0);
  });
});
