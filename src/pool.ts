// Deterministic 2D billiards physics (top-down, table-LOCAL coords: x = width, z = length, origin = table centre).
// Pure + fixed-timestep so every client can re-simulate the identical outcome from a single broadcast shot event
// (cue-ball velocity) — the golden rule (no per-frame ball streaming) holds, exactly like the basketball arc + coaster.
// The VISUAL table (render/scene.ts buildPoolTable) is sized from the same constants so geometry ↔ physics agree.

export const POOL_TABLE_S = 2.75;                 // table footprint scale (keep === Scene.POOL.S)
export const POOL_HX = (1.5 * POOL_TABLE_S) / 2;  // table half-width  (x)  ≈ 2.06
export const POOL_HZ = (2.8 * POOL_TABLE_S) / 2;  // table half-length (z)  ≈ 3.85
export const POOL_BALL_R = 0.15;                  // ball radius
export const POOL_CUSHION = 0.45;                 // ball-centre bounce inset from the rail line (cushion + ball radius)
export const POOL_PLAY_HX = POOL_HX - POOL_CUSHION;
export const POOL_PLAY_HZ = POOL_HZ - POOL_CUSHION;
export const POOL_POCKET_R = 0.42;                // capture radius around each pocket
export const POOL_CIRCLE_R = 8.5;                 // play/spectate circle around a table (walk room + spectators)
export const POOL_RELAY_R = 17;                   // server relay radius for shots/sync (≈2·circle, so any in-circle member is reached)
/** 6 pockets: 4 corners + 2 mid-long-side, in table-local coords. */
export const POOL_POCKETS: readonly [number, number][] = [
  [-POOL_HX, -POOL_HZ], [POOL_HX, -POOL_HZ], [-POOL_HX, POOL_HZ], [POOL_HX, POOL_HZ], [-POOL_HX, 0], [POOL_HX, 0],
];

// ---- 8-ball game rules (pure) -------------------------------------------------------------------------------------
// Teams: 0 = Blue (breaks first), 1 = Orange. Object balls: solids 1–7, the 8, stripes 9–15. cue = id 0.
export type PoolGroup = "solid" | "stripe";
export type PoolPhase = "lobby" | "open" | "playing" | "over"; // lobby = waiting for a balanced 2v2/1v1 (no shooting yet)
export interface PoolGame { turn: 0 | 1; groups: [PoolGroup | null, PoolGroup | null]; phase: PoolPhase; winner: 0 | 1 | null; foul: boolean; message: string; }
export const isSolid = (id: number): boolean => id >= 1 && id <= 7;
export const isStripe = (id: number): boolean => id >= 9 && id <= 15;
export const isObjectBall = (id: number): boolean => isSolid(id) || isStripe(id);
const inGroup = (id: number, g: PoolGroup): boolean => (g === "solid" ? isSolid(id) : isStripe(id));
export const poolTeamName = (t: 0 | 1): string => (t === 0 ? "Blue" : "Orange");
export function newPoolGame(): PoolGame { return { turn: 0, groups: [null, null], phase: "lobby", winner: null, foul: false, message: "Waiting for teams…" }; }

/** Apply a SETTLED shot's outcome to the game (turn/groups/win/foul). `potted` = object-ball ids sunk THIS shot,
 *  `onTable` = object-ball ids still up AFTER it, `firstHit` = the first object ball the CUE touched (null = no contact).
 *  8-ball: open-table group assignment, must hit your own group first (the 8 only once your group is cleared), continue
 *  on your group, FOULS (scratch / no-contact / wrong-ball-first) pass the turn with ball-in-hand (cue respots to kitchen,
 *  done by the caller), sink the 8 legally after clearing your group to WIN (foul or early 8 = you lose). */
export function resolveShot(game: PoolGame, potted: number[], cueScratched: boolean, onTable: ReadonlySet<number>, firstHit: number | null): void {
  if (game.phase === "over") return;
  const me = game.turn, opp = (1 - me) as 0 | 1, myGroup = game.groups[me];
  const before = new Set<number>([...onTable, ...potted]); // table state BEFORE this shot
  const myGroupClearedBefore = myGroup != null && ![...before].some((id) => inGroup(id, myGroup));
  // legal first contact: open → any object but the 8; with a group → your group (or the 8 once your group is cleared)
  const legalFirst = firstHit == null ? false : myGroup == null ? firstHit !== 8 : myGroupClearedBefore ? firstHit === 8 : inGroup(firstHit, myGroup);
  const foul = cueScratched || !legalFirst;
  game.foul = foul; game.phase = "playing";
  if (potted.includes(8)) { // game-ending ball
    game.winner = myGroupClearedBefore && !foul ? me : opp;
    game.phase = "over"; game.message = `🏆 ${poolTeamName(game.winner)} wins!`;
    return;
  }
  if (myGroup == null && !foul) { // OPEN table — first legal pot sets the groups
    const s = potted.filter(isSolid).length, t = potted.filter(isStripe).length;
    if (s || t) { const g: PoolGroup = s >= t ? "solid" : "stripe"; game.groups[me] = g; game.groups[opp] = g === "solid" ? "stripe" : "solid"; }
  }
  const g = game.groups[me];
  const pottedMine = g ? potted.some((id) => inGroup(id, g)) : potted.some(isObjectBall);
  if (foul) { game.turn = opp; game.message = `Foul — ${poolTeamName(opp)} ball in hand` + (cueScratched ? " (scratch)" : firstHit == null ? " (no contact)" : " (wrong ball first)"); }
  else if (pottedMine) { game.message = `${poolTeamName(me)} continues` + (g ? ` (${g}s)` : ""); }
  else { game.turn = opp; game.message = `${poolTeamName(opp)}'s turn`; }
}

