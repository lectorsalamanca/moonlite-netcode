import { describe, it, expect } from "vitest";
import {
  newWhack, whackOp, whackTicks, wkScheduled, wkMoleAt, wkGameTime,
  WK_GAME_TICKS, WK_HOLES, WK_WINDOW, WK_RISE, WK_FALL, WK_SQUASH,
  WK_START, WK_HIT, WK_END, WK_EV_OVER, WK_NORMAL, WK_GOLD, WK_BOMB, WK_POINTS,
  encodeWhack, decodeWhack, encodeWhackRelay, decodeWhackRelay,
  encodeWhackSync, decodeWhackSync, encodeWhackSyncRelay, decodeWhackSyncRelay,
  type WhackState,
} from "../src/index.js";

const SEED = 123456;
const drain = (s: WhackState): number[] => { const e = [...s.events]; s.events.length = 0; return e; };

/** First game-time tick ≥ from where `hole` is fully UP (phase 2), or −1. */
function findUp(seed: number, hole: number, from = 0, type?: number): number {
  for (let t = from; t < WK_GAME_TICKS; t++) {
    const m = wkMoleAt(seed, hole, t, 0);
    if (m.phase === 2 && (type === undefined || m.type === type)) return t;
  }
  return -1;
}

describe("whack schedule (pure function of seed+hole+tick)", () => {
  it("is deterministic and stays inside its window", () => {
    for (let hole = 0; hole < WK_HOLES; hole++) {
      for (let w = 0; w < 20; w++) {
        const a = wkScheduled(SEED, hole, w * WK_WINDOW + 10);
        const b = wkScheduled(SEED, hole, w * WK_WINDOW + 10);
        expect(a).toEqual(b);
        if (a) {
          expect(a.start).toBeGreaterThanOrEqual(w * WK_WINDOW);
          expect(a.start + WK_RISE + a.up + WK_FALL).toBeLessThanOrEqual((w + 1) * WK_WINDOW);
        }
      }
    }
  });
  it("spawns a healthy mix of moles over a game (incl. gold + bombs later on)", () => {
    let n = 0, gold = 0, bomb = 0;
    for (let hole = 0; hole < WK_HOLES; hole++) for (let w = 0; w * WK_WINDOW < WK_GAME_TICKS; w++) {
      const m = wkScheduled(SEED, hole, w * WK_WINDOW);
      if (m) { n++; if (m.type === WK_GOLD) gold++; if (m.type === WK_BOMB) bomb++; }
    }
    expect(n).toBeGreaterThan(60);        // enough action for a 60s game
    expect(gold).toBeGreaterThan(0);
    expect(bomb).toBeGreaterThan(0);
    expect(n - gold - bomb).toBeGreaterThan(gold + bomb); // normals dominate
  });
  it("no mole exists outside the game clock", () => {
    expect(wkMoleAt(SEED, 0, -5, 0).phase).toBe(0);
    expect(wkMoleAt(SEED, 0, WK_GAME_TICKS + 5, 0).phase).toBe(0);
  });
});

describe("whack game flow", () => {
  it("START arms a fresh game; hitting an up mole scores; the squash shows then clears", () => {
    const s = newWhack();
    whackOp(s, WK_START, SEED);
    const t = findUp(SEED, 4, 0, WK_NORMAL);
    expect(t).toBeGreaterThanOrEqual(0);
    whackTicks(s, t); drain(s);
    whackOp(s, WK_HIT, 4);
    expect(s.score).toBe(WK_POINTS[WK_NORMAL]);
    expect(wkMoleAt(s.seed, 4, wkGameTime(s), s.whacked[4]!).phase).toBe(4); // squashed
    whackTicks(s, WK_SQUASH + 1);
    expect(wkMoleAt(s.seed, 4, wkGameTime(s), s.whacked[4]!).phase).toBe(0); // gone
    whackOp(s, WK_HIT, 4); // second hit on the same (dead) mole is a whiff
    expect(s.score).toBe(WK_POINTS[WK_NORMAL]);
  });
  it("a bomb subtracts (clamped at zero)", () => {
    const s = newWhack();
    whackOp(s, WK_START, SEED);
    const t = findUp(SEED, 0, 0, WK_BOMB) >= 0 ? findUp(SEED, 0, 0, WK_BOMB) : -1;
    // find ANY hole with a bomb (seed-dependent)
    let hole = 0, bt = t;
    if (bt < 0) for (hole = 1; hole < WK_HOLES; hole++) { bt = findUp(SEED, hole, 0, WK_BOMB); if (bt >= 0) break; }
    expect(bt).toBeGreaterThanOrEqual(0);
    whackTicks(s, bt);
    whackOp(s, WK_HIT, hole);
    expect(s.score).toBe(0); // 0 - 250 clamps to 0
  });
  it("a whiff scores nothing and the game ends exactly at the clock", () => {
    const s = newWhack();
    whackOp(s, WK_START, SEED);
    // find a tick where hole 8 is empty
    let t = 0; while (wkMoleAt(SEED, 8, t, 0).phase !== 0) t++;
    whackTicks(s, t); drain(s);
    whackOp(s, WK_HIT, 8);
    expect(s.score).toBe(0);
    whackTicks(s, WK_GAME_TICKS); // run past the end
    expect(s.mode).toBe(2);
    expect(drain(s)).toContain(WK_EV_OVER);
  });
  it("END resets to attract; re-sims bit-identically from the same op script", () => {
    const script: [number, number, number][] = [[0, WK_START, SEED], [200, WK_HIT, 1], [500, WK_HIT, 4], [900, WK_HIT, 7], [1500, WK_HIT, 2]];
    const run = (): WhackState => {
      const s = newWhack();
      let at = 0;
      for (const [tick, kind, arg] of script) { whackTicks(s, tick - at); at = tick; whackOp(s, kind, arg); }
      whackTicks(s, 2400);
      return s;
    };
    const a = run(), b = run();
    expect(a.score).toBe(b.score);
    expect(a.whacked).toEqual(b.whacked);
    expect(a.tick).toBe(b.tick);
    whackOp(a, WK_END, 0);
    expect(a.mode).toBe(0); expect(a.tick).toBe(b.tick);
  });
});

describe("whack protocol", () => {
  it("round-trips an input op (plain + relay)", () => {
    const op = { kind: WK_HIT, tick: 424242, arg: 7 };
    expect(decodeWhack(encodeWhack(op))).toEqual(op);
    expect(decodeWhackRelay(encodeWhackRelay(9, op))).toEqual({ id: 9, ...op });
  });
  it("round-trips a sync snapshot (plain + relay)", () => {
    const s = { tick: 99999, mode: 1, seed: 0xabcdef, startTick: 1234, score: 4550, whacked: [0, 12, 0, 340, 0, 0, 77, 0, 3599] };
    expect(decodeWhackSync(encodeWhackSync(s))).toEqual(s);
    expect(decodeWhackSyncRelay(encodeWhackSyncRelay(3, s))).toEqual({ id: 3, ...s });
  });
});
