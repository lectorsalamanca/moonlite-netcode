import { describe, it, expect } from "vitest";
import {
  SWING_SEATS, SWING_PERIOD_S, SWING_BASE_CANOPY_Y, SWING_LIFT, SWING_CHAIN_LEN, SWING_TOP_RADIUS,
  swingSeatAt, swingCanopyAngle, swingCanopyY,
} from "../src/swingride.js";

describe("swing ride motion core", () => {
  it("hangs FULLY VERTICAL and PARKED LOW at rest (t=0) and again when the ride ends", () => {
    for (const t of [0, SWING_PERIOD_S]) {
      expect(swingCanopyY(t)).toBeCloseTo(SWING_BASE_CANOPY_Y, 3); // tower fully retracted (parked) at the ends
      for (let i = 0; i < SWING_SEATS; i++) {
        const s = swingSeatAt(t, i);
        const r = Math.hypot(s.x, s.z); // horizontal distance from the tower axis
        expect(r).toBeCloseTo(SWING_TOP_RADIUS, 3);          // straight down from the rim anchor
        expect(s.y).toBeCloseTo(SWING_BASE_CANOPY_Y - SWING_CHAIN_LEN, 3);
      }
    }
    expect(swingCanopyAngle(0)).toBeCloseTo(0, 6);
  });

  it("TELESCOPES the tower UP and swings the chairs OUTWARD as it spins up (mid-ride)", () => {
    const restSeat = swingSeatAt(0, 0);
    const rest = Math.hypot(restSeat.x, restSeat.z);
    const mid = swingSeatAt(SWING_PERIOD_S / 2, 0);
    const midR = Math.hypot(mid.x, mid.z);
    expect(swingCanopyY(SWING_PERIOD_S / 2)).toBeCloseTo(SWING_BASE_CANOPY_Y + SWING_LIFT, 3); // canopy fully lifted at peak
    expect(midR).toBeGreaterThan(rest + 1);               // flung outward past the rim
    expect(mid.y).toBeGreaterThan(restSeat.y + SWING_LIFT * 0.5); // riders climb high (tower lift + chain angle)
    expect(mid.y).toBeLessThan(swingCanopyY(SWING_PERIOD_S / 2)); // but still below the (lifted) canopy
  });

  it("ends at the EXACT start angle (whole revolutions) so there's no teleport when the ride resets", () => {
    // every seat must finish where it began — else clearing startedAt snaps riders ~31m back to their boarding spot
    for (let i = 0; i < SWING_SEATS; i++) {
      const a = swingSeatAt(0, i), b = swingSeatAt(SWING_PERIOD_S, i);
      expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeLessThan(0.05);
    }
    const r = swingCanopyAngle(SWING_PERIOD_S) % (2 * Math.PI);
    expect(Math.min(r, 2 * Math.PI - r)).toBeLessThan(0.05); // whole turns (near a multiple of 2π either side)
  });

  it("the canopy spins monotonically over the ride and the seats stay spaced around it", () => {
    let prev = -1;
    for (let k = 0; k <= 40; k++) { const a = swingCanopyAngle((SWING_PERIOD_S * k) / 40); expect(a).toBeGreaterThanOrEqual(prev - 1e-6); prev = a; }
    const a = swingSeatAt(SWING_PERIOD_S / 2, 0), b = swingSeatAt(SWING_PERIOD_S / 2, 1);
    expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(0.5); // adjacent chairs are distinct
  });
});
