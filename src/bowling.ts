// Bowling physics + 10-frame scoring (pure). Lane-LOCAL coords: x = down-lane (0 = foul line, +x toward the pins),
// z = lateral (0 = centre, ± toward the gutters). Unlike pool.ts this game is one-shooter-authoritative by STREAM
// (the bowler simulates the throw and streams ball+pin transforms; spectators interpolate), so the physics does NOT
// need to be bit-reproducible across clients — only stable + cheap. A reduced rigid-body pin model gives believable
// tumbling/chain-reactions without a constraint solver: pins are circles in the (x,z) plane for momentum + scatter,
// with an overlaid topple (lean angle) for the visual. The visual lane (render/scene.ts) maps these coords via
// foulX/pinX/laneZ, so geometry ↔ physics agree.

export const BOWL_LANE_LEN = 24.0;     // foul line → head-pin spot (1.6× the original 15; === pinX − FOUL in scene.ts)
export const BOWL_LANE_HALFW = 1.05;   // half playable bed width (=== LW/2); |z| beyond this ⇒ gutter
export const BOWL_BALL_R = 0.18;
export const BOWL_PIN_R = 0.135;
export const BOWL_PIN_SPACE = 0.56;    // lateral centre-to-centre of adjacent pins (spread WIDE to fill the lane → harder)
export const BOWL_PIN_ROW_DX = 0.49;   // row-to-row depth (≈ equilateral triangle: SPACE·√3/2), rows recede +x
export const BOWL_SPOT_X = BOWL_LANE_LEN;                              // head-pin spot
export const BOWL_PIT_X = BOWL_LANE_LEN + BOWL_PIN_ROW_DX * 3 + 1.0;   // past the back row ⇒ ball drops into the pit
export const BOWL_CIRCLE_R = 13;       // alley zone radius (mode tab + turn gating) — mapped/tuned in scene
export const BOWL_RELAY_R = 26;        // server relay radius for shots/streams (≈2·zone, so any in-zone member is reached)

// ---- match modes (turn/frame orchestration lands in a later slice; the names are the wire contract) ----------------
export type BowlMode = "solo" | "teams" | "ffa";

export interface BowlBall { x: number; z: number; vx: number; vz: number; spin: number; v0: number; gutter: boolean; done: boolean; }
//  tilt = lean from vertical (rad); (lx,lz) = unit horizontal lean direction; yaw = spin about up; (ox,oz) = spot.
export interface BowlPin { id: number; x: number; z: number; vx: number; vz: number; tilt: number; lx: number; lz: number; yaw: number; down: boolean; ox: number; oz: number; }
export interface BowlState { ball: BowlBall; pins: BowlPin[]; }

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---- sim constants ------------------------------------------------------------------------------------------------
const DT = 1 / 120;          // fixed physics sub-step
const BALL_DECEL = 0.26;     // ball rolling friction (m/s²) — low enough that even a soft throw reaches the (now longer) lane
const PIN_DECEL = 1.5;       // knocked pins keep skidding a while so they scatter into their neighbours (chain reaction)
const REST = 0.78;           // restitution (ball↔pin and pin↔pin) — lively enough that a clean pocket hit can still strike
const STOP = 0.05;           // below this speed a body is parked (m/s)
const HOOK_K = 7.5;          // lateral hook accel (m/s²) at full spin; ramps IN as the ball slows ⇒ a strong late break
const TOPPLE_K = 4.5;        // tilt gained per (m/s of pin speed)·s
const DOWN_TILT = 1.0;       // ≥ this lean (rad) ⇒ visually toppled (also counts down)
const FLAT_TILT = Math.PI / 2;
const MB = 6.0, MP = 1.4;    // ball / pin masses (kg-ish) — heavy ball barely deflects, pins fly
const INV_B = 1 / MB, INV_P = 1 / MP;
const MIN_V = 5.0, MAX_V = 9.5; // launch speed range from power 0..1
const MAX_AIM = 0.06;        // max lateral launch angle (rad) — enough to reach a gutter at full aim

