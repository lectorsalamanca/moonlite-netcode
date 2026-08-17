// 🏎️ MOON KART — the go-kart circuit behind the pinball/whack machines, tucked into the ground-level
// pocket the coaster arcs around (measured: the coaster crosses x[55,175]×z[65,175] only along its
// NE rim at y≈15–28, leaving x∈[74,132] z∈[80,130] clear — it becomes the racetrack's backdrop).
//
// Netcode philosophy (the golden rule, applied to racing): a kart is a PLAYER-DRIVEN body, so it
// streams exactly like presence — each racer broadcasts a tiny ~17-byte state at ~10 Hz (pos,
// heading, speed, lap/checkpoint) relayed within KART_RELAY_R, and every client interpolates remote
// karts locally. Race logic is DERIVED from those streams (standings = lap/cp/progress; results =
// FINISH events), so there is no authority, no rollback, and no new server state — the server only
// relays. Physics is local-only arcade handling (kartStep, pure + tested); the track LAYOUT lives
// here as data so client geometry, physics walls, and any future map render can never drift.

export const KART_RELAY_R = 85;        // covers the whole circuit (max kart↔kart distance ≈ 74)
export const KART_TTL_MS = 5000;       // no stream for this long → the remote kart despawns
export const KART_STREAM_MS = 100;     // racer state cadence (~10 Hz, like PoolSync's 12 Hz)
export const KART_HALF_W = 3.0;        // half track width (6 m — two karts + elbow room)
export const KART_BODY_R = 0.7;        // kart half-width used for wall clearance
export const KART_LAPS = 3;            // race length
export const KART_COUNTDOWN_MS = 4500; // RACE_START.t = shared-clock start; 3-2-1-GO renders from it
export const KART_COLORS = 6;          // preset kart liveries (colorIdx 0..5)

// kart-state flags
export const KART_F_RACING = 1, KART_F_DRIFT = 2, KART_F_GRID = 4; // GRID = parked ready on a grid slot
// event kinds (KartEvt)
export const KART_ENTER = 0, KART_LEAVE = 1, KART_RACE_START = 2, KART_FINISH = 3;

// ---- the circuit (world coords) -----------------------------------------------------------------
// Driving order: up the WEST straight (start/finish, nearest the arcade plaza), around the top,
// down the east side, through an S-chicane on the south run, and home. Counter-clockwise.
// (control points every ~8-12 m — denser than strictly needed so Catmull-Rom can't overshoot the
// corners into the depot walkway; caught by the geometry tests. Extended west toward the swing ride
// (user ask): after the S-chicane the track runs OUT to x≈50 and back through a tight HAIRPIN + a
// sharp rejoin corner — the swing's base at (0,100) stays a comfortable ~35 m clear.)
export const KART_CTRL: readonly [number, number][] = [
  [80, 104], [80, 97],              // start straight (northbound; the line is at s=0)
  [82, 90], [87, 85],               // NW corner
  [95, 83], [105, 83], [113, 84],   // north straight (the coaster sweeps overhead beyond)
  [120, 87], [125, 93],             // NE corner
  [127, 101], [125, 109],           // east side
  [120, 116], [112, 119],           // SE entry
  [104, 121], [99, 125], [93, 124], [88, 120], // S-chicane
  [80, 122], [68, 124], [58, 121],  // west run, out toward the swing
  [52.5, 118], [50, 112], [53, 107], // ⤺ the HAIRPIN (tight 180°)
  [60, 105], [66, 108],             // climb back east
  [71, 112], [76, 114.5], [80, 112], // rejoin sweep — every corner radius stays > the ribbon half-width,
];                                   // or the strip mesh folds over itself (the dark crease; user report)

export interface KartSample { x: number; z: number; s: number; }

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function buildSamples(): KartSample[] {
  const n = KART_CTRL.length, per = 8, out: KartSample[] = [];
  for (let i = 0; i < n; i++) {
    const a = KART_CTRL[(i - 1 + n) % n]!, b = KART_CTRL[i]!, c = KART_CTRL[(i + 1) % n]!, d = KART_CTRL[(i + 2) % n]!;
    for (let j = 0; j < per; j++) {
      const t = j / per;
      out.push({ x: catmull(a[0], b[0], c[0], d[0], t), z: catmull(a[1], b[1], c[1], d[1], t), s: 0 });
    }
  }
  let s = 0;
  for (let i = 0; i < out.length; i++) {
    const p = out[i]!, q = out[(i + 1) % out.length]!;
    p.s = s;
    s += Math.hypot(q.x - p.x, q.z - p.z);
  }
  return out;
}
export const KART_SAMPLES: readonly KartSample[] = buildSamples();
export const KART_TRACK_LEN = ((): number => {
  const last = KART_SAMPLES[KART_SAMPLES.length - 1]!;
  const first = KART_SAMPLES[0]!;
  return last.s + Math.hypot(first.x - last.x, first.z - last.z);
})();

