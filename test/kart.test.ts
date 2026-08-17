import { describe, it, expect } from "vitest";
import {
  KART_SAMPLES, KART_TRACK_LEN, KART_HALF_W, KART_BODY_R, KART_CTRL, KART_DEPOT, KART_MAXV, KART_MAXV_BOOST,
  kartNearest, kartPointAt, kartCpOf, kartGridSlots, kartStep,
  coasterCenterline,
  encodeKart, decodeKart, encodeKartRelay, decodeKartRelay,
  encodeKartEvt, decodeKartEvt, encodeKartEvtRelay, decodeKartEvtRelay,
  KART_RACE_START, KART_FINISH,
  type KartBody,
} from "../src/index.js";

describe("kart track geometry", () => {
  it("is a closed loop inside the empty pocket (x 46-132, z 78-132; hairpin stays ~35m off the swing)", () => {
    expect(KART_SAMPLES.length).toBeGreaterThan(80);
    expect(KART_TRACK_LEN).toBeGreaterThan(120);
    for (const p of KART_SAMPLES) {
      expect(p.x).toBeGreaterThan(46); expect(p.x).toBeLessThan(132);
      expect(p.z).toBeGreaterThan(78); expect(p.z).toBeLessThan(132);
      expect(Math.hypot(p.x - 0, p.z - 100)).toBeGreaterThan(33); // clear of the swing ride's ground footprint
    }
  });
  it("keeps every centreline point clear of the COASTER at ground level", () => {
    // the coaster is elevated in this region (measured y 15-28), but its support columns drop
    // straight down from the track — so demand horizontal clearance from the centerline projection
    // wherever the coaster is low enough to have nearby columns matter (y < 45).
    const line = coasterCenterline(900);
    for (const p of KART_SAMPLES) {
      for (const c of line) {
        if (c.y > 45) continue;
        const d = Math.hypot(c.x - p.x, c.z - p.z);
        expect(d).toBeGreaterThan(KART_HALF_W + 1.5); // track edge + a column's girth
      }
    }
  });
  it("kartNearest is ~zero on the line and grows off it; kartPointAt inverts s", () => {
    for (let i = 0; i < KART_SAMPLES.length; i += 7) {
      const p = KART_SAMPLES[i]!;
      expect(kartNearest(p.x, p.z).d).toBeLessThan(0.15);
      const q = kartPointAt(p.s);
      expect(Math.hypot(q.x - p.x, q.z - p.z)).toBeLessThan(0.6);
    }
    const p0 = KART_SAMPLES[0]!;
    expect(kartNearest(p0.x + 10, p0.z).d).toBeGreaterThan(3);
  });
  it("checkpoints are the four quarters in driving order", () => {
    expect(kartCpOf(1)).toBe(0);
    expect(kartCpOf(KART_TRACK_LEN * 0.3)).toBe(1);
    expect(kartCpOf(KART_TRACK_LEN * 0.55)).toBe(2);
    expect(kartCpOf(KART_TRACK_LEN * 0.8)).toBe(3);
  });
  it("grid slots + depot karts sit ON/next to the course sensibly", () => {
    for (const g of kartGridSlots()) expect(kartNearest(g.x, g.z).d).toBeLessThan(KART_HALF_W); // on the ribbon
    for (const d of KART_DEPOT) {
      expect(kartNearest(d.x, d.z).d).toBeGreaterThan(KART_HALF_W); // parked OFF the ribbon
      expect(kartNearest(d.x, d.z).d).toBeLessThan(12);             // but close to it
    }
  });
});

