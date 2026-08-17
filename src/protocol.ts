import { quantizePos, dequantizePos, quantizeAngle, dequantizeAngle } from "./quantize.js";
import type { ControlMsg } from "./session.js";

/**
 * Binary wire protocol for the hot planes (presence + reaction). The control
 * plane (audio mix state) rides Colyseus's reliable channel separately -- it is
 * rare and must never share buffers with crowd traffic.
 *
 * Every message is a Uint8Array whose first byte is a MsgType tag.
 */

export enum MsgType {
  // client -> server
  Input = 1, // my position/heading this input tick
  Reaction = 2, // I triggered an emote
  Ping = 3, // clock sync probe
  Control = 4, // reliable control-plane message (JSON ControlMsg), both directions
  Note = 5, // a live instrument note on/off (the jam) -> server relays to nearby players
  SynthPatch = 6, // my current synth patch (params + mods) -> relayed so remotes hear MY sound
  Expr = 7, // live expression (pitch-bend/mod/glide) -> scheduled on the shared clock like notes
  ArrLive = 8, // "Go Live": broadcast my arrangement + transport so nearby players mirror it
  ArrEdit = 9, // Collab: a granted editor sends the full edited arrangement back to the live host
  ArrCtl = 16, // Collab: a granted editor drives the live host's TRANSPORT (play/pause/stop/seek/loop)
  Chat = 22, // a text chat line -> server broadcasts it to the whole lobby
  Levels = 24, // my stems' live levels per world slot (for the floor meter bars) -> relayed to nearby viewers
  Bball = 26, // a basketball throw (machine + origin + velocity + launch time) -> relayed to nearby players
  Profile = 28, // my profile (skin content-id, later username) -> relayed so others can fetch my skin from R2
  Reading = 31, // what I'm currently reading (book/paper id) -> relayed so others see my "now reading" cover
  Pool = 33, // a billiards shot (table + cue velocity) or rerack -> relayed so near players re-sim the same outcome
  PoolSync = 35, // the shooter's AUTHORITATIVE post-shot table state (balls + 8-ball game) -> everyone snaps to it
  Bowl = 37, // a bowling throw (lane + power/spin + rack mask) -> relayed so near players re-sim the same roll
  BowlSync = 39, // the bowler's AUTHORITATIVE board after a settled ball (scores + whose turn) -> everyone snaps to it
  Auth = 43, // FIRST client frame after open: the session token (kept out of the URL so proxies/tunnels can't log it)
  Golf = 44, // a mini-golf putt (hole + ball lie + angle/power) -> relayed so near players re-sim the same roll
  GolfSync = 46, // the putter's AUTHORITATIVE card after a settled ball (scores + whose turn + lie) -> everyone snaps to it
  Museum = 48, // 🕶 museum sublevel op (golden key taken / used on the lever) -> relayed so near players see it
  Pinball = 50, // 🪩 a pinball INPUT op (flip/launch/nudge, tick-stamped) -> relayed so near players re-sim the same game
  PinballSync = 52, // the player's authoritative snapshot (ball + score + flippers) -> late arrivals join mid-ball, drift can't grow
  Whack = 54, // 🔨 a whack-a-mole INPUT op (start/hit, tick-stamped) -> relayed so near players re-sim the same game
  WhackSync = 56, // the player's authoritative snapshot (seed + score + whack ticks) -> late arrivals join mid-game
  Kart = 58, // 🏎️ my kart state (~10Hz while driving: pos/heading/speed/lap) -> relayed so near players render my kart
  KartEvt = 60, // 🏎️ a kart EVENT (enter/leave/race-start/finish, shared-clock stamped) -> relayed around the track

  // server -> client
  Snapshot = 10, // batched neighbour positions for this server tick
  ReactionBatch = 11, // batched emotes that fired this tick
  CrowdAggregate = 12, // far-crowd density (Event mode AoI overflow)
  Pong = 13, // clock sync reply
  Welcome = 14, // your assigned id + server epoch
  NoteRelay = 15, // a note another player played (forwarded), to render on their voice
  SynthPatchRelay = 17, // another player's synth patch (forwarded), to set up their voice
  ExprRelay = 18, // another player's expression (forwarded), applied at its shared-time stamp
  ArrLiveRelay = 19, // another player's live arrangement (forwarded), to mirror read-only
  ArrEditRelay = 20, // a granted editor's edited arrangement (forwarded to the host)
  ArrCtlRelay = 21, // a granted editor's transport command (forwarded to the host)
  ChatRelay = 23, // a chat line from another player (forwarded), tagged with their id
  LevelsRelay = 25, // another player's per-slot stem levels (forwarded), for their floor meter bars
  BballRelay = 27, // another player's basketball throw (forwarded), to simulate the same parabola
  ProfileRelay = 29, // another player's profile (forwarded), tagged with their id
  Downgraded = 30, // server -> client: your account signed in elsewhere -> you're now a GUEST (carries the new guest ownerKey)
  ReadingRelay = 32, // another player's "now reading" state (forwarded), tagged with their id
  PoolRelay = 34, // another player's billiards shot/rerack (forwarded), to re-sim the same outcome
  PoolSyncRelay = 36, // the authoritative post-shot table state (forwarded), tagged with the shooter's id
  BowlRelay = 38, // another player's bowling throw (forwarded), to re-sim the same roll
  BowlSyncRelay = 40, // the authoritative bowling board (forwarded), tagged with the bowler's id
  Lift = 41, // 🛗 hidden descent elevator control: summon / ascend, anchored to the shared clock -> relayed nearby
  LiftRelay = 42, // another player's elevator control event (forwarded), tagged with their id
  GolfRelay = 45, // another player's mini-golf putt (forwarded), to re-sim the same roll
  GolfSyncRelay = 47, // the authoritative golf card (forwarded), tagged with the putter's id
  MuseumRelay = 49, // another player's museum sublevel op (forwarded), tagged with their id
  PinballRelay = 51, // another player's pinball input op (forwarded), to re-sim the same game
  PinballSyncRelay = 53, // the authoritative pinball snapshot (forwarded), tagged with the player's id
  WhackRelay = 55, // another player's whack-a-mole input op (forwarded), to re-sim the same game
  WhackSyncRelay = 57, // the authoritative whack-a-mole snapshot (forwarded), tagged with the player's id
  KartRelay = 59, // another player's kart state (forwarded), to render + interpolate their kart
  KartEvtRelay = 61, // another player's kart event (forwarded), tagged with their id
}

// ---- 🕶 Museum sublevel ops (tiny, sparse; like Lift) ----------------------
export const MUSEUM_KEY_TAKE = 0, MUSEUM_KEY_USE = 1;
export interface MuseumOp { op: number; }
export interface MuseumRelayEvent extends MuseumOp { id: number; }
export function encodeMuseum(e: MuseumOp): Uint8Array {
  return new Writer(2).u8(MsgType.Museum).u8(e.op & 0xff).done();
}
export function decodeMuseum(data: ArrayBuffer | Uint8Array): MuseumOp {
  const r = new Reader(data); r.u8();
  return { op: r.u8() };
}
export function encodeMuseumRelay(id: number, e: MuseumOp): Uint8Array {
  return new Writer(4).u8(MsgType.MuseumRelay).u16(id).u8(e.op & 0xff).done();
}
export function decodeMuseumRelay(data: ArrayBuffer | Uint8Array): MuseumRelayEvent {
  const r = new Reader(data); r.u8();
  return { id: r.u16(), op: r.u8() };
}

/** 🛗 Hidden descent elevator control event. `kind` 0 = summon (start the rise), 1 = ascend (start the trip up);
 *  `atMs` is the shared-clock anchor every client animates the platform from (deterministic, zero per-frame bytes). */