/** Closest point on the centreline: distance, arc position s, and the outward normal (unit, from the
 *  centreline toward the query point) — everything the wall clamp and progress tracking need. */
export function kartNearest(x: number, z: number): { d: number; s: number; nx: number; nz: number } {
  const n = KART_SAMPLES.length;
  let best = Infinity, bs = 0, bnx = 0, bnz = 1;
  for (let i = 0; i < n; i++) {
    const a = KART_SAMPLES[i]!, b = KART_SAMPLES[(i + 1) % n]!;
    const ex = b.x - a.x, ez = b.z - a.z;
    const L2 = ex * ex + ez * ez;
    let t = L2 > 0 ? ((x - a.x) * ex + (z - a.z) * ez) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const cx = a.x + ex * t, cz = a.z + ez * t;
    const dx = x - cx, dz = z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2; bs = a.s + Math.sqrt(L2) * t;
      const d = Math.sqrt(d2);
      if (d > 1e-6) { bnx = dx / d; bnz = dz / d; }
      else { const inv = 1 / Math.max(1e-6, Math.sqrt(L2)); bnx = -ez * inv; bnz = ex * inv; }
    }
  }
  return { d: Math.sqrt(best), s: bs % KART_TRACK_LEN, nx: bnx, nz: bnz };
}

/** Point + driving direction at arc position s. */
export function kartPointAt(s: number): { x: number; z: number; hx: number; hz: number } {
  const n = KART_SAMPLES.length;
  let sm = ((s % KART_TRACK_LEN) + KART_TRACK_LEN) % KART_TRACK_LEN;
  for (let i = 0; i < n; i++) {
    const a = KART_SAMPLES[i]!, b = KART_SAMPLES[(i + 1) % n]!;
    const segEnd = i === n - 1 ? KART_TRACK_LEN : b.s;
    if (sm <= segEnd || i === n - 1) {
      const len = Math.max(1e-6, segEnd - a.s);
      const t = Math.min(1, Math.max(0, (sm - a.s) / len));
      const hx0 = b.x - a.x, hz0 = b.z - a.z, hl = Math.hypot(hx0, hz0) || 1;
      return { x: a.x + hx0 * t, z: a.z + hz0 * t, hx: hx0 / hl, hz: hz0 / hl };
    }
  }
  const p = KART_SAMPLES[0]!;
  return { x: p.x, z: p.z, hx: 0, hz: -1 };
}

/** Checkpoint index (0..3) for an arc position — quarter gates; laps require 0→1→2→3 then the line. */
export function kartCpOf(s: number): number {
  return Math.min(3, Math.floor((4 * (((s % KART_TRACK_LEN) + KART_TRACK_LEN) % KART_TRACK_LEN)) / KART_TRACK_LEN));
}

/** The 4 starting-grid slots: a tidy 2×2 (two abreast, two rows) ON the start straight — the rejoin
 *  corner sits close behind the line, so the rows pack within the straight's ~9 m. */
export function kartGridSlots(): { x: number; z: number; heading: number }[] {
  const out: { x: number; z: number; heading: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const row = Math.floor(i / 2), side = i % 2 === 0 ? 1 : -1;
    const p = kartPointAt(KART_TRACK_LEN - 3.2 - row * 3.4);
    out.push({ x: p.x - p.hz * side * 1.35, z: p.z + p.hx * side * 1.35, heading: Math.atan2(p.hx, p.hz) });
  }
  return out;
}

/** The 4 depot karts (parked behind the machines, noses toward the track: heading 0 = +z = south).
 *  Board one to drive. */
export const KART_DEPOT: readonly { x: number; z: number; heading: number }[] = [
  { x: 86, z: 78.4, heading: 0 }, { x: 91, z: 78.4, heading: 0 },
  { x: 96, z: 78.4, heading: 0 }, { x: 101, z: 78.4, heading: 0 },
];

