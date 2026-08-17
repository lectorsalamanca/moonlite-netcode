/**
 * Giant roller coaster — the pure, deterministic motion core (no Three.js, no DOM), shared by the client (to
 * place the rails + train) and the server (to time the ride lifecycle). Like the watch clock, the train's
 * position is a pure function of elapsed time since a networked `startedAt`, so every client agrees with ~zero
 * per-frame traffic (the golden rule).
 *
 * Shape (out-and-back with airtime camelbacks, à la The Voyage / The Beast): a CLOSED loop that leaves a low
 * station on the hub-facing arc of the theme-park ellipse, a slow **lift hill** climbs to the highest peak, then
 * gravity takes over through a chain of high peaks-and-valleys that traverse the whole map — including a little
 * peak **behind + just above the watch screen** so video-watchers catch it from the top corner — before braking
 * back into the station. Speed = energy conservation: slow over peaks, fast through valleys.
 */

export interface Vec3 { x: number; y: number; z: number; }
/** A point on the centerline: world position + unit tangent (travel direction); `s` = arc length (centerline only). */
export interface RailPoint { x: number; y: number; z: number; tx: number; ty: number; tz: number; s?: number; }

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Control points of the closed track loop (world space; map half-extent is WORLD_HALF=250). Built as a big
 *  PERIMETER lap around the whole walkable map (not a small ring round the hub), starting from the same station
 *  on the park's hub-facing arc, with a few wild features: a very steep first hill, a vertical CORKSCREW
 *  ("curly fries"), and a hairpin SWITCHBACK that doubles the train back the other way. */
// control-point spans of the two roll features (set by buildTrack): a SCREW (corkscrew — coiling path, riders
// roll WITH the loops, near the screen) and a TWIST (straight path, riders spin in place, off on the left).
let SCREW_FROM_IDX = 0, SCREW_TO_IDX = 0, TWIST_FROM_IDX = 0, TWIST_TO_IDX = 0;
function buildTrack(): Vec3[] {
  const p: Vec3[] = [];
  const add = (x: number, y: number, z: number) => p.push({ x, y, z });
  // station + a STEEP first hill + plunge (same start spot, near the hub's left/park arc). The climb and the
  // descent each carry a MID control point so the centripetal Catmull-Rom rounds the crest into a camelback
  // instead of spiking through it — a near-cusp at the top made the pitch-over snap over a tiny arc, which read
  // as the train "shaking" as carts crossed the peak (adjacent seats straddled it at wildly different pitches).
  add(-20, 1.5, 48);
  add(-26, 7, 62);
  add(-30, 28, 73);    // mid-lift — eases the climb so the crest isn't a curvature spike
  add(-34, 52, 82);    // tall first peak (the lift crests here)
  add(-40, 32, 95);    // mid-plunge — rounds the descent so the train doesn't snap pitch over the top
  add(-46, 9, 106);    // into a low, fast valley
  // sweep up and around the TOP edge of the map (past the chess corner, kept well clear of it)
  add(-104, 28, 140);
  add(-152, 36, 162);
  add(-64, 16, 182);   // airtime camelback along the top
  add(22, 32, 176);
  add(98, 18, 160);
  add(150, 30, 118);   // right-top — entering the corkscrew
  // CORKSCREW ("curly fries") — a climbing vertical helix on the right side of the map
  const cx = 158, cz = 58, R = 20, turns = 2, per = 6, y0 = 15, y1 = 41, a0 = Math.PI * 0.6;
  for (let k = 0; k <= turns * per; k++) {
    const a = a0 + (k / per) * Math.PI * 2;
    add(cx + Math.cos(a) * R, y0 + (y1 - y0) * (k / (turns * per)), cz + Math.sin(a) * R);
  }
  // down the RIGHT peninsula
  add(186, 14, -14);
  add(150, 28, -82);
  add(100, 24, -112);  // climb to the top of the corkscrew, behind the theater
  // CORKSCREW (#3) BEHIND + above the watch screen — a horizontal helix (the PATH coils around the X axis) so the
  // video-watchers see real LOOPS; the riders roll WITH it via a synced linear "screw" roll (coasterRollAt).
  SCREW_FROM_IDX = p.length;
  {
    const x0 = 58, x1 = -50, cy = 22, cz = -90, R = 9, turns = 3, per = 6, n = turns * per;
    for (let k = 0; k <= n; k++) { const th = (k / per) * Math.PI * 2, f = k / n; add(x0 + (x1 - x0) * f, cy + Math.cos(th) * R, cz + Math.sin(th) * R); }
  }
  SCREW_TO_IDX = p.length - 1;
  // down to the bottom and a hairpin SWITCHBACK that doubles the train back the OTHER way
  add(-92, 22, -140);
  add(-150, 30, -166);
  add(-182, 24, -118); // U-turn: now travelling back toward +z (the reverse of the approach)
  // a straight elevated run up the LEFT edge — the in-place TWIST (#2) lives here, well OUT of the watchers' view
  TWIST_FROM_IDX = p.length;
  add(-180, 22, -66);
  add(-180, 22, -16);
  add(-178, 22, 30);
  TWIST_TO_IDX = p.length - 1;
  // descend back to the station
  add(-130, 10, 44);
  add(-72, 6, 47);
  return p;
}
export const COASTER_CTRL: Vec3[] = buildTrack();

