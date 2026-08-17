import { describe, it, expect } from "vitest";
import {
  COASTER_LENGTH, COASTER_PERIOD_S, COASTER_SEATS, COASTER_TRAIN_LEN,
  coasterHeadArc, coasterPointAtArc, coasterSeatAt, coasterCenterline,
} from "../src/coaster.js";

describe("coaster motion core", () => {
  it("builds a closed loop of sane length and a positive ride period", () => {
    expect(COASTER_LENGTH).toBeGreaterThan(800);   // a full perimeter lap of the 400m map
    expect(COASTER_LENGTH).toBeLessThan(2600);
    expect(COASTER_PERIOD_S).toBeGreaterThan(10);   // a real ride takes a good while
    expect(COASTER_PERIOD_S).toBeLessThan(180);
    expect(COASTER_SEATS).toBe(8);
  });

  it("the head advances monotonically and wraps the whole loop over one period", () => {
    let prev = -1;
    for (let k = 0; k <= 50; k++) {
      const a = coasterHeadArc((COASTER_PERIOD_S * k) / 50);
      expect(a).toBeGreaterThanOrEqual(prev - 1e-6); // never goes backwards
      prev = a;
    }
    expect(coasterHeadArc(0)).toBeCloseTo(0, 3);                         // at rest the head sits at the station
    expect(coasterHeadArc(COASTER_PERIOD_S)).toBeCloseTo(COASTER_LENGTH, 0); // one full loop by the end
  });

  it("the train follows the track: seats are spaced and on the centerline", () => {
    const a = coasterSeatAt(COASTER_PERIOD_S * 0.4, 0);
    const b = coasterSeatAt(COASTER_PERIOD_S * 0.4, 1);
    const gap = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    expect(gap).toBeGreaterThan(1.5); // adjacent seats are spaced along the track (~3m, less on tight turns)
    expect(gap).toBeLessThan(4.5);
    expect(COASTER_TRAIN_LEN).toBeCloseTo((COASTER_SEATS - 1) * 3.0, 5);
  });

  it("is slow over the high peaks and fast through the low valleys (energy model)", () => {
    // sample instantaneous head speed across the loop; correlate with height
    const cl = coasterCenterline();
    let hi = -Infinity, lo = Infinity, hiY = 0, loY = 0;
    const dt = 0.25;
    for (let t = COASTER_PERIOD_S * 0.25; t < COASTER_PERIOD_S * 0.95; t += dt) {
      const p0 = coasterPointAtArc(coasterHeadArc(t));
      const p1 = coasterPointAtArc(coasterHeadArc(t + dt));
      const v = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z) / dt;
      if (v > hi) { hi = v; hiY = (p0.y + p1.y) / 2; }
      if (v < lo) { lo = v; loY = (p0.y + p1.y) / 2; }
    }
    expect(hi).toBeGreaterThan(lo);     // there IS a speed range
    expect(hiY).toBeLessThan(loY);      // fastest point is lower than the slowest point
  });

  it("centerline points carry a unit tangent", () => {
    for (const p of coasterCenterline().slice(0, 30)) {
      expect(Math.hypot(p.tx, p.ty, p.tz)).toBeCloseTo(1, 3);
    }
  });
});
