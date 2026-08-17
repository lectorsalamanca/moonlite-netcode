import { describe, it, expect } from "vitest";
import { rackPool, stepPool, poolStrike, poolSettled, POOL_HX, POOL_HZ, POOL_PLAY_HX, POOL_BALL_R, newPoolGame, resolveShot, type PoolBall } from "../src/pool.js";

function settle(balls: PoolBall[], maxS = 30): number {
  let t = 0; for (; t < maxS; t += 1 / 60) { stepPool(balls, 1 / 60); if (poolSettled(balls)) break; }
  return t;
}

describe("pool physics", () => {
  it("racks the cue ball (id 0) apart from the 15-ball triangle", () => {
    const b = rackPool();
    expect(b.length).toBe(16);
    const cue = b.find((x) => x.id === 0)!;
    expect(cue.z).toBeLessThan(0); // kitchen end
    expect(b.filter((x) => x.id >= 1 && x.id <= 15).length).toBe(15);
    expect(b.every((x) => !x.sunk)).toBe(true);
  });

  it("a struck ball eventually stops (friction)", () => {
    const b = rackPool();
    expect(poolStrike(b, 0, 6)).toBe(true);
    const t = settle(b);
    expect(t).toBeLessThan(30);
    expect(poolSettled(b)).toBe(true);
  });

  it("won't accept a new strike while balls are moving", () => {
    const b = rackPool();
    poolStrike(b, 0, 6);
    stepPool(b, 1 / 60);
    expect(poolStrike(b, 3, 0)).toBe(false); // still settling
  });

  it("keeps every ball inside the cushions (bounces, never escapes)", () => {
    const b = rackPool();
    poolStrike(b, 5, 9); // hard diagonal break
    settle(b);
    for (const x of b) if (!x.sunk) {
      expect(Math.abs(x.x)).toBeLessThanOrEqual(POOL_PLAY_HX + 1e-6);
      expect(Math.abs(x.x)).toBeLessThanOrEqual(POOL_HX);
      expect(Math.abs(x.z)).toBeLessThanOrEqual(POOL_HZ);
    }
  });

  it("pots a ball rolled straight at a corner pocket", () => {
    const b: PoolBall[] = [{ id: 0, x: POOL_HX - 0.6, z: POOL_HZ - 0.6, vx: 1.5, vz: 1.5, sunk: false }];
    const potted: number[] = [];
    for (let t = 0; t < 5 && !poolSettled(b); t += 1 / 60) potted.push(...stepPool(b, 1 / 60));
    expect(potted).toContain(0);
    expect(b[0]!.sunk).toBe(true);
  });

  it("is deterministic — same rack + same strike → identical end state", () => {
    const run = () => { const b = rackPool(); poolStrike(b, 2.3, 7.1); settle(b); return b.map((x) => [x.x, x.z, x.sunk] as const); };
    expect(run()).toEqual(run());
  });

  it("8-ball: open table assigns groups on the first pot, potter keeps the turn", () => {
    const g = newPoolGame(); // Blue (0) to break
    resolveShot(g, [3], false, new Set([1, 2, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]), 3);
    expect(g.groups[0]).toBe("solid"); expect(g.groups[1]).toBe("stripe");
    expect(g.turn).toBe(0); // potted own group → continues
  });

  it("8-ball: potting nothing (a clean miss) passes the turn", () => {
    const g = newPoolGame();
    resolveShot(g, [], false, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]), 1);
    expect(g.turn).toBe(1); expect(g.foul).toBe(false);
  });

  it("8-ball: a scratch passes the turn (with the foul flag)", () => {
    const g = newPoolGame(); g.groups = ["solid", "stripe"];
    resolveShot(g, [2], true, new Set([1, 3, 4, 5, 6, 7]), 2);
    expect(g.turn).toBe(1); expect(g.foul).toBe(true); // even though a solid dropped, the scratch hands over
  });

  it("8-ball: FOULS — wrong-ball-first and no-contact both hand over the turn", () => {
    const wrong = newPoolGame(); wrong.groups = ["solid", "stripe"]; wrong.turn = 0; // I'm solids
    resolveShot(wrong, [], false, new Set([1, 2, 9, 10]), 9); // hit a stripe first
    expect(wrong.foul).toBe(true); expect(wrong.turn).toBe(1);
    const none = newPoolGame(); none.groups = ["solid", "stripe"]; none.turn = 0;
    resolveShot(none, [], false, new Set([1, 2, 9, 10]), null); // whiffed
    expect(none.foul).toBe(true); expect(none.turn).toBe(1);
  });

  it("8-ball: sinking the 8 after clearing your group WINS; early 8 LOSES", () => {
    const win = newPoolGame(); win.groups = ["solid", "stripe"]; win.turn = 0;
    resolveShot(win, [8], false, new Set([9, 10, 11]), 8); // all solids already gone, hit the 8
    expect(win.phase).toBe("over"); expect(win.winner).toBe(0);
    const lose = newPoolGame(); lose.groups = ["solid", "stripe"]; lose.turn = 0;
    resolveShot(lose, [8], false, new Set([3, 4, 9, 10]), 3); // solids 3,4 still up → premature 8
    expect(lose.winner).toBe(1);
  });

  it("conserves momentum into the rack (a head-on break scatters the pack)", () => {
    const b = rackPool();
    const before = b.filter((x) => x.id >= 1).map((x) => ({ ...x }));
    poolStrike(b, 0, 8);
    settle(b);
    const moved = b.filter((x) => x.id >= 1 && !x.sunk).some((x, i) => Math.hypot(x.x - before[i]!.x, x.z - before[i]!.z) > POOL_BALL_R);
    expect(moved).toBe(true);
  });
});