// --- tunables -------------------------------------------------------------
export const COASTER_SEATS = 8;        // 4 wagons × 2, or one 8-seat train
const SEAT_SPACING = 3.0;              // metres between seats along the track
const SEG_SAMPLES = 24;                // centerline samples per control segment
const G = 12;                          // "gravity" for the energy speed model (gamey, not 9.8)
const V_LIFT = 7;                      // base lift-hill speed (m/s) before SPEED_SCALE
const V_MIN = 4;                       // floor speed so the train never stalls cresting a peak (m/s)
const HEIGHT_MARGIN = 1.0;             // energy headroom above the tallest peak (keeps V_MIN at the very top)
const SPEED_SCALE = 2;                 // global 2× speed-up (user asked for "2× faster")
const V_MAX = 38;                      // cap top speed so the tall first hill doesn't make the valleys nauseating

/** The whole train's length along the track (front seat to rear seat). */
export const COASTER_TRAIN_LEN = (COASTER_SEATS - 1) * SEAT_SPACING;
/** A player readies up, then the ride starts when ALL seated are ready, or this long after the FIRST ready. */
export const COASTER_COUNTDOWN_MS = 30_000;

// --- centripetal Catmull-Rom (alpha = 0.5) over the closed loop -----------
function crKnot(t: number, a: Vec3, b: Vec3): number { return t + Math.max(1e-4, Math.pow(dist(a, b), 0.5)); }
function crLerp(a: Vec3, b: Vec3, ta: number, tb: number, t: number): Vec3 {
  const w = (tb - t) / (tb - ta), v = (t - ta) / (tb - ta);
  return { x: a.x * w + b.x * v, y: a.y * w + b.y * v, z: a.z * w + b.z * v };
}
function crPoint(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t0 = 0, t1 = crKnot(t0, p0, p1), t2 = crKnot(t1, p1, p2), t3 = crKnot(t2, p2, p3);
  const tt = t1 + (t2 - t1) * t;
  const a1 = crLerp(p0, p1, t0, t1, tt), a2 = crLerp(p1, p2, t1, t2, tt), a3 = crLerp(p2, p3, t2, t3, tt);
  const b1 = crLerp(a1, a2, t0, t2, tt), b2 = crLerp(a2, a3, t1, t3, tt);
  return crLerp(b1, b2, t1, t2, tt);
}

// --- precompute the centerline + arc-length + time tables (once, at import) ---
interface Sample extends RailPoint { s: number; t: number; }
const SAMPLES_META = { length: 0, period: 0, twistFromS: 0, twistToS: 0, screwFromS: 0, screwToS: 0 };
const SAMPLES: Sample[] = (() => {
  const n = COASTER_CTRL.length;
  const pts: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = COASTER_CTRL[(i - 1 + n) % n]!, p1 = COASTER_CTRL[i]!, p2 = COASTER_CTRL[(i + 1) % n]!, p3 = COASTER_CTRL[(i + 2) % n]!;
    for (let j = 0; j < SEG_SAMPLES; j++) pts.push(crPoint(p0, p1, p2, p3, j / SEG_SAMPLES));
  }
  const m = pts.length;
  const out: Sample[] = [];
  let s = 0, maxH = -Infinity;
  for (const p of pts) maxH = Math.max(maxH, p.y);
  // arc length + tangents (central differences around the closed loop)
  for (let i = 0; i < m; i++) {
    const prev = pts[(i - 1 + m) % m]!, cur = pts[i]!, next = pts[(i + 1) % m]!;
    if (i > 0) s += dist(pts[i - 1]!, cur);
    const tx = next.x - prev.x, ty = next.y - prev.y, tz = next.z - prev.z;
    const tl = Math.hypot(tx, ty, tz) || 1;
    out.push({ x: cur.x, y: cur.y, z: cur.z, tx: tx / tl, ty: ty / tl, tz: tz / tl, s, t: 0 });
  }
  const length = s + dist(pts[m - 1]!, pts[0]!); // close the loop
  // the lift covers the climb from the station up to the first (highest) peak
  let peakIdx = 0; for (let i = 0; i < m; i++) if (pts[i]!.y > pts[peakIdx]!.y) peakIdx = i;
  const liftEndS = out[peakIdx]!.s;
  const H = maxH + HEIGHT_MARGIN;
  // time table: dt = ds / speed(arc). Lift = constant slow; after the crest = energy (slow high, fast low).
  let t = 0;
  for (let i = 0; i < m; i++) {
    out[i]!.t = t;
    const a = out[i]!, b = out[(i + 1) % m]!;
    const ds = i + 1 < m ? b.s - a.s : length - a.s;
    const h = (a.y + b.y) / 2;
    const base = a.s < liftEndS ? V_LIFT : Math.sqrt(Math.max(V_MIN * V_MIN, 2 * G * (H - h)));
    const v = Math.min(V_MAX, SPEED_SCALE * base); // 2× overall, capped so steep-hill valleys stay rideable
    t += ds / v;
  }
  const arcAt = (ctrlIdx: number) => out[Math.min(ctrlIdx * SEG_SAMPLES, m - 1)]!.s; // control-point index -> arc length
  SAMPLES_META.length = length;
  SAMPLES_META.period = t;
  SAMPLES_META.twistFromS = arcAt(TWIST_FROM_IDX); SAMPLES_META.twistToS = arcAt(TWIST_TO_IDX);
  SAMPLES_META.screwFromS = arcAt(SCREW_FROM_IDX); SAMPLES_META.screwToS = arcAt(SCREW_TO_IDX);
  return out;
})();

