// 🪩 MOON CADET pinball — a pure, DETERMINISTIC fixed-tick table sim (an homage to the legendary
// Windows "3D Pinball: Space Cadet"). Table-LOCAL coords: x ∈ [0, PB_W] left→right, y ∈ [0, PB_H]
// top→bottom (+y = downhill toward the flippers; gravity is +y). Unlike golf (one impulse per shot),
// pinball is CONTINUOUS input — so the netcode streams tiny tick-stamped INPUT ops (flipper down at
// tick N, launch at tick N with power P; ~10 bytes each, at human key rates) and every near client
// re-sims the identical game from them. The host also heartbeats a small authoritative SNAPSHOT
// (ball + score + flippers) every few seconds so late arrivals join mid-ball and drift can't grow.
// The table LAYOUT lives HERE as data and the canvas renderer draws FROM it (the golf rule: physics
// and visuals can never drift apart). Math is plain f64 + Math.cos/sin/hypot — the same determinism
// contract golf's re-sim already relies on (see golf.test.ts reproducibility).

export const PB_W = 56;                 // table width  (units)
export const PB_H = 100;               // table height (units)
export const PB_BALL_R = 1.5;
export const PB_TICK_HZ = 120;         // fixed sim tick (inputs are stamped in ticks)
export const PINBALL_RELAY_R = 45;     // server relay radius around the machine

// ---- layout ------------------------------------------------------------------------------------
export const PB_LANE_X = 48.6;         // plunger-lane inner wall
export const PB_LANE_TOP = 30;         // lane wall top (the one-way gate sits here)
export const PB_HOME_X = 50.8;         // ball's resting spot on the plunger
export const PB_HOME_Y = 88.4;
export const PB_ARCH = { x: 28, y: 26, r: 25 };   // top arch (circle, upper half)
export const PB_DRAIN_Y = 94;          // below this (in the field) the ball is lost
export const PB_BALLS = 3;             // balls per game

export interface PBSeg { x0: number; y0: number; x1: number; y1: number; rest: number; oneWay?: boolean; kick?: number; ev?: number; score?: number; }
export interface PBDisc { x: number; y: number; r: number; rest: number; kick?: number; ev?: number; score?: number; }

// event codes (transient, per-step; renderer/audio cues + score attribution)
export const PB_EV_BUMP0 = 0, PB_EV_BUMP1 = 1, PB_EV_BUMP2 = 2, PB_EV_SLING_L = 3, PB_EV_SLING_R = 4,
  PB_EV_LANE = 5, PB_EV_LANES_ALL = 6, PB_EV_LAUNCH = 8, PB_EV_DRAIN = 9, PB_EV_GAMEOVER = 10,
  PB_EV_START = 11, PB_EV_BALL_READY = 12, PB_EV_NUDGE = 13;

// input op kinds (the wire vocabulary — protocol.ts encodes {kind, tick, arg})
export const PIN_START = 0, PIN_L_DOWN = 1, PIN_L_UP = 2, PIN_R_DOWN = 3, PIN_R_UP = 4,
  PIN_LAUNCH = 5, PIN_NUDGE = 6, PIN_END = 7;

// walls / arch / lane / slopes — the static segment set (built once; order irrelevant)
function buildSegs(): PBSeg[] {
  const s: PBSeg[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number): PBSeg => ({ x0, y0, x1, y1, rest: 0.5 });
  // the top arch: upper half of a circle, left wall → right wall (18 chords)
  const N = 18;
  for (let i = 0; i < N; i++) {
    const a0 = Math.PI - (Math.PI * i) / N, a1 = Math.PI - (Math.PI * (i + 1)) / N;
    s.push(wall(PB_ARCH.x + PB_ARCH.r * Math.cos(a0), PB_ARCH.y - PB_ARCH.r * Math.sin(a0),
      PB_ARCH.x + PB_ARCH.r * Math.cos(a1), PB_ARCH.y - PB_ARCH.r * Math.sin(a1)));
  }
  s.push(wall(3, 26, 3, 70));                    // left wall
  s.push(wall(53, 26, 53, 90));                  // right outer wall (lane's outside)
  s.push(wall(PB_LANE_X, PB_LANE_TOP, PB_LANE_X, 90)); // lane inner wall (both sides collide)
  s.push(wall(PB_LANE_X, 90, 53, 90));           // lane floor (the ball rests on it pre-launch)
  s.push({ x0: PB_LANE_X, y0: PB_LANE_TOP, x1: 53, y1: PB_LANE_TOP, rest: 0.35, oneWay: true }); // one-way gate: launch passes up, never back down
  s.push({ x0: 3, y0: 70, x1: 14.2, y1: 83.2, rest: 0.45 });        // left bottom slope → left flipper
  s.push({ x0: PB_LANE_X, y0: 70, x1: 37.4, y1: 83.2, rest: 0.45 }); // right bottom slope → right flipper
  // slingshots (from PB_SLINGS below — the renderer draws the SAME data, so they can't drift)
  for (const t of PB_SLINGS) {
    s.push({ x0: t.ax, y0: t.ay, x1: t.bx, y1: t.by, rest: 0.6, kick: 26, ev: t.ev, score: 10 }); // the kicker FACE
    s.push({ x0: t.ax, y0: t.ay, x1: t.cx, y1: t.cy, rest: 0.4 }); // plain edges: the ball can never
    s.push({ x0: t.cx, y0: t.cy, x1: t.bx, y1: t.by, rest: 0.4 }); // pocket inside the triangle body
  }
  return s;
}

