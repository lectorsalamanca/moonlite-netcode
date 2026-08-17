import { describe, it, expect } from "vitest";
import {
  newBowlState, bowlRack, bowlThrow, stepBowl, bowlSettled, bowlPinsDown, bowlScore, bowlTotal,
  BOWL_LANE_HALFW, type BowlState,
} from "../src/bowling.js";

/** Run a throw to completion (capped), returning the settled state. */
function roll(angle: number, power: number, spin: number, maxS = 12): BowlState {
  const s = newBowlState();
  bowlThrow(s, angle, power, spin);
  for (let t = 0; t < maxS; t += 1 / 60) { stepBowl(s, 1 / 60); if (bowlSettled(s)) break; }
  return s;
}

describe("bowling physics", () => {
  it("racks a standard 10-pin triangle (4 rows, head pin at the spot)", () => {
    const pins = bowlRack();
    expect(pins.length).toBe(10);
    expect(pins.every((p) => !p.down)).toBe(true);
    const head = pins[0]!;
    expect(head.z).toBeCloseTo(0); // head pin centred
    expect(Math.max(...pins.map((p) => p.x))).toBeGreaterThan(Math.min(...pins.map((p) => p.x))); // rows recede
  });

  it("a centred power shot reaches the pit and knocks pins down", () => {
    const s = roll(0, 0.9, 0);
    expect(s.ball.done).toBe(true);
    expect(bowlSettled(s)).toBe(true);
    const down = bowlPinsDown(s);
    expect(down).toBeGreaterThanOrEqual(4); // a solid centre hit should take a good chunk
    expect(down).toBeLessThanOrEqual(10);
  });

  it("a clean pocket shot can strike (all 10) — reachable but hard with the wide rack", () => {
    // sweep the aim/power space; a strike must exist somewhere (the pocket), proving the game stays winnable
    let best = 0;
    for (let a = -0.05; a <= 0.0501; a += 0.0015) for (const p of [0.85, 1]) best = Math.max(best, bowlPinsDown(roll(a, p, 0)));
    expect(best).toBe(10);
  });

  it("a gutter ball (extreme aim) knocks nothing down", () => {
    const s = roll(0.06, 0.9, 0); // max aim → into the gutter before the pins
    expect(s.ball.gutter).toBe(true);
    expect(bowlPinsDown(s)).toBe(0);
  });

  it("spin curves the ball laterally (a hook)", () => {
    const straight = roll(0, 0.6, 0);
    const hooked = roll(0, 0.6, 1); // +spin ⇒ +z drift
    // compare final lateral position just to be sure spin moved it; straight stays ~centred
    expect(hooked.ball.z).toBeGreaterThan(straight.ball.z + 0.1);
  });

  it("is reproducible on the same machine (same inputs → identical outcome)", () => {
    const a = roll(0.01, 0.85, 0.4), b = roll(0.01, 0.85, 0.4);
    expect(bowlPinsDown(a)).toBe(bowlPinsDown(b));
    for (let i = 0; i < a.pins.length; i++) {
      expect(a.pins[i]!.x).toBeCloseTo(b.pins[i]!.x, 9);
      expect(a.pins[i]!.z).toBeCloseTo(b.pins[i]!.z, 9);
    }
  });

  it("the ball never escapes the lane width while in play", () => {
    const s = newBowlState(); bowlThrow(s, 0.04, 0.9, 0.5);
    for (let t = 0; t < 12 && !s.ball.done; t += 1 / 60) {
      stepBowl(s, 1 / 60);
      if (!s.ball.gutter) expect(Math.abs(s.ball.z)).toBeLessThanOrEqual(BOWL_LANE_HALFW + 0.2);
    }
  });
});

describe("bowling scoring (10-frame)", () => {
  it("an all-gutter game scores 0", () => {
    expect(bowlTotal(new Array(20).fill(0))).toBe(0);
  });

  it("scores a strike as 10 + next two rolls", () => {
    expect(bowlScore([10, 3, 4])).toEqual([17, 24]); // frame1 = 10+3+4, frame2 = 3+4
  });

  it("scores a spare as 10 + next roll", () => {
    expect(bowlScore([7, 3, 4, 2])).toEqual([14, 20]); // frame1 = 10+4, frame2 = 4+2
  });

  it("a perfect game (12 strikes) is 300", () => {
    expect(bowlTotal(new Array(12).fill(10))).toBe(300);
  });

  it("handles a 10th-frame spare with a fill ball", () => {
    // nine open 4/5 frames (=9) then a 10th-frame spare 7/3 + fill 9
    const nine = ([] as number[]).concat(...Array.from({ length: 9 }, () => [4, 5]));
    const card = bowlScore([...nine, 7, 3, 9]);
    expect(card.length).toBe(10);
    expect(card[8]).toBe(81);            // 9 frames × 9
    expect(card[9]).toBe(81 + 10 + 9);   // 10th = spare + fill 9 = 19
  });

  it("does not score a frame until it is complete (live card)", () => {
    expect(bowlScore([10])).toEqual([]);       // strike with no bonus yet
    expect(bowlScore([10, 5])).toEqual([]);    // still needs the 2nd bonus roll
    expect(bowlScore([5])).toEqual([]);        // open frame, 2nd roll pending
    expect(bowlScore([5, 3])).toEqual([8]);    // now scorable
  });
});