/** Total centerline length (m). */
export const COASTER_LENGTH = SAMPLES_META.length;
/** One full ride: seconds for the train head to travel the whole loop once and brake back into the station. */
export const COASTER_PERIOD_S = SAMPLES_META.period;

/** Roll angle (radians, about the travel axis) at arc length `s`. Two sections: the SCREW (corkscrew) rolls
 *  LINEARLY through whole turns to match its coiling path (riders invert WITH the loops); the TWIST eases
 *  (smoothstep) through whole turns on a straight path. 0 everywhere else. Whole turns ⇒ both exit upright. */
const SCREW_TURNS = 3, TWIST_TURNS = 2;
export function coasterRollAt(s: number): number {
  const L = COASTER_LENGTH; s = ((s % L) + L) % L;
  const M = SAMPLES_META;
  if (s > M.screwFromS && s < M.screwToS) { const f = (s - M.screwFromS) / (M.screwToS - M.screwFromS); return f * SCREW_TURNS * Math.PI * 2; }
  if (s > M.twistFromS && s < M.twistToS) { const f = (s - M.twistFromS) / (M.twistToS - M.twistFromS); return f * f * (3 - 2 * f) * TWIST_TURNS * Math.PI * 2; }
  return 0;
}

function lerpRail(a: Sample, b: Sample, f: number): RailPoint {
  return {
    x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f,
    tx: a.tx + (b.tx - a.tx) * f, ty: a.ty + (b.ty - a.ty) * f, tz: a.tz + (b.tz - a.tz) * f,
  };
}

/** Centerline point + tangent at arc length `s` (wraps around the closed loop). */
export function coasterPointAtArc(s: number): RailPoint {
  const L = COASTER_LENGTH; s = ((s % L) + L) % L;
  const m = SAMPLES.length;
  // binary search the arc-length table
  let lo = 0, hi = m - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (SAMPLES[mid]!.s <= s) lo = mid; else hi = mid - 1; }
  const a = SAMPLES[lo]!, b = SAMPLES[(lo + 1) % m]!;
  const segLen = (lo + 1 < m ? b.s - a.s : L - a.s) || 1;
  return lerpRail(a, b, (s - a.s) / segLen);
}

/** Arc length of the train HEAD at elapsed ride time `tSec` (clamped to one ride). 0 at rest = in the station. */
export function coasterHeadArc(tSec: number): number {
  const m = SAMPLES.length, P = COASTER_PERIOD_S;
  const t = Math.max(0, Math.min(P, tSec));
  let lo = 0, hi = m - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (SAMPLES[mid]!.t <= t) lo = mid; else hi = mid - 1; }
  const a = SAMPLES[lo]!, b = SAMPLES[(lo + 1) % m]!;
  const segT = (lo + 1 < m ? b.t - a.t : P - a.t) || 1;
  const f = (t - a.t) / segT;
  const segS = (lo + 1 < m ? b.s - a.s : COASTER_LENGTH - a.s);
  return a.s + segS * f;
}

/** World transform of seat `i` (0 = front) at elapsed ride time `tSec`: position + unit tangent. */
export function coasterSeatAt(tSec: number, i: number): RailPoint {
  return coasterPointAtArc(coasterHeadArc(tSec) - i * SEAT_SPACING);
}
/** Barrel-roll angle (radians) of seat `i` at elapsed ride time `tSec`. */
export function coasterSeatRoll(tSec: number, i: number): number {
  return coasterRollAt(coasterHeadArc(tSec) - i * SEAT_SPACING);
}

/** The full sampled centerline (for building the rail/tie/support meshes). Copy — callers must not mutate. */
export function coasterCenterline(): RailPoint[] {
  return SAMPLES.map((p) => ({ x: p.x, y: p.y, z: p.z, tx: p.tx, ty: p.ty, tz: p.tz, s: p.s }));
}