// The two slingshot triangles, MIRRORED about the field's true centreline. The field spans the left
// wall (3) to the LANE wall (48.6), so centre = 25.8 — NOT PB_W/2 (the plunger lane eats the right
// edge). Mis-centring them squeezed the right inlane channel to 2.8 (< the 3.0 ball — impassable,
// user report); at ±11 from centre both channels clear ~5.0 against their slope walls.
export interface PBSlingTri { ax: number; ay: number; bx: number; by: number; cx: number; cy: number; ev: number; }
export const PB_FIELD_CX = (3 + PB_LANE_X) / 2; // 25.8
export const PB_SLINGS: readonly PBSlingTri[] = [
  { ax: 14.8, ay: 70, bx: 19.3, by: 78, cx: 14.8, cy: 78, ev: PB_EV_SLING_L },
  { ax: 36.8, ay: 70, bx: 32.3, by: 78, cx: 36.8, cy: 78, ev: PB_EV_SLING_R },
];
export const PB_SEGS: readonly PBSeg[] = buildSegs();

// (all centred on PB_FIELD_CX = 25.8, like the flippers/slopes/slings — the y offsets are the design)
export const PB_BUMPERS: readonly PBDisc[] = [
  { x: 17.8, y: 36, r: 4.0, rest: 0.7, kick: 40, ev: PB_EV_BUMP0, score: 100 },
  { x: 33.8, y: 33, r: 4.0, rest: 0.7, kick: 40, ev: PB_EV_BUMP1, score: 100 },
  { x: 25.8, y: 46, r: 4.0, rest: 0.7, kick: 40, ev: PB_EV_BUMP2, score: 100 },
];
export const PB_POSTS: readonly PBDisc[] = [        // rollover-lane guide posts
  { x: 21.8, y: 12.5, r: 0.9, rest: 0.5 }, { x: 29.8, y: 12.5, r: 0.9, rest: 0.5 },
];
export const PB_ROLLOVERS: readonly { x: number; y: number; r: number }[] = [ // sensors (no collision)
  { x: 17.8, y: 14, r: 2.2 }, { x: 25.8, y: 11.5, r: 2.2 }, { x: 33.8, y: 14, r: 2.2 },
];
export const PB_ROLLOVER_SCORE = 500, PB_ALL_LANES_BONUS = 5000;

// flippers — the drain gap is between the tip CAPSULES: center-gap − 2·PB_FLIP_R must exceed the
// ball's diameter or a dead ball wedges between the resting tips forever (caught by the drain test)
export const PB_FLIP_LEN = 8.9, PB_FLIP_R = 1.35;
export const PB_FLIP_L = { px: 14.8, py: 84.2, rest: 0.5, up: -0.42 };            // angles from +x
export const PB_FLIP_R_ = { px: 36.8, py: 84.2, rest: Math.PI - 0.5, up: Math.PI + 0.42 };
const FLIP_W = 26;                     // flipper angular speed (rad/s)

// dynamics
const GRAV = 62, DAMP = 0.12, MAX_V = 150;
const LAUNCH_MIN = 95, LAUNCH_MAX = 160;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---- state -------------------------------------------------------------------------------------
// mode: 0 attract · 1 ball ready on the plunger · 2 live · 3 game over
export interface PinballState {
  tick: number; mode: number; score: number; balls: number;
  bx: number; by: number; vx: number; vy: number;
  flipL: boolean; flipR: boolean; angL: number; angR: number;
  lanes: number;    // lit rollover bitmask (all 3 → bonus + reset)
  lanesIn: number;  // "ball currently inside sensor" bitmask (edge detection)
  events: number[]; // TRANSIENT: drained by the caller after stepping (derived deterministically)
}

