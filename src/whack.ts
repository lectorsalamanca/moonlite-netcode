// 🔨 MOON MOLES whack-a-mole — a pure, DETERMINISTIC fixed-tick sim (solo, streamed like pinball).
// The entire mole schedule is a PURE FUNCTION of (seed, hole, tick): each hole divides time into
// fixed windows and a hash of (seed, hole, window) decides whether a mole pops there, when, for how
// long, and of which type — so there is NO physics state and no RNG state to sync. A game is fully
// determined by (seed, startTick, the hit ops): near clients re-sim in lockstep from ~10-byte
// tick-stamped ops, and a late arrival needs only the small snapshot (seed + score + per-hole whack
// ticks) to be pixel-identical. Difficulty ramps inside the schedule (more, faster, trickier moles).
//
// Types: NORMAL +100 · GOLD +500 (rarer, shorter) · BOMB −250 (don't hit it!). 60-second game.

export const WK_TICK_HZ = 60;
export const WK_HOLES = 9;                 // 3×3 grid
export const WK_GAME_TICKS = 60 * WK_TICK_HZ;
export const WK_WINDOW = 90;               // per-hole schedule window (1.5 s)
export const WK_RISE = 7, WK_FALL = 7;     // pop in/out ticks
export const WK_SQUASH = 14;               // squash-flat display after a whack
export const WHACK_RELAY_R = 45;           // server relay radius around the cabinet

// op kinds (protocol streams {kind, tick, arg})
export const WK_START = 0, WK_HIT = 1, WK_END = 2;

// mole types
export const WK_NORMAL = 0, WK_GOLD = 1, WK_BOMB = 2;
export const WK_POINTS: readonly number[] = [100, 500, -250];

// packed event codes for the renderer (transient, like pinball's): hits = hole + 16·(1+type),
// whiffs = hole (mallet only), 200 = start, 201 = game over.
export const WK_EV_START = 200, WK_EV_OVER = 201;
export const wkEvHit = (hole: number, type: number): number => hole + 16 * (1 + type);
export const wkEvWhiff = (hole: number): number => hole;

function h32(x: number): number {
  x = (x ^ (x >>> 16)) >>> 0; x = Math.imul(x, 0x45d9f3b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; x = Math.imul(x, 0x45d9f3b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

export interface WhackMole {
  phase: number;   // 0 none · 1 rising · 2 up · 3 falling · 4 squashed
  prog: number;    // 0..1 within the phase (drives the pop/squash animation)
  type: number;    // WK_NORMAL / WK_GOLD / WK_BOMB
}
const NONE: WhackMole = { phase: 0, prog: 0, type: 0 };

/** The scheduled mole for `hole` at game-time `t` (ticks since WK_START), ignoring whacks.
 *  Pure: any client at any time computes the identical answer from (seed, hole, t). */
export function wkScheduled(seed: number, hole: number, t: number): { start: number; up: number; type: number } | null {
  if (t < 0 || t >= WK_GAME_TICKS) return null;
  const w = (t / WK_WINDOW) | 0;
  const r = h32((seed >>> 0) ^ Math.imul(hole + 1, 2654435761) ^ Math.imul(w + 1, 40503));
  const p = Math.min(480, 200 + w * 8);              // spawn chance ‰, ramping with progress
  if (r % 1000 >= p) return null;
  const roll = (r >>> 20) % 100;
  const type = w >= 3 && roll < 10 ? WK_GOLD : w >= 5 && roll < 24 ? WK_BOMB : WK_NORMAL;
  const up = Math.max(26, (type === WK_GOLD ? 40 : 55) - w); // shorter as the game ramps (gold shortest)
  const span = WK_RISE + up + WK_FALL;
  const off = (r >>> 10) % Math.max(1, WK_WINDOW - span);
  return { start: w * WK_WINDOW + off, up, type };
}

/** Visible mole state for `hole` at game-time `t`, honouring a whack at `whackedAt` (0 = none). */
export function wkMoleAt(seed: number, hole: number, t: number, whackedAt: number): WhackMole {
  const m = wkScheduled(seed, hole, t);
  if (!m) return NONE;
  const u = t - m.start;
  if (u < 0 || u >= WK_RISE + m.up + WK_FALL) return NONE;
  // a whack only counts against THIS window's mole and only after it spawned
  if (whackedAt > 0 && whackedAt >= m.start && whackedAt <= t) {
    const q = t - whackedAt;
    return q < WK_SQUASH ? { phase: 4, prog: q / WK_SQUASH, type: m.type } : NONE;
  }
  if (u < WK_RISE) return { phase: 1, prog: u / WK_RISE, type: m.type };
  if (u < WK_RISE + m.up) return { phase: 2, prog: (u - WK_RISE) / m.up, type: m.type };
  return { phase: 3, prog: (u - WK_RISE - m.up) / WK_FALL, type: m.type };
}

// ---- state -------------------------------------------------------------------------------------
// mode: 0 attract · 1 playing · 2 game over
export interface WhackState {
  tick: number; mode: number; seed: number; startTick: number; score: number; hits: number;
  whacked: number[];  // per hole: GAME-time tick of the whack (validated against the window by wkMoleAt)
  events: number[];   // TRANSIENT: drained by the caller (packed codes above)
}

export function newWhack(): WhackState {
  return { tick: 0, mode: 0, seed: 0, startTick: 0, score: 0, hits: 0, whacked: new Array<number>(WK_HOLES).fill(0), events: [] };
}

/** Game-time (ticks since start) — the clock every schedule lookup uses. */
export function wkGameTime(s: WhackState): number { return s.tick - s.startTick; }

export function whackOp(s: WhackState, kind: number, arg: number): void {
  switch (kind) {
    case WK_START:
      s.mode = 1; s.seed = arg >>> 0; s.startTick = s.tick; s.score = 0; s.hits = 0;
      s.whacked.fill(0); s.events.push(WK_EV_START); break;
    case WK_HIT: {
      if (s.mode !== 1) break;
      const hole = arg | 0;
      if (hole < 0 || hole >= WK_HOLES) break;
      const t = wkGameTime(s);
      const m = wkMoleAt(s.seed, hole, t, s.whacked[hole] ?? 0);
      if (m.phase === 1 || m.phase === 2) {
        s.whacked[hole] = t;
        s.score = Math.max(0, s.score + (WK_POINTS[m.type] ?? 0));
        if (m.type !== WK_BOMB) s.hits++;
        s.events.push(wkEvHit(hole, m.type));
      } else s.events.push(wkEvWhiff(hole)); // mallet thunk on empty felt — cosmetic only
      break;
    }
    case WK_END: {
      const st = newWhack(); Object.assign(s, { ...st, tick: s.tick }); break;
    }
  }
}

/** Advance n ticks (the sim itself is schedule-driven; ticking only moves the clock + ends the game). */
export function whackTicks(s: WhackState, n: number): void {
  for (let i = 0; i < n; i++) {
    s.tick++;
    if (s.mode === 1 && wkGameTime(s) >= WK_GAME_TICKS) { s.mode = 2; s.events.push(WK_EV_OVER); }
  }
}