/** A fresh standard 10-pin triangle (head pin nearest the bowler at the spot, rows receding +x). */
export function bowlRack(): BowlPin[] {
  const pins: BowlPin[] = []; let id = 1;
  for (let r = 0; r < 4; r++) for (let k = 0; k <= r; k++) {
    const x = BOWL_SPOT_X + r * BOWL_PIN_ROW_DX, z = (k - r / 2) * BOWL_PIN_SPACE;
    pins.push({ id: id++, x, z, vx: 0, vz: 0, tilt: 0, lx: 0, lz: 0, yaw: 0, down: false, ox: x, oz: z });
  }
  return pins;
}

/** A fresh throw state: ball staged at the foul line. With no arg the full rack stands; pass a 10-long `standing`
 *  mask to set up the 2nd/3rd ball of a frame with only the pins still up (deadwood already swept). */
export function newBowlState(standing?: readonly boolean[]): BowlState {
  const pins = bowlRack().filter((_, i) => !standing || standing[i]);
  return { ball: { x: 0, z: 0, vx: 0, vz: 0, spin: 0, v0: 0, gutter: false, done: false }, pins };
}

/** Release the ball: `angle` = lateral launch angle (rad, clamped), `power` 0..1 → speed, `spin` −1..1 (+ hooks +z). */
export function bowlThrow(s: BowlState, angle: number, power: number, spin: number): void {
  const a = clamp(angle, -MAX_AIM, MAX_AIM), v = MIN_V + clamp(power, 0, 1) * (MAX_V - MIN_V);
  s.ball.vx = v * Math.cos(a); s.ball.vz = v * Math.sin(a); s.ball.spin = clamp(spin, -1, 1); s.ball.v0 = v;
}

/** True once the ball has left play (pit / stopped / guttered to the end) AND every pin has stopped. */
export function bowlSettled(s: BowlState): boolean {
  if (!s.ball.done) return false;
  for (const p of s.pins) if (p.vx * p.vx + p.vz * p.vz > STOP * STOP) return false;
  return true;
}

/** How many pins are currently knocked down (off their spot / toppled). */
export function bowlPinsDown(s: BowlState): number { let n = 0; for (const p of s.pins) if (p.down) n++; return n; }

/** Advance the simulation by `dt` seconds (internally fixed DT sub-steps; a long frame is clamped). */
export function stepBowl(s: BowlState, dt: number): void {
  let t = Math.min(dt, 0.1);
  while (t > 1e-6) { subStep(s, Math.min(DT, t)); t -= DT; }
}