export function newPinball(): PinballState {
  return {
    tick: 0, mode: 0, score: 0, balls: 0,
    bx: PB_HOME_X, by: PB_HOME_Y, vx: 0, vy: 0,
    flipL: false, flipR: false, angL: PB_FLIP_L.rest, angR: PB_FLIP_R_.rest,
    lanes: 0, lanesIn: 0, events: [],
  };
}

/** Apply one input op to the state (host: at the live tick; spectator: after fast-forwarding to op.tick). */
export function pinballOp(s: PinballState, kind: number, arg: number): void {
  switch (kind) {
    case PIN_START:
      s.mode = 1; s.score = 0; s.balls = PB_BALLS; s.lanes = 0; s.lanesIn = 0;
      s.bx = PB_HOME_X; s.by = PB_HOME_Y; s.vx = 0; s.vy = 0;
      s.events.push(PB_EV_START); break;
    case PIN_L_DOWN: s.flipL = true; break;
    case PIN_L_UP: s.flipL = false; break;
    case PIN_R_DOWN: s.flipR = true; break;
    case PIN_R_UP: s.flipR = false; break;
    case PIN_LAUNCH:
      if (s.mode === 1) { s.vy = -(LAUNCH_MIN + clamp(arg, 0, 1) * (LAUNCH_MAX - LAUNCH_MIN)); s.vx = 0; s.mode = 2; s.events.push(PB_EV_LAUNCH); }
      break;
    case PIN_NUDGE:
      if (s.mode === 2) { s.vx += 7 * clamp(arg, -1, 1); s.vy -= 5; s.events.push(PB_EV_NUDGE); }
      break;
    case PIN_END: {
      const st = newPinball(); Object.assign(s, { ...st, tick: s.tick }); break;
    }
  }
}

/** Advance n whole fixed ticks (each tick = 2–4 micro-substeps by speed, so a fast ball can't tunnel). */
export function pinballTicks(s: PinballState, n: number): void {
  for (let i = 0; i < n; i++) tickOnce(s);
}

function tickOnce(s: PinballState): void {
  s.tick++;
  const DT = 1 / PB_TICK_HZ;
  // flipper angles chase their target every tick (they animate even in attract/ready modes)
  const stepAng = (a: number, target: number): number => {
    const d = target - a, m = FLIP_W * DT;
    return Math.abs(d) <= m ? target : a + Math.sign(d) * m;
  };
  const prevL = s.angL, prevR = s.angR;
  s.angL = stepAng(s.angL, s.flipL ? PB_FLIP_L.up : PB_FLIP_L.rest);
  s.angR = stepAng(s.angR, s.flipR ? PB_FLIP_R_.up : PB_FLIP_R_.rest);
  const wL = (s.angL - prevL) / DT, wR = (s.angR - prevR) / DT; // actual angular velocity this tick

  if (s.mode !== 2) return; // ball only moves while live (home rest / attract / game over)

  const speed = Math.hypot(s.vx, s.vy);
  const sub = speed > 100 ? 4 : 2;
  const h = DT / sub;
  for (let k = 0; k < sub; k++) {
    // integrate
    s.vy += GRAV * h;
    const f = 1 - DAMP * h;
    s.vx *= f; s.vy *= f;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp > MAX_V) { const c = MAX_V / sp; s.vx *= c; s.vy *= c; }
    s.bx += s.vx * h; s.by += s.vy * h;

    // static segments
    for (const g of PB_SEGS) {
      if (g.oneWay && s.vy <= 0) continue; // the gate only stops a FALLING ball (launch passes underneath)
      collideSeg(s, g.x0, g.y0, g.x1, g.y1, g.rest, g.kick ?? 0, 0, 0, g.ev, g.score);
    }
    // bumpers + posts
    for (const d of PB_BUMPERS) collideDisc(s, d);
    for (const d of PB_POSTS) collideDisc(s, d);
    // flippers (moving capsules — surface velocity transfers into the ball)
    flipperHit(s, PB_FLIP_L.px, PB_FLIP_L.py, s.angL, wL);
    flipperHit(s, PB_FLIP_R_.px, PB_FLIP_R_.py, s.angR, wR);
  }

  // rollover sensors (edge-triggered: light on entering)
  for (let i = 0; i < PB_ROLLOVERS.length; i++) {
    const rv = PB_ROLLOVERS[i]!;
    const inside = Math.hypot(s.bx - rv.x, s.by - rv.y) < rv.r;
    const bit = 1 << i;
    if (inside && !(s.lanesIn & bit)) {
      s.lanesIn |= bit;
      if (!(s.lanes & bit)) {
        s.lanes |= bit; s.score += PB_ROLLOVER_SCORE; s.events.push(PB_EV_LANE);
        if (s.lanes === 0b111) { s.lanes = 0; s.score += PB_ALL_LANES_BONUS; s.events.push(PB_EV_LANES_ALL); }
      }
    } else if (!inside) s.lanesIn &= ~bit;
  }

  // drain
  if ((s.by > PB_DRAIN_Y && s.bx < PB_LANE_X) || s.by > PB_H - 2) {
    s.balls--; s.events.push(PB_EV_DRAIN);
    s.bx = PB_HOME_X; s.by = PB_HOME_Y; s.vx = 0; s.vy = 0; s.lanesIn = 0;
    if (s.balls > 0) { s.mode = 1; s.events.push(PB_EV_BALL_READY); }
    else { s.mode = 3; s.events.push(PB_EV_GAMEOVER); }
  }
}

