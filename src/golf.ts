// Mini-golf physics + 9-hole scoring (pure). Hole-LOCAL coords centred on the green: x = lateral (± toward the side
// walls), z = down-green (tee at +z, cup at −z). Like bowling this game is one-shooter-authoritative: a putt is fully
// determined by (ball position, angle, power) on a known hole, the sim is deterministic, so near clients re-sim the
// same roll and the putter broadcasts the authoritative scorecard after the ball settles. The hole LAYOUTS (par +
// obstacles) live HERE as data and the visual course (render/scene.ts buildGolf) is built FROM them, so the physics
// and the geometry can never drift apart.

export const GOLF_GW = 4.6;                    // green width (x) — matches the visual putting surface
export const GOLF_GD = 9.4;                    // green depth (z)
export const GOLF_BALL_R = 0.08;
export const GOLF_CUP_R = 0.26;                // capture radius (the visual cup decal is 0.32)
export const GOLF_CUP_MAXV = 2.6;              // arriving faster than this rolls straight over the cup
export const GOLF_TEE_Z = GOLF_GD / 2 - 1.1;   // tee spot (+z end), on the green's centreline
export const GOLF_CUP_Z = -GOLF_GD / 2 + 1.3;  // cup spot (−z end)
export const GOLF_HOLE_MAX = 6;                // stroke cap per hole (auto-pickup ⇒ scored as 6)
export const GOLF_RELAY_R = 75;                // server relay radius — covers opposite corners of the 54×46 course

// ---- match modes (same wire contract shape as bowling) -------------------------------------------------------------
export type GolfMode = "solo" | "ffa";

export interface GolfRect { x: number; z: number; hx: number; hz: number; } // raised bumper (hard AABB bounce)
export interface GolfDisc { x: number; z: number; r: number; }              // sand / mound / gate post / crater ring
export interface GolfHole {
  par: number;
  sands: GolfDisc[];    // high-friction patches
  mounds: GolfDisc[];   // cone hills — constant outward slope acceleration while on them
  bumpers: GolfRect[];  // hard bounce
  posts: GolfDisc[];    // round bounce (the putt-through gate's uprights)
  ring: GolfDisc | null; // crater finale — a circular outer wall the ball bounces off (pass around the sides)
}

/** The 9 Lunar Links holes, difficulty ramping 1→9. Coordinates are hole-local (green centre = origin). */
export const GOLF_HOLES: GolfHole[] = [
  { par: 2, sands: [], mounds: [], bumpers: [], posts: [], ring: null },                                                           // 1 flat
  { par: 2, sands: [{ x: 0.7, z: 0.5, r: 1.1 }], mounds: [], bumpers: [], posts: [], ring: null },                                 // 2 sand
  { par: 3, sands: [{ x: 1.0, z: -1.5, r: 0.9 }], mounds: [], bumpers: [{ x: -0.4, z: 1.0, hx: 1.3, hz: 0.25 }], posts: [], ring: null }, // 3 dogleg
  { par: 3, sands: [], mounds: [{ x: 0, z: 0, r: 1.5 }], bumpers: [], posts: [], ring: null },                                     // 4 hill
  { par: 3, sands: [{ x: -1.0, z: 1.2, r: 0.9 }, { x: 1.0, z: -1.2, r: 0.9 }], mounds: [], bumpers: [], posts: [], ring: null },   // 5 twin-sand chicane
  { par: 3, sands: [], mounds: [], bumpers: [], posts: [{ x: -0.95, z: 0, r: 0.12 }, { x: 0.95, z: 0, r: 0.12 }], ring: null },    // 6 neon gate
  { par: 4, sands: [], mounds: [], bumpers: [{ x: -0.5, z: 1.4, hx: 1.2, hz: 0.25 }, { x: 0.5, z: -1.4, hx: 1.2, hz: 0.25 }], posts: [], ring: null }, // 7 S-curve
  { par: 4, sands: [{ x: 0, z: -1.8, r: 1.0 }], mounds: [{ x: 0, z: 1.6, r: 1.2 }], bumpers: [], posts: [], ring: null },          // 8 hill + sand
  { par: 4, sands: [], mounds: [], bumpers: [], posts: [], ring: { x: 0, z: 0, r: 1.3 } },                                         // 9 crater finale
];
export const GOLF_PAR_TOTAL = GOLF_HOLES.reduce((s, h) => s + h.par, 0); // 28

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---- sim constants ------------------------------------------------------------------------------------------------
const DT = 1 / 120;            // fixed physics sub-step
const FRICTION = 0.55;         // turf rolling friction (m/s²) — a firm putt crosses the whole green
const SAND_FRICTION = 3.2;     // in a sand patch the ball dies fast
const MOUND_K = 2.6;           // constant outward slope acceleration while on a mound (> FRICTION ⇒ always rolls off)
const REST = 0.72;             // restitution off walls / bumpers / posts / the crater ring
const STOP = 0.08;             // below this speed the ball is at rest
const RING_TUBE = 0.16;        // crater ring tube radius (matches the visual torus)
const MIN_V = 1.0, MAX_V = 6.5; // putt speed range from power 0..1

export interface GolfBall { x: number; z: number; vx: number; vz: number; done: boolean; sunk: boolean; }