export const LIFT_SUMMON = 0, LIFT_ASCEND = 1;
export interface LiftEvent { kind: number; atMs: number; }
export interface LiftRelayEvent extends LiftEvent { id: number; }
export function encodeLift(e: LiftEvent): Uint8Array {
  return new Writer(1 + 1 + 8).u8(MsgType.Lift).u8(e.kind & 0xff).f64(e.atMs).done();
}
export function decodeLift(data: ArrayBuffer | Uint8Array): LiftEvent {
  const r = new Reader(data); r.u8();
  return { kind: r.u8(), atMs: r.f64() };
}
export function encodeLiftRelay(id: number, e: LiftEvent): Uint8Array {
  return new Writer(1 + 2 + 1 + 8).u8(MsgType.LiftRelay).u16(id).u8(e.kind & 0xff).f64(e.atMs).done();
}
export function decodeLiftRelay(data: ArrayBuffer | Uint8Array): LiftRelayEvent {
  const r = new Reader(data); r.u8();
  return { id: r.u16(), kind: r.u8(), atMs: r.f64() };
}

/** Server -> client: this account just signed in on another device, so THIS session is downgraded to a guest
 *  (it stays connected — no disconnect). Carries the new guest ownerKey the client should adopt. Sent as a
 *  data frame (not a close code) because close codes don't survive a dev proxy / tunnel. */
export function encodeDowngraded(guestKey: string): Uint8Array {
  const k = _enc.encode(guestKey.slice(0, 80));
  return new Writer(1 + 2 + k.length).u8(MsgType.Downgraded).u16(k.length).bytes(k).done();
}
export function decodeDowngraded(data: ArrayBuffer | Uint8Array): { guestKey: string } {
  const r = new Reader(data); r.u8();
  const n = r.remaining >= 2 ? r.u16() : 0;
  return { guestKey: n ? _dec.decode(r.bytes(n)) : "" };
}

/** Client -> server, FIRST frame after open: the session token. Keeping it out of the ws URL means
 *  proxies/tunnels/access logs never see it (query strings get logged; message bodies don't). An empty
 *  token means guest. The gateway defers `room.join` until this arrives (or a short timeout -> guest). */
export function encodeAuth(token: string): Uint8Array {
  const t = _enc.encode(token.slice(0, 256));
  return new Writer(1 + 2 + t.length).u8(MsgType.Auth).u16(t.length).bytes(t).done();
}
export function decodeAuth(data: ArrayBuffer | Uint8Array): { token: string } {
  const r = new Reader(data); r.u8();
  const n = r.remaining >= 2 ? Math.min(r.u16(), r.remaining) : 0;
  return { token: n ? _dec.decode(r.bytes(n)) : "" };
}

/** `on` field values for Note/NoteRelay. */
export const NOTE_OFF = 0;
export const NOTE_ON = 1;
export const NOTE_ALL_OFF = 2; // release everything for this player (sent on disconnect; note/vel ignored)
export const NOTE_AFTERTOUCH = 3; // live expression on a HELD note: set its level (vel), no re-attack

// ---- low level cursor over a DataView -------------------------------------

class Writer {
  private buf: ArrayBuffer;
  private view: DataView;
  private off = 0;
  constructor(capacity: number) {
    this.buf = new ArrayBuffer(capacity);
    this.view = new DataView(this.buf);
  }
  u8(v: number) { this.view.setUint8(this.off, v); this.off += 1; return this; }
  i16(v: number) { this.view.setInt16(this.off, v, true); this.off += 2; return this; }
  u16(v: number) { this.view.setUint16(this.off, v, true); this.off += 2; return this; }
  u32(v: number) { this.view.setUint32(this.off, v, true); this.off += 4; return this; }
  f32(v: number) { this.view.setFloat32(this.off, v, true); this.off += 4; return this; }
  f64(v: number) { this.view.setFloat64(this.off, v, true); this.off += 8; return this; }
  bytes(b: Uint8Array) { new Uint8Array(this.buf, this.off, b.length).set(b); this.off += b.length; return this; }
  done(): Uint8Array { return new Uint8Array(this.buf, 0, this.off); }
}

class Reader {
  private view: DataView;
  private off = 0;
  constructor(data: ArrayBuffer | Uint8Array) {
    this.view = data instanceof Uint8Array
      ? new DataView(data.buffer, data.byteOffset, data.byteLength)
      : new DataView(data);
  }
  u8() { const v = this.view.getUint8(this.off); this.off += 1; return v; }
  i16() { const v = this.view.getInt16(this.off, true); this.off += 2; return v; }
  u16() { const v = this.view.getUint16(this.off, true); this.off += 2; return v; }
  u32() { const v = this.view.getUint32(this.off, true); this.off += 4; return v; }
  f32() { const v = this.view.getFloat32(this.off, true); this.off += 4; return v; }
  f64() { const v = this.view.getFloat64(this.off, true); this.off += 8; return v; }
  bytes(n: number) { const b = new Uint8Array(this.view.buffer, this.view.byteOffset + this.off, n); this.off += n; return b; }
  get remaining() { return this.view.byteLength - this.off; }
}

export function msgType(data: ArrayBuffer | Uint8Array): MsgType {
  return data instanceof Uint8Array
    ? data[0]!
    : new DataView(data).getUint8(0);
}

// ---- Control (both directions): tag u8 + UTF-8 JSON --------------------------
// The control plane is rare and tiny, so JSON keeps it flexible/future-proof for
// new media kinds without touching the wire format.

const _enc = new TextEncoder();
const _dec = new TextDecoder();

export function encodeControl(msg: ControlMsg): Uint8Array {
  const json = _enc.encode(JSON.stringify(msg));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.Control;
  out.set(json, 1);
  return out;
}

export function decodeControl(data: ArrayBuffer | Uint8Array): ControlMsg {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ControlMsg;
}

/**
 * Build a `<XRelay>` frame by BYTE-SPLICING the sender's id into an inbound JSON payload, instead of the
 * old `encodeXRelay(id, decodeX(data))` full JSON.parse + re-stringify. The server never inspects these
 * payloads, and a 1 MB ArrLive parse per relay was pure tick-loop CPU (and a DoS lever). The client's
 * encoder produced `{...}` via JSON.stringify, so `{"id":N,` + payload-minus-leading-`{` is byte-identical
 * to what the stringify path emitted (duplicate-`id` payloads also parse the same: last key wins, matching
 * the old `{ id, ...payload }` spread overwrite). `body` is the frame body AFTER the 1-byte type.
 * Returns null for anything not starting with `{` — parse-as-validation is gone, so the caller drops those
 * (receivers additionally guard their JSON.parse).
 */
export function spliceRelay(relayType: MsgType, id: number, body: Uint8Array): Uint8Array | null {
  if (body.length < 2 || body[0] !== 0x7b /* '{' */) return null;
  const prefix = _enc.encode(body.length === 2 ? `{"id":${id}` : `{"id":${id},`); // `{}` -> `{"id":N}`
  const rest = body.subarray(1);
  const out = new Uint8Array(1 + prefix.length + rest.length);
  out[0] = relayType;
  out.set(prefix, 1);
  out.set(rest, 1 + prefix.length);
  return out;
}

// ---- player state structs -------------------------------------------------

export interface PlayerState {
  id: number;
  x: number; // meters
  z: number; // meters
  heading: number; // radians
  y: number; // world height in meters (0 = surface ground; jumps go up, stairs/descent go NEGATIVE — down to −60)
}

// Vertical position rides the SAME int16 quantizer as x/z. It was a u8 over a fixed [−32, 10] window, which
// silently CLAMPED anyone below −32 — the descent surveillance room moved to −60 m, so two players down there
// each saw the other pinned at −32 (inside the rock, invisible from the room). i16 costs one extra byte per
// player but keeps remote jumps perfectly smooth and never needs re-windowing when the world grows deeper.

