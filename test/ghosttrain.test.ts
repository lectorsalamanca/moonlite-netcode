import { describe, it, expect } from "vitest";
import {
  GHOST_CARS, GHOST_LENGTH, GHOST_PERIOD_S, GHOST_SPEED, GHOST_CAR_SPACING,
  ghostHeadArc, ghostPointAtArc, ghostCarAt, ghostCenterline,
} from "../src/ghosttrain.js";

describe("ghost train motion core", () => {
  it("builds a non-trivial closed loop, all of it underground", () => {
    expect(GHOST_LENGTH).toBeGreaterThan(50);
    expect(GHOST_PERIOD_S).toBeCloseTo(GHOST_LENGTH / GHOST_SPEED, 5);
    for (const p of ghostCenterline()) expect(p.y).toBeLessThan(0); // never pokes above the surface
  });

  it("the head marches at constant speed and wraps cleanly each lap", () => {
    expect(ghostHeadArc(0)).toBeCloseTo(0, 6);
    expect(ghostHeadArc(1)).toBeCloseTo(GHOST_SPEED, 6);
    // one full period returns to the start of the loop (wrap)
    expect(ghostHeadArc(GHOST_PERIOD_S)).toBeCloseTo(0, 4);
  });

  it("the centerline is continuous (no jumps between adjacent arc samples)", () => {
    let prev = ghostPointAtArc(0);
    for (let s = 1; s <= GHOST_LENGTH; s += 1) {
      const p = ghostPointAtArc(s);
      expect(Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z)).toBeLessThan(3); // ~1m steps stay small
      prev = p;
    }
  });

  it("the cars trail the head by the fixed spacing and stay distinct", () => {
    const t = 7.3;
    const head = ghostCarAt(t, 0);
    for (let i = 1; i < GHOST_CARS; i++) {
      const car = ghostCarAt(t, i);
      // each car is roughly GHOST_CAR_SPACING of track behind — chord ≤ arc, so within a small tolerance
      const chord = Math.hypot(car.x - head.x, car.y - head.y, car.z - head.z);
      expect(chord).toBeGreaterThan(0.2);
      expect(chord).toBeLessThan(i * GHOST_CAR_SPACING + 1);
    }
  });
});