/** A fresh ball at rest — at the tee by default, or wherever it lies (x,z). */
export function newGolfBall(x = 0, z = GOLF_TEE_Z): GolfBall {
  return { x, z, vx: 0, vz: 0, done: false, sunk: false };
}

/** Strike the ball: `angle` = absolute direction in the local (x,z) plane, `power` 0..1 → speed. */
export function golfPutt(b: GolfBall, angle: number, power: number): void {
  const v = MIN_V + clamp(power, 0, 1) * (MAX_V - MIN_V);
  b.vx = v * Math.cos(angle); b.vz = v * Math.sin(angle); b.done = false; b.sunk = false;
}

/** Advance the ball by `dt` seconds on the given hole (fixed sub-steps; a long frame is clamped). */
export function stepGolf(h: GolfHole, b: GolfBall, dt: number): void {
  let t = Math.min(dt, 0.1);
  while (t > 1e-6 && !b.done) { subStep(h, b, Math.min(DT, t)); t -= DT; }
}

function subStep(h: GolfHole, b: GolfBall, s: number): void {
  // slope: constant outward push while on a mound (except at the very apex, where it just stalls)
  for (const m of h.mounds) {
    const dx = b.x - m.x, dz = b.z - m.z, d = Math.hypot(dx, dz);
    if (d > 0.02 && d < m.r) { b.vx += (dx / d) * MOUND_K * s; b.vz += (dz / d) * MOUND_K * s; }
  }
  // friction (sand overrides turf)
  let mu = FRICTION;
  for (const sd of h.sands) if (Math.hypot(b.x - sd.x, b.z - sd.z) < sd.r) { mu = SAND_FRICTION; break; }
  const sp = Math.hypot(b.vx, b.vz);
  if (sp > 0) {
    const ns = Math.max(0, sp - mu * s);
    if (ns <= STOP) { b.vx = 0; b.vz = 0; } else { const f = ns / sp; b.vx *= f; b.vz *= f; }
  }
  b.x += b.vx * s; b.z += b.vz * s;

  // green border walls
  const wx = GOLF_GW / 2 - GOLF_BALL_R, wz = GOLF_GD / 2 - GOLF_BALL_R;
  if (b.x > wx) { b.x = wx; if (b.vx > 0) b.vx = -b.vx * REST; } else if (b.x < -wx) { b.x = -wx; if (b.vx < 0) b.vx = -b.vx * REST; }
  if (b.z > wz) { b.z = wz; if (b.vz > 0) b.vz = -b.vz * REST; } else if (b.z < -wz) { b.z = -wz; if (b.vz < 0) b.vz = -b.vz * REST; }

  // bumpers: push out along the shallower axis, reflect that component
  for (const r of h.bumpers) {
    const dx = b.x - r.x, dz = b.z - r.z, px = r.hx + GOLF_BALL_R - Math.abs(dx), pz = r.hz + GOLF_BALL_R - Math.abs(dz);
    if (px <= 0 || pz <= 0) continue;
    if (px < pz) { b.x = r.x + Math.sign(dx || 1) * (r.hx + GOLF_BALL_R); if (b.vx * Math.sign(dx || 1) < 0) b.vx = -b.vx * REST; }
    else { b.z = r.z + Math.sign(dz || 1) * (r.hz + GOLF_BALL_R); if (b.vz * Math.sign(dz || 1) < 0) b.vz = -b.vz * REST; }
  }
  // round obstacles: gate posts (bounce OFF) + the crater ring (bounce off its OUTSIDE — the pit is sealed)
  const round = (cx: number, cz: number, rr: number): void => {
    const dx = b.x - cx, dz = b.z - cz, d = Math.hypot(dx, dz);
    if (d >= rr || d === 0) return;
    const nx = dx / d, nz = dz / d;
    b.x = cx + nx * rr; b.z = cz + nz * rr;
    const vn = b.vx * nx + b.vz * nz;
    if (vn < 0) { b.vx -= (1 + REST) * vn * nx; b.vz -= (1 + REST) * vn * nz; }
  };
  for (const p of h.posts) round(p.x, p.z, p.r + GOLF_BALL_R);
  if (h.ring) round(h.ring.x, h.ring.z, h.ring.r + RING_TUBE + GOLF_BALL_R);

  // the cup: capture only at rolling speed — a scorcher skips straight over
  const cd = Math.hypot(b.x, b.z - GOLF_CUP_Z);
  if (cd < GOLF_CUP_R && Math.hypot(b.vx, b.vz) <= GOLF_CUP_MAXV) {
    b.x = 0; b.z = GOLF_CUP_Z; b.vx = 0; b.vz = 0; b.sunk = true; b.done = true; return;
  }
  if (b.vx === 0 && b.vz === 0) b.done = true;
}

/** True once the ball is at rest (or in the cup). */
export function golfSettled(b: GolfBall): boolean { return b.done; }

// ---- 9-hole scoring (pure) ----------------------------------------------------------------------------------------
// A card is a flat list of strokes per COMPLETED hole (index = hole). Lowest total wins.

/** Total strokes over the played holes. */
export function golfTotal(card: readonly number[]): number { let t = 0; for (const s of card) t += s; return t; }

/** Strokes relative to par over the played holes (negative = under par). */
export function golfToPar(card: readonly number[]): number {
  let d = 0;
  for (let i = 0; i < card.length && i < GOLF_HOLES.length; i++) d += card[i]! - GOLF_HOLES[i]!.par;
  return d;
}