// ---- Input (client -> server): 8 bytes ------------------------------------

export function encodeInput(x: number, z: number, heading: number, y = 0): Uint8Array {
  return new Writer(8)
    .u8(MsgType.Input)
    .i16(quantizePos(x))
    .i16(quantizePos(z))
    .u8(quantizeAngle(heading))
    .i16(quantizePos(y))
    .done();
}

export function decodeInput(data: ArrayBuffer | Uint8Array): Omit<PlayerState, "id"> {
  const r = new Reader(data);
  r.u8();
  return {
    x: dequantizePos(r.i16()),
    z: dequantizePos(r.i16()),
    heading: dequantizeAngle(r.u8()),
    y: dequantizePos(r.i16()),
  };
}

// ---- Reaction (client -> server): 2 bytes ---------------------------------

export function encodeReaction(emote: number): Uint8Array {
  return new Writer(2).u8(MsgType.Reaction).u8(emote).done();
}

export function decodeReaction(data: ArrayBuffer | Uint8Array): number {
  const r = new Reader(data);
  return r.u8() === MsgType.Reaction ? r.u8() : 0;
}

// ---- Note (the live jam) --------------------------------------------------
// client -> server: 12 bytes (tag u8 | note u8 | on u8 | vel u8 | atSharedMs f64)
// server -> client: 14 bytes (tag u8 | playerId u16 | note u8 | on u8 | vel u8 | atSharedMs f64)
// `atSharedMs` is the shared-clock time the note should SOUND (sender stamps now+lookahead),
// so every client schedules it to fire at the same real instant. note/on/vel are 0..255.

export interface NoteEventWire { note: number; on: number; vel: number; atSharedMs: number; }
export interface NoteRelayEvent extends NoteEventWire { id: number; }

export function encodeNote(note: number, on: number, vel: number, atSharedMs: number): Uint8Array {
  return new Writer(12).u8(MsgType.Note).u8(note & 0xff).u8(on & 0xff).u8(vel & 0xff).f64(atSharedMs).done();
}

export function decodeNote(data: ArrayBuffer | Uint8Array): NoteEventWire {
  const r = new Reader(data); r.u8();
  return { note: r.u8(), on: r.u8(), vel: r.u8(), atSharedMs: r.f64() };
}

export function encodeNoteRelay(id: number, note: number, on: number, vel: number, atSharedMs: number): Uint8Array {
  return new Writer(14).u8(MsgType.NoteRelay).u16(id).u8(note & 0xff).u8(on & 0xff).u8(vel & 0xff).f64(atSharedMs).done();
}

export function decodeNoteRelay(data: ArrayBuffer | Uint8Array): NoteRelayEvent {
  const r = new Reader(data); r.u8();
  return { id: r.u16(), note: r.u8(), on: r.u8(), vel: r.u8(), atSharedMs: r.f64() };
}

// ---- Basketball throw (the arcade) -------------------------------------------
// A single throw fully determines the ball's flight (deterministic parabola under shared gravity), so we send
// ONE tiny event at release — machine + launch origin + initial velocity + the shared-clock launch time — and
// every near client re-simulates the identical arc. No per-frame ball streaming. Spatial values are f32 (ample
// for ±200m positions / ~20 m/s velocities); `launchMs` is f64 shared-clock time so all clients agree on phase.
// client->server: 34 bytes (tag | machine u8 | ox oy oz vx vy vz f32 | launchMs f64)
// server->client: 36 bytes (same, with playerId u16 after the tag)

export interface BballThrow { machine: number; ox: number; oy: number; oz: number; vx: number; vy: number; vz: number; launchMs: number; }
export interface BballShotEvent extends BballThrow { id: number; }

export function encodeBball(t: BballThrow): Uint8Array {
  return new Writer(1 + 1 + 6 * 4 + 8).u8(MsgType.Bball).u8(t.machine & 0xff)
    .f32(t.ox).f32(t.oy).f32(t.oz).f32(t.vx).f32(t.vy).f32(t.vz).f64(t.launchMs).done();
}
export function decodeBball(data: ArrayBuffer | Uint8Array): BballThrow {
  const r = new Reader(data); r.u8();
  const machine = r.u8();
  return { machine, ox: r.f32(), oy: r.f32(), oz: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(), launchMs: r.f64() };
}
export function encodeBballRelay(id: number, t: BballThrow): Uint8Array {
  return new Writer(1 + 2 + 1 + 6 * 4 + 8).u8(MsgType.BballRelay).u16(id).u8(t.machine & 0xff)
    .f32(t.ox).f32(t.oy).f32(t.oz).f32(t.vx).f32(t.vy).f32(t.vz).f64(t.launchMs).done();
}
export function decodeBballRelay(data: ArrayBuffer | Uint8Array): BballShotEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16(), machine = r.u8();
  return { id, machine, ox: r.f32(), oy: r.f32(), oz: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(), launchMs: r.f64() };
}

// ---- Pool (billiards) shot: table + cue-ball velocity (table-local) + a kind (0 = shot, 1 = rerack). All clients
// re-simulate the same deterministic outcome from this one event (no per-frame ball streaming). ----
export interface PoolShot { table: number; kind: number; vx: number; vz: number; shotMs: number; }
export interface PoolShotEvent extends PoolShot { id: number; }
export function encodePool(t: PoolShot): Uint8Array {
  return new Writer(1 + 1 + 1 + 2 * 4 + 8).u8(MsgType.Pool).u8(t.table & 0xff).u8(t.kind & 0xff).f32(t.vx).f32(t.vz).f64(t.shotMs).done();
}
export function decodePool(data: ArrayBuffer | Uint8Array): PoolShot {
  const r = new Reader(data); r.u8();
  return { table: r.u8(), kind: r.u8(), vx: r.f32(), vz: r.f32(), shotMs: r.f64() };
}
export function encodePoolRelay(id: number, t: PoolShot): Uint8Array {
  return new Writer(1 + 2 + 1 + 1 + 2 * 4 + 8).u8(MsgType.PoolRelay).u16(id).u8(t.table & 0xff).u8(t.kind & 0xff).f32(t.vx).f32(t.vz).f64(t.shotMs).done();
}
export function decodePoolRelay(data: ArrayBuffer | Uint8Array): PoolShotEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, table: r.u8(), kind: r.u8(), vx: r.f32(), vz: r.f32(), shotMs: r.f64() };
}

// ---- PoolSync: the shooter's authoritative table state after a shot settles. Fixed 16 balls (array index = ball id:
// 0 = cue, 1–15 = object balls). Everyone SNAPS to this, so the two views can never disagree. ----
export interface PoolSyncBall { x: number; z: number; sunk: number; } // index = ball id
export interface PoolSyncState { table: number; turn: number; g0: number; g1: number; phase: number; winner: number; foul: number; balls: PoolSyncBall[]; }
export interface PoolSyncEvent extends PoolSyncState { id: number; }
const POOL_SYNC_BALLS = 16;
function writeSyncBody(w: Writer, s: PoolSyncState): Uint8Array {
  w.u8(s.table & 0xff).u8(s.turn & 0xff).u8(s.g0 & 0xff).u8(s.g1 & 0xff).u8(s.phase & 0xff).u8(s.winner & 0xff).u8(s.foul & 0xff);
  for (let i = 0; i < POOL_SYNC_BALLS; i++) { const b = s.balls[i] ?? { x: 0, z: 0, sunk: 1 }; w.f32(b.x).f32(b.z).u8(b.sunk & 0xff); }
  return w.done();
}
function readSyncBody(r: Reader): PoolSyncState {
  const table = r.u8(), turn = r.u8(), g0 = r.u8(), g1 = r.u8(), phase = r.u8(), winner = r.u8(), foul = r.u8();
  const balls: PoolSyncBall[] = [];
  for (let i = 0; i < POOL_SYNC_BALLS; i++) balls.push({ x: r.f32(), z: r.f32(), sunk: r.u8() });
  return { table, turn, g0, g1, phase, winner, foul, balls };
}
export function encodePoolSync(s: PoolSyncState): Uint8Array {
  return writeSyncBody(new Writer(1 + 7 + POOL_SYNC_BALLS * 9).u8(MsgType.PoolSync), s);
}
export function decodePoolSync(data: ArrayBuffer | Uint8Array): PoolSyncState {
  const r = new Reader(data); r.u8();
  return readSyncBody(r);
}
export function encodePoolSyncRelay(id: number, s: PoolSyncState): Uint8Array {
  return writeSyncBody(new Writer(1 + 2 + 7 + POOL_SYNC_BALLS * 9).u8(MsgType.PoolSyncRelay).u16(id), s);
}
export function decodePoolSyncRelay(data: ArrayBuffer | Uint8Array): PoolSyncEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, ...readSyncBody(r) };
}

