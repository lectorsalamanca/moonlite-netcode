/**
 * Underground GHOST TRAIN — the pure, deterministic motion core (no Three.js, no DOM), shared by the client (to lay
 * the rails + place the train) and, later, the server (to time boarding). Like the roller coaster, every car's
 * transform is a pure function of elapsed time, so all clients agree with ~zero per-frame traffic (the golden rule).
 *
 * Unlike the coaster (an energy/gravity thrill machine), the ghost train is a slow, CONSTANT-SPEED dark ride that
 * trundles a closed loop through an underground chamber of scare scenes. For the prototype it runs CONTINUOUSLY off
 * the shared transport clock (no startedAt) — `ghostHeadArc(t)` just marches the head forward at GHOST_SPEED and
 * wraps. The loop lives just below the ghost-train entrance (KORKU at world ~0,46), mostly at y∈[-6,-5].
 */

export interface GVec3 { x: number; y: number; z: number; }
export interface GRail { x: number; y: number; z: number; tx: number; ty: number; tz: number; s?: number; }

const gdist = (a: GVec3, b: GVec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// --- tunables -------------------------------------------------------------
export const GHOST_CARS = 5;          // a train of open carts
export const GHOST_CAR_SPACING = 3.2; // metres between cars along the track
export const GHOST_SPEED = 9.0;       // constant ride speed (m/s) — was 6.0; a bit brisker (the loop is long)
export const GHOST_COUNTDOWN_MS = 20_000; // first-ready -> auto-launch after this (mirrors the coaster/swing)
export const GHOST_TUBE_R = 6;        // bore radius of the tunnel (client builds the shell from this — wide for the camera)

// Arc-length markers (filled below) used by the client to anchor the deep-level descent + its "LEVEL 2" sign.
export const GHOST_MARK = { signCtrl: 9, l2FromCtrl: 11, l2ToCtrl: 18 };

/** Closed loop of control points (world space). A BIG two-level dark ride under the KORKU mouth (~z55): a long
 *  level-1 Halloween loop (y≈-10..-12), then a ramp DOWN the right side to a deeper level-2 alien loop (y≈-23.5),
 *  then a ramp back up to the station. Scenes are parked near the marked control points (see scene.ts).
 *  Depths are kept low enough that the (radius-6, centred +2.5) tunnel BORE — whose top is ~track.y+8.5 — never
 *  pokes above the y=0 surface (its shallowest top is ≈ -1.5). Lower these together to keep the level spacing. */
const GHOST_CTRL: GVec3[] = [
  // ---- LEVEL 1 — Halloween (y ≈ -10 .. -12) ----
  { x: 0, y: -10.0, z: 60 },   // 0  station (just inside the mouth)
  { x: -20, y: -10.4, z: 66 },
  { x: -38, y: -11.0, z: 80 }, // 2  pumpkins + scarecrow
  { x: -46, y: -11.6, z: 102 },
  { x: -40, y: -12.0, z: 124 },// 4  WITCH jumpscare
  { x: -20, y: -12.2, z: 140 },
  { x: 6, y: -12.2, z: 146 },  // 6  bat swarm
  { x: 32, y: -11.8, z: 138 },
  { x: 48, y: -11.2, z: 116 }, // 8  scarecrows + ghost
  // ---- RAMP DOWN (right side) — LEVEL 2 sign at 9 ----
  { x: 52, y: -13.0, z: 98 },  // 9  descent / "LEVEL 2" gateway
  { x: 46, y: -17.5, z: 86 },
  // ---- LEVEL 2 — aliens / experimental (y ≈ -23.5) ----
  { x: 30, y: -21.5, z: 82 },  // 11 (level-2 begins)
  { x: 8, y: -23.5, z: 88 },   // 12 alien pods
  { x: -16, y: -23.7, z: 102 },// 13 tesla / experimental
  { x: -24, y: -23.7, z: 124 },// 14 green goo
  { x: -6, y: -23.5, z: 142 },
  { x: 18, y: -23.0, z: 146 }, // 16 BIG ALIEN jumpscare
  { x: 36, y: -21.8, z: 130 },
  { x: 44, y: -19.0, z: 112 }, // 18 (level-2 ends)
  // ---- RAMP UP back to the station ----
  { x: 38, y: -15.0, z: 96 },
  { x: 18, y: -11.6, z: 74 },
  { x: 8, y: -10.2, z: 64 },   // 21 back toward the station (closes to 0)
];

// --- centripetal Catmull-Rom (alpha = 0.5) over the closed loop -----------
function ck(t: number, a: GVec3, b: GVec3): number { return t + Math.max(1e-4, Math.pow(gdist(a, b), 0.5)); }
function cl(a: GVec3, b: GVec3, ta: number, tb: number, t: number): GVec3 {
  const w = (tb - t) / (tb - ta), v = (t - ta) / (tb - ta);
  return { x: a.x * w + b.x * v, y: a.y * w + b.y * v, z: a.z * w + b.z * v };
}
function cpoint(p0: GVec3, p1: GVec3, p2: GVec3, p3: GVec3, t: number): GVec3 {
  const t0 = 0, t1 = ck(t0, p0, p1), t2 = ck(t1, p1, p2), t3 = ck(t2, p2, p3);
  const tt = t1 + (t2 - t1) * t;
  const a1 = cl(p0, p1, t0, t1, tt), a2 = cl(p1, p2, t1, t2, tt), a3 = cl(p2, p3, t2, t3, tt);
  const b1 = cl(a1, a2, t0, t2, tt), b2 = cl(a2, a3, t1, t3, tt);
  return cl(b1, b2, t1, t2, tt);
}

const SEG_SAMPLES = 20;
interface GSample extends GRail { s: number; }
let GHOST_LEN = 0;
const GHOST_SAMPLES: GSample[] = (() => {
  const n = GHOST_CTRL.length, pts: GVec3[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = GHOST_CTRL[(i - 1 + n) % n]!, p1 = GHOST_CTRL[i]!, p2 = GHOST_CTRL[(i + 1) % n]!, p3 = GHOST_CTRL[(i + 2) % n]!;
    for (let j = 0; j < SEG_SAMPLES; j++) pts.push(cpoint(p0, p1, p2, p3, j / SEG_SAMPLES));
  }
  const m = pts.length, out: GSample[] = [];
  let s = 0;
  for (let i = 0; i < m; i++) {
    const prev = pts[(i - 1 + m) % m]!, cur = pts[i]!, next = pts[(i + 1) % m]!;
    if (i > 0) s += gdist(pts[i - 1]!, cur);
    const tx = next.x - prev.x, ty = next.y - prev.y, tz = next.z - prev.z, tl = Math.hypot(tx, ty, tz) || 1;
    out.push({ x: cur.x, y: cur.y, z: cur.z, tx: tx / tl, ty: ty / tl, tz: tz / tl, s });
  }
  GHOST_LEN = s + gdist(pts[m - 1]!, pts[0]!);
  return out;
})();

/** Total centerline length (m). */
export const GHOST_LENGTH = GHOST_LEN;
/** Seconds for the head to crawl one full lap (continuous loop). */
export const GHOST_PERIOD_S = GHOST_LEN / GHOST_SPEED;

function glerp(a: GSample, b: GSample, f: number): GRail {
  return {
    x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f,
    tx: a.tx + (b.tx - a.tx) * f, ty: a.ty + (b.ty - a.ty) * f, tz: a.tz + (b.tz - a.tz) * f,
  };
}

/** Centerline point + unit tangent at arc length `s` (wraps the closed loop). */
export function ghostPointAtArc(s: number): GRail {
  const L = GHOST_LENGTH, m = GHOST_SAMPLES.length;
  s = ((s % L) + L) % L;
  let lo = 0, hi = m - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (GHOST_SAMPLES[mid]!.s <= s) lo = mid; else hi = mid - 1; }
  const a = GHOST_SAMPLES[lo]!, b = GHOST_SAMPLES[(lo + 1) % m]!;
  const segLen = (lo + 1 < m ? b.s - a.s : L - a.s) || 1;
  return glerp(a, b, (s - a.s) / segLen);
}

/** Arc length of the train HEAD at shared-clock time `tSec` — constant speed, wraps forever (continuous ride). */
export function ghostHeadArc(tSec: number): number {
  return ((GHOST_SPEED * tSec) % GHOST_LENGTH + GHOST_LENGTH) % GHOST_LENGTH;
}

/** World transform of car `i` (0 = front) at shared-clock time `tSec`: position + unit tangent. */
export function ghostCarAt(tSec: number, i: number): GRail {
  return ghostPointAtArc(ghostHeadArc(tSec) - i * GHOST_CAR_SPACING);
}

/** The full sampled centerline (for building rail/tie meshes). Copy — callers must not mutate. */
export function ghostCenterline(): GRail[] {
  return GHOST_SAMPLES.map((p) => ({ x: p.x, y: p.y, z: p.z, tx: p.tx, ty: p.ty, tz: p.tz, s: p.s }));
}

/** Copy of the raw control points (so the client can anchor scare scenes + the LEVEL 2 sign to named spots). */
export function ghostCtrl(): GVec3[] { return GHOST_CTRL.map((p) => ({ x: p.x, y: p.y, z: p.z })); }
