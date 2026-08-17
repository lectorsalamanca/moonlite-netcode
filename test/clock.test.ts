import { describe, it, expect } from "vitest";
import { ClockSync, quantizeAngle, dequantizeAngle, quantizePos, dequantizePos, WORLD_HALF } from "../src/index.js";

describe("ClockSync", () => {
  it("is not ready before any sample", () => {
    expect(new ClockSync().ready).toBe(false);
  });

  it("estimates offset for a symmetric round trip", () => {
    const c = new ClockSync();
    // local t0=1000, server replied at 5000, received t1=1100 -> rtt 100,
    // server emitted ~ at local 1050, so offset ~= 5000 - 1050 = 3950
    c.addSample(1000, 5000, 1100);
    expect(c.ready).toBe(true);
    expect(c.offset).toBeCloseTo(3950, 0);
    expect(c.now(2000)).toBeCloseTo(5950, 0);
  });

  it("keeps the lowest-RTT sample as the authoritative offset", () => {
    const c = new ClockSync();
    c.addSample(0, 1000, 200); // rtt 200, offset = 1000 - 100 = 900
    const noisyOffset = c.offset;
    c.addSample(0, 1000, 20); // rtt 20 (cleaner), offset = 1000 - 10 = 990
    expect(c.bestRtt).toBe(20);
    expect(c.offset).toBeCloseTo(990, 0);
    expect(c.offset).not.toBe(noisyOffset);
  });
});

describe("quantization", () => {
  it("position round-trips within one step", () => {
    const eps = (WORLD_HALF / 32767) * 1.01;
    for (const v of [0, 1.234, -88.8, WORLD_HALF, -WORLD_HALF]) {
      expect(Math.abs(dequantizePos(quantizePos(v)) - v)).toBeLessThan(eps);
    }
  });

  it("angle wraps and round-trips", () => {
    const a = dequantizeAngle(quantizeAngle(1.5));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(Math.PI * 2 + 0.05);
    expect(Math.abs(a - 1.5)).toBeLessThan(0.05);
  });
});