// ---- Bowling (one-shooter-authoritative, like pool) -----------------------
// A throw is fully determined by (power, spin) on a known rack, and the sim is deterministic — so we broadcast a tiny
// SHOT (lane + power + spin + the 10-bit standing-pin mask) and every near client re-sims the same roll. After the ball
// settles the bowler broadcasts the authoritative BOARD (per-bowler rolls + whose turn) so every scoreboard agrees.

export interface BowlShot { lane: number; power: number; spin: number; mask: number; } // mask = bit i set ⇒ pin i standing
export interface BowlShotEvent extends BowlShot { id: number; }

export function encodeBowl(t: BowlShot): Uint8Array {
  return new Writer(1 + 1 + 4 + 4 + 2).u8(MsgType.Bowl).u8(t.lane & 0xff).f32(t.power).f32(t.spin).u16(t.mask & 0xffff).done();
}
export function decodeBowl(data: ArrayBuffer | Uint8Array): BowlShot {
  const r = new Reader(data); r.u8();
  return { lane: r.u8(), power: r.f32(), spin: r.f32(), mask: r.u16() };
}
export function encodeBowlRelay(id: number, t: BowlShot): Uint8Array {
  return new Writer(1 + 2 + 1 + 4 + 4 + 2).u8(MsgType.BowlRelay).u16(id).u8(t.lane & 0xff).f32(t.power).f32(t.spin).u16(t.mask & 0xffff).done();
}
export function decodeBowlRelay(data: ArrayBuffer | Uint8Array): BowlShotEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, lane: r.u8(), power: r.f32(), spin: r.f32(), mask: r.u16() };
}

export interface BowlSyncState { lane: number; mode: number; cur: number; frame: number; ball: number; over: number; flash: number; cards: number[][]; } // flash: 0 none · 1 strike · 2 spare (transient celebration)
export interface BowlSyncEvent extends BowlSyncState { id: number; }

function bowlSyncSize(s: BowlSyncState, head: number): number { let n = head + 8; for (const c of s.cards) n += 1 + Math.min(c.length, 63); return n; }
function writeBowlBody(w: Writer, s: BowlSyncState): Uint8Array {
  w.u8(s.lane & 0xff).u8(s.mode & 0xff).u8(s.cur & 0xff).u8(s.frame & 0xff).u8(s.ball & 0xff).u8(s.over & 0xff).u8(s.flash & 0xff).u8(s.cards.length & 0xff);
  for (const c of s.cards) { const m = Math.min(c.length, 63); w.u8(m); for (let i = 0; i < m; i++) w.u8(c[i]! & 0xff); }
  return w.done();
}
function readBowlBody(r: Reader): BowlSyncState {
  const lane = r.u8(), mode = r.u8(), cur = r.u8(), frame = r.u8(), ball = r.u8(), over = r.u8(), flash = r.u8(), nc = r.u8();
  const cards: number[][] = [];
  for (let i = 0; i < nc; i++) { const m = r.u8(), c: number[] = []; for (let j = 0; j < m; j++) c.push(r.u8()); cards.push(c); }
  return { lane, mode, cur, frame, ball, over, flash, cards };
}
export function encodeBowlSync(s: BowlSyncState): Uint8Array { return writeBowlBody(new Writer(bowlSyncSize(s, 1)).u8(MsgType.BowlSync), s); }
export function decodeBowlSync(data: ArrayBuffer | Uint8Array): BowlSyncState { const r = new Reader(data); r.u8(); return readBowlBody(r); }
export function encodeBowlSyncRelay(id: number, s: BowlSyncState): Uint8Array { return writeBowlBody(new Writer(bowlSyncSize(s, 3)).u8(MsgType.BowlSyncRelay).u16(id), s); }
export function decodeBowlSyncRelay(data: ArrayBuffer | Uint8Array): BowlSyncEvent { const r = new Reader(data); r.u8(); const id = r.u16(); return { id, ...readBowlBody(r) }; }

// ---- Mini-golf (one-shooter-authoritative, like bowling) ------------------
// A putt is fully determined by (hole, ball lie, angle, power) and the sim is deterministic — so we broadcast a tiny
// SHOT and every near client re-sims the same roll. After the ball settles the putter broadcasts the authoritative
// CARD (per-player strokes + whose turn + where the ball lies) so every scoreboard agrees.

export interface GolfShot { hole: number; bx: number; bz: number; angle: number; power: number; } // (bx,bz) = the lie, hole-local
export interface GolfShotEvent extends GolfShot { id: number; }

export function encodeGolf(t: GolfShot): Uint8Array {
  return new Writer(1 + 1 + 16).u8(MsgType.Golf).u8(t.hole & 0xff).f32(t.bx).f32(t.bz).f32(t.angle).f32(t.power).done();
}
export function decodeGolf(data: ArrayBuffer | Uint8Array): GolfShot {
  const r = new Reader(data); r.u8();
  return { hole: r.u8(), bx: r.f32(), bz: r.f32(), angle: r.f32(), power: r.f32() };
}
export function encodeGolfRelay(id: number, t: GolfShot): Uint8Array {
  return new Writer(1 + 2 + 1 + 16).u8(MsgType.GolfRelay).u16(id).u8(t.hole & 0xff).f32(t.bx).f32(t.bz).f32(t.angle).f32(t.power).done();
}
export function decodeGolfRelay(data: ArrayBuffer | Uint8Array): GolfShotEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, hole: r.u8(), bx: r.f32(), bz: r.f32(), angle: r.f32(), power: r.f32() };
}

// cards[i] = player i's strokes per COMPLETED hole; `stroke` = strokes already taken on the live hole by `cur`.
// flash: 0 none · 1 hole-in-one · 2 under par (transient celebration). (bx,bz) = where the live ball lies.
export interface GolfSyncState { mode: number; cur: number; hole: number; stroke: number; over: number; flash: number; bx: number; bz: number; cards: number[][]; }
export interface GolfSyncEvent extends GolfSyncState { id: number; }