function subStep(s: BowlState, h: number): void {
  const b = s.ball;
  if (!b.done) {
    const sp0 = Math.hypot(b.vx, b.vz);
    const ramp = b.v0 > 0 ? 1 - clamp(sp0 / b.v0, 0, 1) : 0; // hook grows as the ball slows (late break)
    if (!b.gutter) b.vz += HOOK_K * b.spin * ramp * h;
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > 0) { const ns = Math.max(0, sp - BALL_DECEL * h); if (ns <= STOP) { b.vx = 0; b.vz = 0; } else { const f = ns / sp; b.vx *= f; b.vz *= f; } }
    b.x += b.vx * h; b.z += b.vz * h;
    if (!b.gutter && Math.abs(b.z) > BOWL_LANE_HALFW - BOWL_BALL_R) { // fell into a gutter → runs straight to the pit, no pins
      b.gutter = true; b.z = Math.sign(b.z) * (BOWL_LANE_HALFW + 0.12); b.vz = 0;
    }
    if (b.x >= BOWL_PIT_X) { b.done = true; b.vx = 0; b.vz = 0; } else if (b.vx === 0 && b.vz === 0) b.done = true; // pit, or stalled on the lane
  }

  for (const p of s.pins) {                                  // pins: friction + topple + integrate
    const sp = Math.hypot(p.vx, p.vz);
    if (sp > 0) {
      const ns = Math.max(0, sp - PIN_DECEL * h);
      if (ns <= STOP) { p.vx = 0; p.vz = 0; } else { const f = ns / sp; p.vx *= f; p.vz *= f; }
      p.lx = p.vx / sp; p.lz = p.vz / sp;                    // lean toward travel
      p.tilt = Math.min(FLAT_TILT, p.tilt + TOPPLE_K * sp * h);
      if (p.tilt >= DOWN_TILT) p.down = true;
    }
    p.x += p.vx * h; p.z += p.vz * h;
    if (!p.down && Math.hypot(p.x - p.ox, p.z - p.oz) > BOWL_PIN_R * 1.2) p.down = true; // knocked off its spot
  }

  if (!b.done && !b.gutter) {                                // ball ↔ pins (heavy ball, light pins)
    for (const p of s.pins) {
      const dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz), rr = BOWL_BALL_R + BOWL_PIN_R;
      if (d >= rr || d === 0) continue;
      const nx = dx / d, nz = dz / d;
      p.x += nx * (rr - d); p.z += nz * (rr - d);             // push the pin out (the ball holds its line)
      const vn = (p.vx - b.vx) * nx + (p.vz - b.vz) * nz;
      if (vn < 0) {
        const jm = -(1 + REST) * vn / (INV_B + INV_P);
        b.vx -= jm * INV_B * nx; b.vz -= jm * INV_B * nz; p.vx += jm * INV_P * nx; p.vz += jm * INV_P * nz;
        p.yaw += ((p.vx - b.vx) * -nz + (p.vz - b.vz) * nx) * 0.6; // off-centre tangential ⇒ a little yaw spin
      }
    }
  }

  for (let i = 0; i < s.pins.length; i++) {                  // pin ↔ pin (equal mass) — the chain reaction
    const a = s.pins[i]!;
    for (let j = i + 1; j < s.pins.length; j++) {
      const b2 = s.pins[j]!;
      const dx = b2.x - a.x, dz = b2.z - a.z, d = Math.hypot(dx, dz), rr = BOWL_PIN_R * 2;
      if (d >= rr || d === 0) continue;
      const nx = dx / d, nz = dz / d, ov = (rr - d) / 2;
      a.x -= nx * ov; a.z -= nz * ov; b2.x += nx * ov; b2.z += nz * ov;
      const vn = (b2.vx - a.vx) * nx + (b2.vz - a.vz) * nz;
      if (vn < 0) { const jm = ((1 + REST) * vn) / 2; a.vx += jm * nx; a.vz += jm * nz; b2.vx -= jm * nx; b2.vz -= jm * nz; }
    }
  }
}

// ---- 10-frame scoring (pure) --------------------------------------------------------------------------------------
// `rolls` = a flat list of pins-knocked per roll (a strike is the single value 10). Standard ten-pin rules: a strike
// scores 10 + the next two rolls, a spare 10 + the next roll, open frames the two rolls; the 10th frame's bonus rolls
// live at the tail of `rolls` and are consumed only as look-ahead (so they never add a "frame" of their own).

/** Cumulative score AFTER each fully-scorable frame (length ≤ 10). The last entry is the running total. A frame that
 *  still needs bonus/2nd rolls is not pushed yet (so a live card grows as rolls come in). */
export function bowlScore(rolls: readonly number[]): number[] {
  const cum: number[] = []; let total = 0, i = 0;
  for (let f = 0; f < 10; f++) {
    const a = rolls[i];
    if (a == null) break;                            // no roll yet
    if (a === 10) {                                  // strike → 10 + next two rolls
      const b1 = rolls[i + 1], b2 = rolls[i + 2];
      if (b1 == null || b2 == null) break;           // not scorable yet
      total += 10 + b1 + b2; i += 1;
    } else {
      const b = rolls[i + 1];
      if (b == null) break;                          // need the 2nd roll of the frame
      if (a + b === 10) { const c = rolls[i + 2]; if (c == null) break; total += 10 + c; } // spare → 10 + next roll
      else total += a + b;                           // open frame
      i += 2;
    }
    cum.push(total);
  }
  return cum;
}

/** The running total of a (possibly incomplete) card — 0 if nothing is scorable yet. */
export function bowlTotal(rolls: readonly number[]): number { const c = bowlScore(rolls); return c.length ? c[c.length - 1]! : 0; }