const DT = 1 / 120;        // fixed physics sub-step (determinism)
const DECEL = 0.62;        // rolling-friction deceleration (m/s²)
const REST_RAIL = 0.9;     // cushion restitution
const REST_BALL = 0.96;    // ball-ball restitution
const STOP = 0.04;         // below this speed a ball is parked (m/s)

export interface PoolBall { id: number; x: number; z: number; vx: number; vz: number; sunk: boolean; }

/** Standard rack: cue ball (id 0) in the kitchen (−z), a 15-ball triangle (ids 1–15) at the foot (+z). */
export function rackPool(): PoolBall[] {
  const sp = POOL_BALL_R * 2.06, foot = POOL_HZ * 0.5; // apex of the triangle, toward +z
  const balls: PoolBall[] = [{ id: 0, x: 0, z: -POOL_HZ * 0.5, vx: 0, vz: 0, sunk: false }];
  let id = 1;
  for (let row = 0; row < 5; row++) for (let col = 0; col <= row; col++) balls.push({ id: id++, x: (col - row / 2) * sp, z: foot + row * sp * 0.87, vx: 0, vz: 0, sunk: false });
  return balls;
}

/** True once every (non-sunk) ball has stopped — the turn can resolve. */
export function poolSettled(balls: readonly PoolBall[]): boolean {
  for (const b of balls) if (!b.sunk && b.vx * b.vx + b.vz * b.vz > STOP * STOP) return false;
  return true;
}

/** Strike the cue ball with a velocity (table-local). No-op if the table isn't settled (one shot at a time). */
export function poolStrike(balls: PoolBall[], vx: number, vz: number): boolean {
  if (!poolSettled(balls)) return false;
  const cue = balls.find((b) => b.id === 0 && !b.sunk);
  if (!cue) return false;
  cue.vx = vx; cue.vz = vz;
  return true;
}

/** Carries cross-step shot info: the first object ball the cue contacted (for foul detection). */
export interface ShotCtx { firstHit: number | null; }

/** Advance the simulation by `dt` seconds (internally fixed sub-steps). Returns the ids POTTED this call; if `ctx` is
 *  passed, records the cue's FIRST object-ball contact across the whole shot (for fouls). */
export function stepPool(balls: PoolBall[], dt: number, ctx?: ShotCtx): number[] {
  const potted: number[] = [];
  let t = Math.min(dt, 0.1); // clamp a long frame so a hitch can't explode the sim
  while (t > 1e-6) { subStep(balls, Math.min(DT, t), potted, ctx); t -= DT; }
  return potted;
}

// Pocket-MOUTH half-width: near a pocket the cushion has a GAP (so balls can actually roll in), elsewhere it bounces.
const MOUTH = POOL_POCKET_R + POOL_BALL_R;
const inMouthX = (z: number) => Math.abs(z) < MOUTH || Math.abs(Math.abs(z) - POOL_HZ) < MOUTH; // side + corner pockets on a ±x rail
const inMouthZ = (x: number) => Math.abs(Math.abs(x) - POOL_HX) < MOUTH;                          // corner pockets on a ±z rail

function subStep(balls: PoolBall[], h: number, potted: number[], ctx?: ShotCtx): void {
  for (const b of balls) {
    if (b.sunk) continue;
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > 0) { const ns = Math.max(0, sp - DECEL * h); if (ns < STOP) { b.vx = 0; b.vz = 0; } else { b.vx *= ns / sp; b.vz *= ns / sp; } }
    b.x += b.vx * h; b.z += b.vz * h;
  }
  const R2 = POOL_BALL_R * 2;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i]!; if (a.sunk) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j]!; if (b.sunk) continue;
      let dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
      if (d >= R2 || d === 0) continue;
      const nx = dx / d, nz = dz / d, overlap = (R2 - d) / 2;
      a.x -= nx * overlap; a.z -= nz * overlap; b.x += nx * overlap; b.z += nz * overlap; // separate
      const vn = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
      if (vn < 0) {
        if (ctx && ctx.firstHit == null && (a.id === 0 || b.id === 0)) ctx.firstHit = a.id === 0 ? b.id : a.id; // cue's first contact
        const jm = ((1 + REST_BALL) * vn) / 2; a.vx += jm * nx; a.vz += jm * nz; b.vx -= jm * nx; b.vz -= jm * nz; // exchange normal momentum (equal mass)
      }
    }
  }
  for (const b of balls) {
    if (b.sunk) continue;
    let captured = false;
    for (const [px, pz] of POOL_POCKETS) if (Math.hypot(b.x - px, b.z - pz) < POOL_POCKET_R) { b.sunk = true; b.vx = 0; b.vz = 0; potted.push(b.id); captured = true; break; }
    if (captured) continue;
    // cushion bounce — but OPEN at the pocket mouths (clamp to the rail line HX/HZ there so a ball can still reach the pocket)
    const bx = inMouthX(b.z) ? POOL_HX : POOL_PLAY_HX;
    if (b.x < -bx) { b.x = -bx; b.vx = Math.abs(b.vx) * REST_RAIL; } else if (b.x > bx) { b.x = bx; b.vx = -Math.abs(b.vx) * REST_RAIL; }
    const bz = inMouthZ(b.x) ? POOL_HZ : POOL_PLAY_HZ;
    if (b.z < -bz) { b.z = -bz; b.vz = Math.abs(b.vz) * REST_RAIL; } else if (b.z > bz) { b.z = bz; b.vz = -Math.abs(b.vz) * REST_RAIL; }
  }
}