function golfSyncSize(s: GolfSyncState, head: number): number { let n = head + 7 + 8; for (const c of s.cards) n += 1 + Math.min(c.length, 9); return n; }
function writeGolfBody(w: Writer, s: GolfSyncState): Uint8Array {
  w.u8(s.mode & 0xff).u8(s.cur & 0xff).u8(s.hole & 0xff).u8(s.stroke & 0xff).u8(s.over & 0xff).u8(s.flash & 0xff).f32(s.bx).f32(s.bz).u8(s.cards.length & 0xff);
  for (const c of s.cards) { const m = Math.min(c.length, 9); w.u8(m); for (let i = 0; i < m; i++) w.u8(c[i]! & 0xff); }
  return w.done();
}
function readGolfBody(r: Reader): GolfSyncState {
  const mode = r.u8(), cur = r.u8(), hole = r.u8(), stroke = r.u8(), over = r.u8(), flash = r.u8(), bx = r.f32(), bz = r.f32(), nc = r.u8();
  const cards: number[][] = [];
  for (let i = 0; i < nc; i++) { const m = r.u8(), c: number[] = []; for (let j = 0; j < m; j++) c.push(r.u8()); cards.push(c); }
  return { mode, cur, hole, stroke, over, flash, bx, bz, cards };
}
export function encodeGolfSync(s: GolfSyncState): Uint8Array { return writeGolfBody(new Writer(golfSyncSize(s, 1)).u8(MsgType.GolfSync), s); }
export function decodeGolfSync(data: ArrayBuffer | Uint8Array): GolfSyncState { const r = new Reader(data); r.u8(); return readGolfBody(r); }
export function encodeGolfSyncRelay(id: number, s: GolfSyncState): Uint8Array { return writeGolfBody(new Writer(golfSyncSize(s, 3)).u8(MsgType.GolfSyncRelay).u16(id), s); }
export function decodeGolfSyncRelay(data: ArrayBuffer | Uint8Array): GolfSyncEvent { const r = new Reader(data); r.u8(); const id = r.u16(); return { id, ...readGolfBody(r) }; }

// ---- 🪩 Pinball (continuous-input re-sim: tick-stamped ops + snapshot heartbeat) -------------------
// Unlike golf's one-impulse shots, pinball streams every INPUT (flipper down/up, launch, nudge) with
// its sim tick — near clients apply them to the same deterministic table (shared/pinball.ts) and stay
// in lockstep. The player heartbeats a small authoritative SNAPSHOT so late arrivals join mid-ball.

export interface PinballOpMsg { kind: number; tick: number; arg: number; }
export interface PinballOpEvent extends PinballOpMsg { id: number; }

export function encodePinball(e: PinballOpMsg): Uint8Array {
  return new Writer(1 + 1 + 4 + 4).u8(MsgType.Pinball).u8(e.kind & 0xff).u32(e.tick >>> 0).f32(e.arg).done();
}
export function decodePinball(data: ArrayBuffer | Uint8Array): PinballOpMsg {
  const r = new Reader(data); r.u8();
  return { kind: r.u8(), tick: r.u32(), arg: r.f32() };
}
export function encodePinballRelay(id: number, e: PinballOpMsg): Uint8Array {
  return new Writer(1 + 2 + 1 + 4 + 4).u8(MsgType.PinballRelay).u16(id).u8(e.kind & 0xff).u32(e.tick >>> 0).f32(e.arg).done();
}
export function decodePinballRelay(data: ArrayBuffer | Uint8Array): PinballOpEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, kind: r.u8(), tick: r.u32(), arg: r.f32() };
}

// flags: bit0 = left flipper held · bit1 = right flipper held
export interface PinballSyncState {
  tick: number; score: number; mode: number; balls: number; lanes: number; flags: number;
  bx: number; by: number; vx: number; vy: number; angL: number; angR: number;
}
export interface PinballSyncEvent extends PinballSyncState { id: number; }

function writePinballBody(w: Writer, s: PinballSyncState): Uint8Array {
  w.u32(s.tick >>> 0).u32(s.score >>> 0).u8(s.mode & 0xff).u8(s.balls & 0xff).u8(s.lanes & 0xff).u8(s.flags & 0xff);
  w.f32(s.bx).f32(s.by).f32(s.vx).f32(s.vy).f32(s.angL).f32(s.angR);
  return w.done();
}
function readPinballBody(r: Reader): PinballSyncState {
  return {
    tick: r.u32(), score: r.u32(), mode: r.u8(), balls: r.u8(), lanes: r.u8(), flags: r.u8(),
    bx: r.f32(), by: r.f32(), vx: r.f32(), vy: r.f32(), angL: r.f32(), angR: r.f32(),
  };
}
const PB_SYNC_BODY = 4 + 4 + 4 + 24;
export function encodePinballSync(s: PinballSyncState): Uint8Array { return writePinballBody(new Writer(1 + PB_SYNC_BODY).u8(MsgType.PinballSync), s); }
export function decodePinballSync(data: ArrayBuffer | Uint8Array): PinballSyncState { const r = new Reader(data); r.u8(); return readPinballBody(r); }
export function encodePinballSyncRelay(id: number, s: PinballSyncState): Uint8Array { return writePinballBody(new Writer(3 + PB_SYNC_BODY).u8(MsgType.PinballSyncRelay).u16(id), s); }
export function decodePinballSyncRelay(data: ArrayBuffer | Uint8Array): PinballSyncEvent { const r = new Reader(data); r.u8(); const id = r.u16(); return { id, ...readPinballBody(r) }; }

// ---- 🔨 Whack-a-mole (same continuous-input re-sim contract as pinball; the mole schedule is a pure
// function of (seed, tick), so the snapshot needs only seed + score + per-hole whack ticks) ---------

export interface WhackOpMsg { kind: number; tick: number; arg: number; }
export interface WhackOpEvent extends WhackOpMsg { id: number; }

export function encodeWhack(e: WhackOpMsg): Uint8Array {
  return new Writer(1 + 1 + 4 + 4).u8(MsgType.Whack).u8(e.kind & 0xff).u32(e.tick >>> 0).f32(e.arg).done();
}
export function decodeWhack(data: ArrayBuffer | Uint8Array): WhackOpMsg {
  const r = new Reader(data); r.u8();
  return { kind: r.u8(), tick: r.u32(), arg: r.f32() };
}
export function encodeWhackRelay(id: number, e: WhackOpMsg): Uint8Array {
  return new Writer(1 + 2 + 1 + 4 + 4).u8(MsgType.WhackRelay).u16(id).u8(e.kind & 0xff).u32(e.tick >>> 0).f32(e.arg).done();
}
export function decodeWhackRelay(data: ArrayBuffer | Uint8Array): WhackOpEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, kind: r.u8(), tick: r.u32(), arg: r.f32() };
}

export interface WhackSyncState {
  tick: number; mode: number; seed: number; startTick: number; score: number;
  whacked: number[]; // 9 per-hole whack ticks (game-time)
}
export interface WhackSyncEvent extends WhackSyncState { id: number; }

function writeWhackBody(w: Writer, s: WhackSyncState): Uint8Array {
  w.u32(s.tick >>> 0).u8(s.mode & 0xff).u32(s.seed >>> 0).u32(s.startTick >>> 0).u32(s.score >>> 0);
  for (let i = 0; i < 9; i++) w.u32((s.whacked[i] ?? 0) >>> 0);
  return w.done();
}
function readWhackBody(r: Reader): WhackSyncState {
  const tick = r.u32(), mode = r.u8(), seed = r.u32(), startTick = r.u32(), score = r.u32();
  const whacked: number[] = [];
  for (let i = 0; i < 9; i++) whacked.push(r.u32());
  return { tick, mode, seed, startTick, score, whacked };
}
const WK_SYNC_BODY = 4 + 1 + 4 + 4 + 4 + 36;
export function encodeWhackSync(s: WhackSyncState): Uint8Array { return writeWhackBody(new Writer(1 + WK_SYNC_BODY).u8(MsgType.WhackSync), s); }
export function decodeWhackSync(data: ArrayBuffer | Uint8Array): WhackSyncState { const r = new Reader(data); r.u8(); return readWhackBody(r); }
export function encodeWhackSyncRelay(id: number, s: WhackSyncState): Uint8Array { return writeWhackBody(new Writer(3 + WK_SYNC_BODY).u8(MsgType.WhackSyncRelay).u16(id), s); }
export function decodeWhackSyncRelay(data: ArrayBuffer | Uint8Array): WhackSyncEvent { const r = new Reader(data); r.u8(); const id = r.u16(); return { id, ...readWhackBody(r) }; }

