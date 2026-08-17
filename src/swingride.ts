/**
 * Swing ride (chairoplane / wave swinger) — the pure, deterministic motion core (no Three.js, no DOM), shared by
 * the client (to place the chains + seats) and the server (to time the ride lifecycle). Like the coaster, every
 * seat's transform is a pure function of elapsed time since a networked `startedAt`, so all clients agree with
 * ~zero per-frame traffic (the golden rule).
 *
 * Behaviour the user asked for: seats hang FULLY VERTICAL when the ride is stopped; once it spins up, momentum
 * swings them OUTWARD (a conical-pendulum cone) and TRAILS them a little BACKWARD against the spin. Positions are
 * LOCAL to the ride centre (origin); the client offsets by SWING_X/SWING_Z.
 */

export const SWING_SEATS = 12;            // chairs around the tower
export const SWING_COUNTDOWN_MS = 30_000; // first-ready -> auto-launch after this (mirrors the coaster)
export const SWING_PERIOD_S = 63;         // one ride: spin up -> steady -> spin down -> stopped (vertical) again (1.5x longer)
// A grand landmark ride (~4x the original): the rim is wide and the chains are long. See SWING_BASE_CANOPY_Y for
// the telescoping-height behaviour the user asked for (parked low, rises tall as it spins up).
export const SWING_TOP_RADIUS = 22;       // radius of the canopy rim where the chains attach
export const SWING_CHAIN_LEN = 26;        // chain length (attach -> seat)
// TELESCOPING TOWER: at rest the canopy sits at SWING_BASE_CANOPY_Y (parked, low). As the spin envelope ramps up
// the whole tower EXTENDS upward by SWING_LIFT (so it climbs ~3x taller while spinning, then sinks back when it
// stops). This is all a pure function of the shared clock -> deterministic, zero extra wire traffic (golden rule).
export const SWING_BASE_CANOPY_Y = 32;    // canopy/chain-attach height when stopped (parked)
export const SWING_LIFT = 64;             // extra height added at full spin (peak canopy = 96, ~3x the parked height)

const RAMP_S = 7;         // spin-up / spin-down duration (seconds)
const THETA_MAX = 1.0;    // max swing-OUT angle from vertical (rad ≈ 57°)
const LAG_MAX = 0.32;     // max BACKWARD trailing angle (rad ≈ 18°), against the spin direction
// The spin must total a WHOLE number of revolutions so the canopy/seats end at their EXACT start angle — otherwise
// the ride finished ~90° rotated and every rider snapped (teleported ~31m) back to their boarding spot on reset.
// ∫envelope dt over a ride = (PERIOD - RAMP) [flat part 1 + two smoothstep ramps that each integrate to RAMP/2], so
// OMEGA_MAX·(PERIOD - RAMP) = 2π·SPIN_REVS gives exactly SPIN_REVS turns and a seamless, teleport-free reset.
const SPIN_REVS = 10;
const OMEGA_MAX = (2 * Math.PI * SPIN_REVS) / (SWING_PERIOD_S - RAMP_S); // ≈1.122 rad/s top speed

/** Spin envelope: 0 at rest, smoothstep up over RAMP_S, hold 1, smoothstep down to 0 — so the ride starts and
 *  ends fully vertical and accelerates/decelerates smoothly. */
function envelope(t: number): number {
  if (t <= 0 || t >= SWING_PERIOD_S) return 0;
  if (t < RAMP_S) { const u = t / RAMP_S; return u * u * (3 - 2 * u); }
  if (t > SWING_PERIOD_S - RAMP_S) { const u = (SWING_PERIOD_S - t) / RAMP_S; return u * u * (3 - 2 * u); }
  return 1;
}

/** Canopy (chain-attach) height at elapsed ride time: parked at SWING_BASE_CANOPY_Y, telescopes up by SWING_LIFT as
 *  the spin envelope ramps in, then sinks back down as it stops. Drives the tower extension, anchors and seats. */
export function swingCanopyY(tSec: number): number {
  return SWING_BASE_CANOPY_Y + SWING_LIFT * envelope(Math.max(0, Math.min(SWING_PERIOD_S, tSec)));
}

// Precompute a table of {t, e (envelope), phi (cumulative spin angle = ∫ OMEGA_MAX·e dt)} so the spin angle is
// continuous through the variable-speed ramps. Deterministic ⇒ every client agrees from one startedAt.
interface Phase { t: number; e: number; phi: number; }
const TABLE: Phase[] = (() => {
  const N = 840, dt = SWING_PERIOD_S / N;
  const out: Phase[] = [];
  let phi = 0;
  for (let i = 0; i <= N; i++) { const t = i * dt, e = envelope(t); out.push({ t, e, phi }); phi += OMEGA_MAX * e * dt; }
  return out;
})();

function phaseAt(tSec: number): { e: number; phi: number } {
  const P = SWING_PERIOD_S, m = TABLE.length;
  const t = Math.max(0, Math.min(P, tSec));
  let lo = 0, hi = m - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (TABLE[mid]!.t <= t) lo = mid; else hi = mid - 1; }
  const a = TABLE[lo]!, b = TABLE[Math.min(lo + 1, m - 1)]!;
  const span = (b.t - a.t) || 1, f = (t - a.t) / span;
  return { e: a.e + (b.e - a.e) * f, phi: a.phi + (b.phi - a.phi) * f };
}

/** Canopy spin angle (radians) at elapsed ride time — drives the decorative canopy rotation + chain anchors. */
export function swingCanopyAngle(tSec: number): number { return phaseAt(tSec).phi; }

/** The chain ANCHOR (top, on the spinning canopy rim) for seat `i` — LOCAL to the ride centre. */
export function swingAnchorAt(tSec: number, i: number): { x: number; y: number; z: number } {
  const a = (i / SWING_SEATS) * Math.PI * 2 + phaseAt(tSec).phi;
  return { x: SWING_TOP_RADIUS * Math.cos(a), y: swingCanopyY(tSec), z: SWING_TOP_RADIUS * Math.sin(a) };
}

/** Seat `i` transform at elapsed ride time — LOCAL to the ride centre (client offsets by SWING_X/Z). Vertical at
 *  rest; swings outward + trails backward as the envelope ramps up. `heading` faces the direction of travel. */
export function swingSeatAt(tSec: number, i: number): { x: number; y: number; z: number; heading: number } {
  const { e, phi } = phaseAt(tSec);
  const a = (i / SWING_SEATS) * Math.PI * 2 + phi;
  const ca = Math.cos(a), sa = Math.sin(a);
  const theta = THETA_MAX * e, lag = LAG_MAX * e;
  // horizontal swing direction = outward (ca,sa) tilted BACKWARD (sa,-ca) by `lag` (against the CCW spin)
  const hx = ca * Math.cos(lag) + sa * Math.sin(lag);
  const hz = sa * Math.cos(lag) - ca * Math.sin(lag);
  const st = Math.sin(theta) * SWING_CHAIN_LEN, ct = Math.cos(theta) * SWING_CHAIN_LEN;
  return {
    x: SWING_TOP_RADIUS * ca + st * hx,
    y: swingCanopyY(tSec) - ct,
    z: SWING_TOP_RADIUS * sa + st * hz,
    heading: Math.atan2(-sa, ca), // tangent to the CCW circle = direction of travel
  };
}