// circle vs segment: push out along the normal, reflect vn (vs = surface velocity for moving parts)
function collideSeg(s: PinballState, x0: number, y0: number, x1: number, y1: number,
  rest: number, kick: number, vsx: number, vsy: number, ev?: number, score?: number): boolean {
  const ex = x1 - x0, ey = y1 - y0;
  const L2 = ex * ex + ey * ey; if (L2 === 0) return false;
  let t = ((s.bx - x0) * ex + (s.by - y0) * ey) / L2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = x0 + ex * t, cy = y0 + ey * t;
  let nx = s.bx - cx, ny = s.by - cy;
  const d = Math.hypot(nx, ny);
  if (d >= PB_BALL_R || d === 0) return false;
  nx /= d; ny /= d;
  s.bx = cx + nx * PB_BALL_R; s.by = cy + ny * PB_BALL_R;
  const rvn = (s.vx - vsx) * nx + (s.vy - vsy) * ny; // approach speed relative to the surface
  if (rvn < 0) {
    s.vx -= (1 + rest) * rvn * nx; s.vy -= (1 + rest) * rvn * ny;
    // a kicker only FIRES when struck with real speed — a slow graze is a passive rubber (otherwise a
    // ball resting against it gets re-energised every contact and can rattle in a pocket forever)
    if (kick > 0 && rvn < -6) {
      s.vx += nx * kick; s.vy += ny * kick;
      if (ev !== undefined) s.events.push(ev);
      if (score) s.score += score;
    }
  }
  return true;
}

function collideDisc(s: PinballState, d: PBDisc): void {
  let nx = s.bx - d.x, ny = s.by - d.y;
  const dist = Math.hypot(nx, ny), rr = d.r + PB_BALL_R;
  if (dist >= rr || dist === 0) return;
  nx /= dist; ny /= dist;
  s.bx = d.x + nx * rr; s.by = d.y + ny * rr;
  const vn = s.vx * nx + s.vy * ny;
  if (vn < 0) {
    s.vx -= (1 + d.rest) * vn * nx; s.vy -= (1 + d.rest) * vn * ny;
    if (d.kick) { s.vx += nx * d.kick; s.vy += ny * d.kick; }
    if (d.ev !== undefined) s.events.push(d.ev);
    if (d.score) s.score += d.score;
  }
}

// a flipper is a capsule from pivot to tip at angle `ang`; when rotating, the contact point's surface
// velocity (ω × r) rides into the reflection — that's what makes a well-timed flip LAUNCH the ball.
function flipperHit(s: PinballState, px: number, py: number, ang: number, w: number): void {
  const tx = px + PB_FLIP_LEN * Math.cos(ang), ty = py + PB_FLIP_LEN * Math.sin(ang);
  // closest point on the arm (same as collideSeg but we need t for the surface velocity)
  const ex = tx - px, ey = ty - py, L2 = ex * ex + ey * ey;
  let t = ((s.bx - px) * ex + (s.by - py) * ey) / L2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = px + ex * t, cy = py + ey * t;
  const d = Math.hypot(s.bx - cx, s.by - cy);
  if (d >= PB_FLIP_R + PB_BALL_R) return;
  const rx = cx - px, ry = cy - py;               // contact point relative to the pivot
  const vsx = -w * ry, vsy = w * rx;              // ω × r (2D)
  let nx = s.bx - cx, ny = s.by - cy;
  const dd = Math.hypot(nx, ny);
  if (dd === 0) return;
  nx /= dd; ny /= dd;
  s.bx = cx + nx * (PB_FLIP_R + PB_BALL_R); s.by = cy + ny * (PB_FLIP_R + PB_BALL_R);
  const rvn = (s.vx - vsx) * nx + (s.vy - vsy) * ny; // approach speed relative to the MOVING blade
  if (rvn < 0) { s.vx -= 1.35 * rvn * nx; s.vy -= 1.35 * rvn * ny; }
}

/** Map plunger hold-time (ms) to launch power 0..1 — lives here so host and tests agree. */
export function pinballPower(heldMs: number): number { return clamp(heldMs / 1400, 0.15, 1); }