describe("kart handling (arcade physics)", () => {
  const spawn = (): KartBody => {
    const p = kartPointAt(2);
    return { x: p.x, z: p.z, heading: Math.atan2(p.hx, p.hz), vx: 0, vz: 0 };
  };
  it("accelerates briskly and never past top speed (measured before the first corner)", () => {
    const k = spawn();
    let v = 0;
    for (let i = 0; i < 60; i++) { v = kartStep(k, { throttle: 1, steer: 0, drift: false }, 1 / 60); expect(v).toBeLessThanOrEqual(KART_MAXV + 0.01); }
    expect(v).toBeGreaterThan(7); // ~1 s of throttle on the straight
  });
  it("turbo pushes past the normal cap (and never past the boost cap)", () => {
    const k = spawn();
    for (let i = 0; i < 240; i++) kartStep(k, { throttle: 1, steer: 0, drift: false }, 1 / 60);
    let vmax = 0;
    const auto = (): void => { // auto-steer so the wall doesn't eat the boost
      const near = kartNearest(k.x, k.z);
      const ahead = kartPointAt(near.s + 5);
      let da = Math.atan2(ahead.x - k.x, ahead.z - k.z) - k.heading;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      vmax = Math.max(vmax, kartStep(k, { throttle: 1, steer: Math.max(-1, Math.min(1, da * 2)), drift: false, boost: true }, 1 / 60));
    };
    for (let i = 0; i < 150; i++) auto();
    expect(vmax).toBeGreaterThan(KART_MAXV + 2);
    expect(vmax).toBeLessThanOrEqual(KART_MAXV_BOOST + 1.5); // cap clamps the nose component; corners add a little lateral slip
  });
  it("braking kills the speed (then S becomes reverse, capped)", () => {
    const k = spawn();
    for (let i = 0; i < 90; i++) kartStep(k, { throttle: 1, steer: 0, drift: false }, 1 / 60);
    let vmin = 99, v = 99;
    for (let i = 0; i < 240; i++) { v = kartStep(k, { throttle: -1, steer: 0, drift: false }, 1 / 60); vmin = Math.min(vmin, v); }
    expect(vmin).toBeLessThan(1.0); // it came to a stop...
    expect(v).toBeLessThanOrEqual(5.01); // ...then reversed, no faster than the reverse cap
  });
  it("cannot leave the ribbon no matter how badly it is driven", () => {
    const k = spawn();
    for (let i = 0; i < 60 * 45; i++) {
      // deterministic "toddler at the wheel": full throttle, sweeping steer, occasional drift
      kartStep(k, { throttle: 1, steer: Math.sin(i / 23), drift: i % 97 < 20 }, 1 / 60);
      const d = kartNearest(k.x, k.z).d;
      expect(d).toBeLessThanOrEqual(KART_HALF_W - KART_BODY_R + 0.02);
      expect(Number.isFinite(k.vx) && Number.isFinite(k.vz)).toBe(true);
    }
  });
  it("a decent driver makes forward progress around the course (auto-steer to the line)", () => {
    const k = spawn();
    let sPrev = kartNearest(k.x, k.z).s, travelled = 0;
    for (let i = 0; i < 60 * 90 && travelled < KART_TRACK_LEN * 1.05; i++) {
      const near = kartNearest(k.x, k.z);
      const ahead = kartPointAt(near.s + 4);
      const want = Math.atan2(ahead.x - k.x, ahead.z - k.z);
      let da = want - k.heading;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      kartStep(k, { throttle: Math.abs(da) > 0.9 ? 0.35 : 1, steer: Math.max(-1, Math.min(1, da * 2.2)), drift: false }, 1 / 60);
      const s = kartNearest(k.x, k.z).s;
      let ds = s - sPrev;
      if (ds < -KART_TRACK_LEN / 2) ds += KART_TRACK_LEN; // lap wrap
      if (ds > KART_TRACK_LEN / 2) ds -= KART_TRACK_LEN;
      travelled += ds; sPrev = s;
    }
    expect(travelled).toBeGreaterThan(KART_TRACK_LEN); // completed a full lap within a minute
  });
});

describe("kart protocol", () => {
  it("round-trips kart state (plain + relay; speed quantized to 1/8)", () => {
    const s = { x: 101.5, z: 88.25, heading: 1.5, speed: 12.5, lap: 2, cp: 3, flags: 3 };
    expect(decodeKart(encodeKart(s))).toEqual(s);
    expect(decodeKartRelay(encodeKartRelay(11, s))).toEqual({ id: 11, ...s });
  });
  it("round-trips kart events (plain + relay; f64 clock survives)", () => {
    const e = { kind: KART_RACE_START, t: 171234567890.5, arg: 0 };
    expect(decodeKartEvt(encodeKartEvt(e))).toEqual(e);
    const f = { kind: KART_FINISH, t: 93250.75, arg: 3 };
    expect(decodeKartEvtRelay(encodeKartEvtRelay(4, f))).toEqual({ id: 4, ...f });
  });
});