// ---- 🏎️ Kart (presence-style body streaming + sparse shared-clock events) ------------------------
// A racer broadcasts ~10 Hz state (17 B) while driving; near clients interpolate the kart locally,
// exactly like presence smoothing. lap=255 means free-driving (not in a race). Events are sparse:
// enter/leave (kart visibility + colour), race-start (t = shared-clock start; everyone renders the
// same 3-2-1-GO), finish (t = the racer's total ms; results are collected from these).

export interface KartStateMsg { x: number; z: number; heading: number; speed: number; lap: number; cp: number; flags: number; }
export interface KartStateEvent extends KartStateMsg { id: number; }

function writeKartState(w: Writer, s: KartStateMsg): Uint8Array {
  return w.f32(s.x).f32(s.z).f32(s.heading).u8(Math.max(0, Math.min(255, Math.round(s.speed * 8))))
    .u8(s.lap & 0xff).u8(s.cp & 0xff).u8(s.flags & 0xff).done();
}
function readKartState(r: Reader): KartStateMsg {
  return { x: r.f32(), z: r.f32(), heading: r.f32(), speed: r.u8() / 8, lap: r.u8(), cp: r.u8(), flags: r.u8() };
}
export function encodeKart(s: KartStateMsg): Uint8Array { return writeKartState(new Writer(1 + 16).u8(MsgType.Kart), s); }
export function decodeKart(data: ArrayBuffer | Uint8Array): KartStateMsg { const r = new Reader(data); r.u8(); return readKartState(r); }
export function encodeKartRelay(id: number, s: KartStateMsg): Uint8Array { return writeKartState(new Writer(3 + 16).u8(MsgType.KartRelay).u16(id), s); }
export function decodeKartRelay(data: ArrayBuffer | Uint8Array): KartStateEvent { const r = new Reader(data); r.u8(); const id = r.u16(); return { id, ...readKartState(r) }; }

export interface KartEvtMsg { kind: number; t: number; arg: number; }
export interface KartEvtEvent extends KartEvtMsg { id: number; }

export function encodeKartEvt(e: KartEvtMsg): Uint8Array {
  return new Writer(1 + 1 + 8 + 4).u8(MsgType.KartEvt).u8(e.kind & 0xff).f64(e.t).f32(e.arg).done();
}
export function decodeKartEvt(data: ArrayBuffer | Uint8Array): KartEvtMsg {
  const r = new Reader(data); r.u8();
  return { kind: r.u8(), t: r.f64(), arg: r.f32() };
}
export function encodeKartEvtRelay(id: number, e: KartEvtMsg): Uint8Array {
  return new Writer(1 + 2 + 1 + 8 + 4).u8(MsgType.KartEvtRelay).u16(id).u8(e.kind & 0xff).f64(e.t).f32(e.arg).done();
}
export function decodeKartEvtRelay(data: ArrayBuffer | Uint8Array): KartEvtEvent {
  const r = new Reader(data); r.u8();
  const id = r.u16();
  return { id, kind: r.u8(), t: r.f64(), arg: r.f32() };
}

// ---- SynthPatch (per-player synth sound) ----------------------------------
// JSON (like Control) -- variable size (param map + mod rows), rare, reliable. Only
// streamed while jamming, relayed to players in earshot so they render YOUR timbre.

export interface SynthMod { src: string; dst: string; amt: number; }
export interface SynthPatchWire { params: Record<string, number>; mods: SynthMod[]; allowMulti?: boolean; }
export interface SynthPatchRelayEvent extends SynthPatchWire { id: number; }

export function encodeSynthPatch(patch: SynthPatchWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(patch));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.SynthPatch;
  out.set(json, 1);
  return out;
}

export function decodeSynthPatch(data: ArrayBuffer | Uint8Array): SynthPatchWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as SynthPatchWire;
}

export function encodeSynthPatchRelay(id: number, patch: SynthPatchWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...patch }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.SynthPatchRelay;
  out.set(json, 1);
  return out;
}

export function decodeSynthPatchRelay(data: ArrayBuffer | Uint8Array): SynthPatchRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as SynthPatchRelayEvent;
}

// ---- Expr (live expression: pitch-bend / mod wheel / glide) ----------------
// JSON, small + rare-ish (throttled ~20/s while bending). `atSharedMs` = when it should apply,
// so remotes schedule it on the shared clock aligned with the notes (vs. riding the slow patch).

export interface ExprWire { pitchBend: number; modWheel: number; glideOn: number; glideTime: number; atSharedMs: number; }
export interface ExprRelayEvent extends ExprWire { id: number; }

export function encodeExpr(e: ExprWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(e));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.Expr;
  out.set(json, 1);
  return out;
}

export function decodeExpr(data: ArrayBuffer | Uint8Array): ExprWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ExprWire;
}

export function encodeExprRelay(id: number, e: ExprWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...e }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ExprRelay;
  out.set(json, 1);
  return out;
}

export function decodeExprRelay(data: ArrayBuffer | Uint8Array): ExprRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ExprRelayEvent;
}

// ---- ArrLive (arrangement presence + Go Live) ------------------------------
// JSON. Broadcast whenever a player's arrangement is PLAYING (not gated on Go Live) so nearby
// players get a 3-layer experience: (1) always — a world jam circle + lane dots around the host;
// (2) `reveal` (Go Live) — the host's arrangement also renders read-only in in-circle players' own
// arrange window; (3) `editors` (Collab) — granted ids may edit it. `arr` is the arrangement doc
// (opaque here — the client owns the type). `epoch` bumps on play/stop/seek/reveal so receivers
// only (re)start playback/re-anchor on a real change, not each keepalive. `fromBeat`@`atSharedMs`
// anchor playback to the shared clock so mirrors play in sync.

export interface ArrLiveWire {
  live: boolean;       // false = no active arrangement presence (stopped) — clear my circle/mirror
  epoch: number;       // transport generation (bumps on play/stop/seek/reveal-toggle)
  playing: boolean;
  fromBeat: number;
  atSharedMs: number;
  bpm: number;
  arr: unknown;        // Arrangement doc (client-side type) — sent whenever playing, for the world circle dots
  reveal?: boolean;    // Go Live: also render my arrangement read-only inside in-circle players' OWN arrange window
  editors?: number[];  // Collab: player ids granted edit/control rights on this arrangement
}
export interface ArrLiveRelayEvent extends ArrLiveWire { id: number; }

export function encodeArrLive(e: ArrLiveWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(e));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrLive;
  out.set(json, 1);
  return out;
}

export function decodeArrLive(data: ArrayBuffer | Uint8Array): ArrLiveWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrLiveWire;
}

export function encodeArrLiveRelay(id: number, e: ArrLiveWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...e }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrLiveRelay;
  out.set(json, 1);
  return out;
}

export function decodeArrLiveRelay(data: ArrayBuffer | Uint8Array): ArrLiveRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrLiveRelayEvent;
}

// ---- ArrEdit (Collab: granted editor -> live host) -------------------------
// JSON. A granted editor sends the full edited arrangement; the host (if it granted that editor)
// replaces its doc + re-broadcasts via ArrLive. Full-doc last-writer-wins (simultaneous edits clobber).

export interface ArrEditWire { arr: unknown; }
export interface ArrEditRelayEvent extends ArrEditWire { id: number; }

export function encodeArrEdit(e: ArrEditWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(e));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrEdit;
  out.set(json, 1);
  return out;
}

export function decodeArrEdit(data: ArrayBuffer | Uint8Array): ArrEditWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrEditWire;
}

export function encodeArrEditRelay(id: number, e: ArrEditWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...e }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrEditRelay;
  out.set(json, 1);
  return out;
}

export function decodeArrEditRelay(data: ArrayBuffer | Uint8Array): ArrEditRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrEditRelayEvent;
}