// ---- arcade handling (local-only physics; pure so the feel is testable) -------------------------
// (2× speed pass, user ask 2026-08-13: karts should FLY — the hairpin now demands real braking)
export const KART_ACCEL = 26, KART_BRAKE = 44, KART_MAXV = 32, KART_MAXV_REV = 8;
export const KART_MAXV_BOOST = 46, KART_BOOST_ACCEL = 50; // ⚡ turbo burn: higher cap + hard shove
export const KART_TURBO_CHARGE_S = 9, KART_TURBO_BURN_S = 2; // charges with drive time, burns on demand
export const KART_DRAG = 0.85, KART_STEER = 2.6, KART_GRIP = 9, KART_GRIP_DRIFT = 2.4, KART_WALL_REST = 0.35;

export interface KartBody { x: number; z: number; heading: number; vx: number; vz: number; }
export interface KartInput { throttle: number; steer: number; drift: boolean; boost?: boolean; }

/** One physics step. Velocity chases the heading at grip rate (drift loosens it), walls are hard
 *  (push-in + damped reflect) — the kart can never leave the ribbon. Returns current speed. */
export function kartStep(k: KartBody, inp: KartInput, dt: number): number {
  const hx = Math.sin(k.heading), hz = Math.cos(k.heading);
  const fwd = k.vx * hx + k.vz * hz;                    // signed speed along the nose
  // steering authority grows with speed (flips in reverse), but the throttle always buys you SOME —
  // without that a kart nosed into a wall can never turn away from it (it just grinds; test-caught)
  let auth = Math.max(-1, Math.min(1, fwd / 5));
  if (inp.throttle > 0) auth = Math.max(auth, 0.6);
  k.heading += inp.steer * KART_STEER * auth * dt * (inp.drift ? 1.35 : 1);
  // throttle / brake (a burning turbo shoves regardless of the throttle cap)
  const th = Math.max(-1, Math.min(1, inp.throttle));
  const nx = Math.sin(k.heading), nz = Math.cos(k.heading);
  const acc = inp.boost ? KART_BOOST_ACCEL : KART_ACCEL;
  if (th > 0) { k.vx += nx * acc * th * dt; k.vz += nz * acc * th * dt; }
  else if (th < 0) {
    if (fwd > 0.5) { k.vx += nx * KART_BRAKE * th * dt; k.vz += nz * KART_BRAKE * th * dt; } // braking
    else { k.vx += nx * KART_ACCEL * 0.6 * th * dt; k.vz += nz * KART_ACCEL * 0.6 * th * dt; } // reverse
  }
  // drag + grip: rotate the velocity toward the nose (that's what makes it drive, not slide)
  const drag = Math.exp(-KART_DRAG * dt);
  k.vx *= drag; k.vz *= drag;
  const sp = Math.hypot(k.vx, k.vz);
  if (sp > 1e-4) {
    const va = Math.atan2(k.vx, k.vz);
    const na = fwd >= 0 ? k.heading : k.heading + Math.PI; // reversing: the tail leads
    let da = na - va;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const g = (inp.drift ? KART_GRIP_DRIFT : KART_GRIP) * dt;
    const ra = va + da * Math.min(1, g);
    k.vx = Math.sin(ra) * sp; k.vz = Math.cos(ra) * sp;
  }
  // speed caps (forward and reverse measured along the nose; turbo raises the ceiling)
  const cap = inp.boost ? KART_MAXV_BOOST : KART_MAXV;
  const f2 = k.vx * nx + k.vz * nz;
  if (f2 > cap) { const c = cap / f2; k.vx *= c; k.vz *= c; }
  if (f2 < -KART_MAXV_REV) { const c = -KART_MAXV_REV / f2; k.vx *= c; k.vz *= c; }
  k.x += k.vx * dt; k.z += k.vz * dt;
  // hard walls: the ribbon is fenced with tire barriers on both sides
  const near = kartNearest(k.x, k.z);
  const lim = KART_HALF_W - KART_BODY_R;
  if (near.d > lim) {
    k.x -= near.nx * (near.d - lim); k.z -= near.nz * (near.d - lim);
    const vn = k.vx * near.nx + k.vz * near.nz;
    if (vn > 0) { k.vx -= (1 + KART_WALL_REST) * vn * near.nx; k.vz -= (1 + KART_WALL_REST) * vn * near.nz; }
  }
  return Math.hypot(k.vx, k.vz);
}