// ---- ArrCtl (Collab: granted editor drives the host's transport) -----------
// JSON. A granted editor sends a transport command; the host (if it granted that editor) applies it to
// its authoritative arrangement engine and re-broadcasts via ArrLive, so host + listeners follow in sync.

export type ArrCtlAction = "play" | "pause" | "stop" | "seek" | "loop";
export interface ArrCtlWire { action: ArrCtlAction; fromBeat?: number; loop?: boolean; }
export interface ArrCtlRelayEvent extends ArrCtlWire { id: number; }

export function encodeArrCtl(e: ArrCtlWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(e));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrCtl;
  out.set(json, 1);
  return out;
}

export function decodeArrCtl(data: ArrayBuffer | Uint8Array): ArrCtlWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrCtlWire;
}

export function encodeArrCtlRelay(id: number, e: ArrCtlWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...e }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ArrCtlRelay;
  out.set(json, 1);
  return out;
}

export function decodeArrCtlRelay(data: ArrayBuffer | Uint8Array): ArrCtlRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ArrCtlRelayEvent;
}

// ---- Chat (lobby text chat) ------------------------------------------------
// JSON. A tiny text line — NOT media, so it rides the server like any control event. The server
// broadcasts it to the whole lobby tagged with the sender id. Rendered escaped on the client.

export const CHAT_MAX = 280; // max characters a chat line carries (clamped server-side)
export interface ChatWire { text: string; }
export interface ChatRelayEvent { id: number; text: string; }

export function encodeChat(e: ChatWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ text: e.text.slice(0, CHAT_MAX) }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.Chat;
  out.set(json, 1);
  return out;
}

export function decodeChat(data: ArrayBuffer | Uint8Array): ChatWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ChatWire;
}

export function encodeChatRelay(id: number, text: string): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, text: text.slice(0, CHAT_MAX) }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ChatRelay;
  out.set(json, 1);
  return out;
}

export function decodeChatRelay(data: ArrayBuffer | Uint8Array): ChatRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ChatRelayEvent;
}

// ---- Levels (floor meter bars) ---------------------------------------------
// Compact binary: one byte per world slot (level 0..1 → 0..255). Streamed ~12 Hz, relayed to nearby
// VIEWERS (40 m) so a remote player's floor meters show even when you're out of their 14 m earshot.

export interface LevelsRelayEvent { id: number; levels: number[]; }

export function encodeLevels(levels: number[]): Uint8Array {
  const n = Math.min(255, levels.length);
  const out = new Uint8Array(1 + n);
  out[0] = MsgType.Levels;
  for (let i = 0; i < n; i++) out[1 + i] = Math.max(0, Math.min(255, Math.round(levels[i]! * 255)));
  return out;
}

export function decodeLevels(data: ArrayBuffer | Uint8Array): number[] {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  const out: number[] = [];
  for (let i = 1; i < u8.length; i++) out.push(u8[i]! / 255);
  return out;
}

export function encodeLevelsRelay(id: number, levels: number[]): Uint8Array {
  const n = Math.min(255, levels.length);
  const out = new Uint8Array(3 + n);
  out[0] = MsgType.LevelsRelay;
  out[1] = id & 0xff; out[2] = (id >> 8) & 0xff;
  for (let i = 0; i < n; i++) out[3 + i] = Math.max(0, Math.min(255, Math.round(levels[i]! * 255)));
  return out;
}

export function decodeLevelsRelay(data: ArrayBuffer | Uint8Array): LevelsRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  const id = u8[1]! | (u8[2]! << 8);
  const levels: number[] = [];
  for (let i = 3; i < u8.length; i++) levels.push(u8[i]! / 255);
  return { id, levels };
}

// ---- Profile (skin content-id + display identity) --------------------------
// JSON, tiny + rare. Announces my skin content-id (an address, fetch the PNG P2P) PLUS my display identity
// for the in-world nameplate: a display `name` (real Google name OR an alias), my Google `avatar` URL (only
// if I opted to show it), and an `alias` flag (the receiver tints the nameplate red to signal it's an alias,
// not a verified identity). All identity fields require a logged-in account; empty/false = default.

// `name` = the nameplate display name (may be an alias). `username` = the real account identity (custom username,
// or the Google name as fallback) — shown in the Tab roster regardless of aliasing. `uid` = the player's ACCOUNT
// id ("u_...") when signed in ("" for guests) — the social graph's key, so a clicked avatar resolves to an
// account for friend/DM/block actions. It's already public (readings expose user_id), so relaying it is safe.
// `title` = the chosen title's DISPLAY label (e.g. "Alpha Tester", "Books Read: 3"; "" = none), shown on a small
// plate above the nameplate. `titleStyle`: 0 = plain, 1 = rgb (animated rainbow, for Creator/Alpha Tester).
// `vip`: 1 = server-verified VIP → peers render the RGB 👑 name treatment on the nameplate + in chat. Like
// `uid`/`titleStyle` it is AUTHORITATIVE — the relay overwrites it from the verified Player.vip, never trusts
// the client's claim (a self-asserted vip would be a free RGB-crown spoof).
// `aura`: VIP cosmetic aura id ("" = none; ids live in the client's aura catalogue, render/aura.ts). Tiny slug
// on the same Profile ride — like vip, the relay STRIPS it unless the account is verified VIP (no aura spoof).
export interface ProfileWire { skinId: string; name?: string; username?: string; avatar?: string; alias?: boolean; uid?: string; title?: string; titleStyle?: number; vip?: number; aura?: string; }
export interface ProfileRelayEvent extends ProfileWire { id: number; }
export const SKIN_ID_MAX = 64;
export const AURA_ID_MAX = 16;
const NAME_MAX = 40, AVATAR_URL_MAX = 300, UID_MAX = 48, TITLE_MAX = 48;

function cleanProfile(p: ProfileWire): ProfileWire {
  return {
    skinId: String(p.skinId ?? "").slice(0, SKIN_ID_MAX),
    name: p.name ? String(p.name).slice(0, NAME_MAX) : "",
    username: p.username ? String(p.username).slice(0, NAME_MAX) : "",
    avatar: p.avatar ? String(p.avatar).slice(0, AVATAR_URL_MAX) : "",
    alias: !!p.alias,
    uid: p.uid ? String(p.uid).slice(0, UID_MAX) : "",
    title: p.title ? String(p.title).slice(0, TITLE_MAX) : "",
    titleStyle: p.titleStyle === 1 ? 1 : 0,
    vip: p.vip === 1 ? 1 : 0,
    aura: p.aura ? String(p.aura).slice(0, AURA_ID_MAX) : "",
  };
}

export function encodeProfile(p: ProfileWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(cleanProfile(p)));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.Profile;
  out.set(json, 1);
  return out;
}
export function decodeProfile(data: ArrayBuffer | Uint8Array): ProfileWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return cleanProfile(JSON.parse(_dec.decode(u8.subarray(1))) as ProfileWire);
}
export function encodeProfileRelay(id: number, p: ProfileWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ id, ...cleanProfile(p) }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ProfileRelay;
  out.set(json, 1);
  return out;
}
export function decodeProfileRelay(data: ArrayBuffer | Uint8Array): ProfileRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ProfileRelayEvent;
}

// ---- Reading ("now reading" cover) -----------------------------------------
// JSON, tiny + rare (you open/close a book maybe once a minute) — same posture as Profile: reliable control
// plane, broadcast room-wide on change, NOT AoI-culled (everyone sees who's reading what, even from afar).
// The golden rule holds: the body bytes NEVER travel the relay — only this {type,id} pointer does; each
// reader fetches their own copy from R2/Worker. `id` empty (or a null wire) = stopped reading (cover cleared).
export type ReadingType = "book" | "paper";
export interface ReadingWire { type: ReadingType; id: string; }
export interface ReadingRelayEvent extends ReadingWire { player: number; }
export const READING_ID_MAX = 64;

function cleanReading(r: ReadingWire): ReadingWire {
  return {
    type: r.type === "paper" ? "paper" : "book",
    id: String(r.id ?? "").slice(0, READING_ID_MAX),
  };
}

export function encodeReading(r: ReadingWire): Uint8Array {
  const json = _enc.encode(JSON.stringify(cleanReading(r)));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.Reading;
  out.set(json, 1);
  return out;
}
export function decodeReading(data: ArrayBuffer | Uint8Array): ReadingWire {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return cleanReading(JSON.parse(_dec.decode(u8.subarray(1))) as ReadingWire);
}
export function encodeReadingRelay(player: number, r: ReadingWire): Uint8Array {
  const json = _enc.encode(JSON.stringify({ player, ...cleanReading(r) }));
  const out = new Uint8Array(1 + json.length);
  out[0] = MsgType.ReadingRelay;
  out.set(json, 1);
  return out;
}
export function decodeReadingRelay(data: ArrayBuffer | Uint8Array): ReadingRelayEvent {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return JSON.parse(_dec.decode(u8.subarray(1))) as ReadingRelayEvent;
}


// ---- Ping/Pong (clock sync) -----------------------------------------------

export function encodePing(t0: number): Uint8Array {
  return new Writer(9).u8(MsgType.Ping).f64(t0).done();
}

export function encodePong(t0: number, serverTime: number): Uint8Array {
  return new Writer(17).u8(MsgType.Pong).f64(t0).f64(serverTime).done();
}

export function decodePing(data: ArrayBuffer | Uint8Array): { t0: number } {
  const r = new Reader(data); r.u8();
  return { t0: r.f64() };
}

export function decodePong(data: ArrayBuffer | Uint8Array): { t0: number; serverTime: number } {
  const r = new Reader(data); r.u8();
  return { t0: r.f64(), serverTime: r.f64() };
}

// ---- Welcome (server -> client) -------------------------------------------

// `ownerKey` = the server's AUTHORITATIVE identity for this connection ("acct:<id>" when the session token
// verified, else the guest cid). The client adopts it as its ownerKey so ownership can't be spoofed.
// `roomId` = which shard the gateway matchmade this connection into (🚪 multi-room sharding) — the client
// shows it and uses it for "join my room". Appended with the same tolerant length-prefix pattern as ownerKey,
// so an old client simply doesn't read it and an old server simply doesn't send it.
// `roomFlags` = a bitmask of the room's tier: bit0 = VIP room (RGB 👑 tag), bit1 = private (Phase C, lock
// icon). Appended as a single tolerant byte after roomId — an old client just won't read it (flags 0).
export function encodeWelcome(id: number, serverEpoch: number, ownerKey = "", roomId = "", roomFlags = 0): Uint8Array {
  const ok = _enc.encode(ownerKey.slice(0, 80)), rm = _enc.encode(roomId.slice(0, 32));
  return new Writer(13 + 2 + ok.length + 2 + rm.length + 1).u8(MsgType.Welcome).u16(id).f64(serverEpoch).u16(ok.length).bytes(ok).u16(rm.length).bytes(rm).u8(roomFlags & 0xff).done();
}

export const ROOM_VIP = 1, ROOM_PRIVATE = 2; // roomFlags bits
export function decodeWelcome(data: ArrayBuffer | Uint8Array): { id: number; serverEpoch: number; ownerKey: string; roomId: string; roomFlags: number } {
  const r = new Reader(data); r.u8();
  const id = r.u16(), serverEpoch = r.f64();
  const ownerKey = r.remaining >= 2 ? _dec.decode(r.bytes(r.u16())) : ""; // tolerate an old Welcome without it
  const roomId = r.remaining >= 2 ? _dec.decode(r.bytes(r.u16())) : "";   // …and one without a room id
  const roomFlags = r.remaining >= 1 ? r.u8() : 0;                        // …and one without room flags
  return { id, serverEpoch, ownerKey, roomId, roomFlags };
}

// ---- Snapshot (server -> client): batched neighbour positions -------------
// header: tag u8 | flags u8 | tick u32 | count u16   then count * (id u16 | x i16 | z i16 | heading u8 | y i16)
//
// DELTA ENCODING (2026-07-04): `flags` bit0 is the KEYFRAME bit. A KEYFRAME carries the full in-view roster
// and the client PRUNES anyone absent (they left AoI / disconnected). A DELTA carries ONLY the players whose
// quantized state changed since the last frame — the client updates those and HOLDS everyone absent (they
// just didn't move), never pruning. This kills the steady-state cost of re-sending every still neighbour's
// 9 bytes each tick. Keyframes are emitted on any roster change (join/leave) and periodically to self-heal a
// dropped frame; the large-room AoI path always sends keyframes (its "absent" genuinely means "left view").
export const SNAP_KEYFRAME = 1;

export function encodeSnapshot(tick: number, players: PlayerState[], keyframe: boolean): Uint8Array {
  const w = new Writer(8 + players.length * 9);
  w.u8(MsgType.Snapshot).u8(keyframe ? SNAP_KEYFRAME : 0).u32(tick).u16(players.length);
  for (const p of players) {
    w.u16(p.id).i16(quantizePos(p.x)).i16(quantizePos(p.z)).u8(quantizeAngle(p.heading)).i16(quantizePos(p.y));
  }
  return w.done();
}

export function decodeSnapshot(data: ArrayBuffer | Uint8Array): { tick: number; keyframe: boolean; players: PlayerState[] } {
  const r = new Reader(data); r.u8();
  const keyframe = (r.u8() & SNAP_KEYFRAME) !== 0;
  const tick = r.u32();
  const count = r.u16();
  const players: PlayerState[] = new Array(count);
  for (let i = 0; i < count; i++) {
    players[i] = {
      id: r.u16(),
      x: dequantizePos(r.i16()),
      z: dequantizePos(r.i16()),
      heading: dequantizeAngle(r.u8()),
      y: dequantizePos(r.i16()),
    };
  }
  return { tick, keyframe, players };
}

// ---- ReactionBatch (server -> client) -------------------------------------
// header: tag u8 | count u16   then count * (id u16 | emote u8)

export interface ReactionEvent { id: number; emote: number; }

export function encodeReactionBatch(events: ReactionEvent[]): Uint8Array {
  const w = new Writer(3 + events.length * 3);
  w.u8(MsgType.ReactionBatch).u16(events.length);
  for (const e of events) w.u16(e.id).u8(e.emote);
  return w.done();
}

export function decodeReactionBatch(data: ArrayBuffer | Uint8Array): ReactionEvent[] {
  const r = new Reader(data); r.u8();
  const count = r.u16();
  const out: ReactionEvent[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = { id: r.u16(), emote: r.u8() };
  return out;
}

// ---- CrowdAggregate (server -> client): far-crowd density grid ------------
// header: tag u8 | count u16   then count * (cellX i16 | cellZ i16 | density u16)

export interface CrowdCell { x: number; z: number; density: number; }

export function encodeCrowdAggregate(cells: CrowdCell[]): Uint8Array {
  const w = new Writer(3 + cells.length * 6);
  w.u8(MsgType.CrowdAggregate).u16(cells.length);
  for (const c of cells) w.i16(quantizePos(c.x)).i16(quantizePos(c.z)).u16(c.density);
  return w.done();
}

export function decodeCrowdAggregate(data: ArrayBuffer | Uint8Array): CrowdCell[] {
  const r = new Reader(data); r.u8();
  const count = r.u16();
  const out: CrowdCell[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = { x: dequantizePos(r.i16()), z: dequantizePos(r.i16()), density: r.u16() };
  return out;
}
