/**
 * Shared session state = the "control plane". This is the future-proof backbone
 * of the whole media sandbox: a session holds a tempo and a list of MEDIA ITEMS.
 *
 * Today an item is an audio stem. Tomorrow it's a video (watch-party) or a web
 * page (co-browsing) -- same shape, same sync rules. The golden rule holds for
 * every kind: the BYTES never travel the server. An item only carries a
 * `src`/`ref` everyone can resolve locally (a content id, a URL, a video id),
 * plus tiny transport/mix state. So adding 1000 viewers costs the host nothing.
 *
 * Transport position is fully described by (playing, startedAt, offset, loop,
 * duration) -- enough for everyone to draw a synced progress bar and cue markers
 * with NO media bytes, just the shared clock. See `positionOf`.
 */

import { MAX_NAME_LEN, ARCADE_MACHINES, PIANO_VERSUS_MACHINES, PIANO_MAX_GAME_MS, WORLD_HALF, SPRAY_MAX_PER_OWNER, SPRAY_MAX_ROOM } from "./constants.js";
import type { PianoMode } from "./piano.js";
import { type ChessGame, type PieceType, startGame, applyMove, isGameOver } from "./chess.js";
import { COASTER_SEATS } from "./coaster.js";
import { SWING_SEATS } from "./swingride.js";
import { GHOST_CARS } from "./ghosttrain.js";

export type MediaKind = "audio" | "video" | "web";

/** A DJ cue/jump marker on a track's timeline. */
export interface Cue {
  pos: number; // seconds
  color: string; // hex, e.g. "#ff8800"
}

/** An applied effect on a stem: its id, 0..1 intensity, + named parameter values (Mixer/F-wheel), networked. */
export interface FxRef {
  id: string;
  intensity: number;
  params?: Record<string, number>;
}

export interface MediaItem {
  /** stable content id (hash of the bytes) -> same file is never duplicated */
  id: string;
  kind: MediaKind;
  name: string;
  ownerId: number; // presence id (ephemeral, for display)
  /** stable per-browser key (localStorage) -> ownership survives reload/reconnect */
  ownerKey: string;
  /**
   * How peers resolve the media locally, by kind:
   *  - audio: "" for now (local-only blob on the owner); the content-id resolves via the local cache → R2 floor
   *  - video: a URL or platform id (e.g. youtube:VIDEOID)
   *  - web:   a URL to co-browse
   */
  ref: string;
  gain: number; // 0..1, mix volume (audio/video)
  playing: boolean;
  /** shared-clock time (ms) that maps to position 0; null while paused */
  startedAt: number | null;
  /** position (seconds) when paused, and the resume point */
  offset: number;
  /** length in seconds (0 if unknown) -- lets everyone draw the timeline */
  duration: number;
  loop: boolean;
  /** original/detected tempo of THIS track -- metadata + warp reference */
  bpm: number | null;
  /** time-warp this track to follow the session tempo (opt-in; off = natural) */
  warp: boolean;
  /** when warping, keep original pitch (time-stretch) vs resample (vinyl speed) */
  preservePitch: boolean;
  /** the track's signature colour, used for its stem dot in the world */
  color: string;
  /** colored cue markers (DJ-style jump points) */
  cues: Cue[];
  /** stereo pan -1 (L) .. +1 (R) — Mixer, networked. Absent = centre. */
  pan?: number;
  /** applied dog-FX (Mixer / F-wheel), networked. Absent = none. */
  fx?: FxRef[];
}

/**
 * A player's master ("apply to all") bus state — the master dog-FX chain + master pan, networked
 * PER OWNER (keyed by ownerKey) so a listener renders the owner's master FX/pan on that owner's stems.
 * Kept as separate state (not folded into the item list) so it never leaks into the audio/UI code paths
 * that iterate `items`. Audible for remotes once they fetch the stem bytes (local cache → R2); it also
 * syncs + persists + drives the LOCAL player's own master bus.
 */
export interface MasterRef {
  ownerKey: string;   // stable per-browser key (authority + proximity); == this owner's items' ownerKey
  ownerId: number;    // ephemeral presence id (display)
  pan?: number;       // master pan -1 (L) .. +1 (R); absent = centre
  fx?: FxRef[];       // master "apply to all" dog-FX; absent = none
  /** this owner's JAM tempo — the session BPM is PER-OWNER, not room-wide, so each player warps
   *  their own stems to their own tempo. Absent = the session default (`SessionState.bpm`). */
  bpm?: number;
}

/**
 * A WATCH ROOM (social co-watching) — host-authoritative video state for one theater. Like a MediaItem's
 * transport but for an embedded video player: the host picks the video and drives play/pause/seek/rate; every
 * viewer resolves the video LOCALLY (the official embed — bytes never touch us, golden rule). Position is
 * fully described by (playing, startedAt, positionSec, rate) on the shared clock — see `watchPositionOf`.
 * `frozen` is STRICT mode: while any nearby viewer is in an ad, the SERVER freezes the content timeline.
 */
export interface WatchRef {
  theaterId: string;        // which theater (MVP: one built-in, "main")
  hostKey: string;          // host authority (stable per-browser/account key) — only the host mutates
  hostId: number;           // ephemeral presence id (display)
  videoId: string;          // YouTube video id ("" = nothing loaded)
  playing: boolean;
  startedAt: number | null; // shared-clock ms that maps to content position 0 (null = paused/frozen)
  positionSec: number;      // content position (s) when paused/frozen — the resume point
  rate: number;             // playback rate
  frozen: boolean;          // STRICT: timeline held (SERVER-managed) while any in-zone viewer is watching an ad
  allowJam: boolean;        // host lets people jam/synth inside the theater (default false = jams blocked here)
  /** SERVER-managed: per in-zone watcher ad status, for the ⏳/✅ nameplate indicators + the freeze.
   *  `muted` = their ad-pause power was revoked by a watcher vote (🔇 badge; their ⏳ no longer freezes). */
  viewers?: { id: number; ad: boolean; muted?: boolean }[];
  /** SERVER-managed: the live 🗳️ ad-abuse vote, if one is running (docs/EVENTS.md batch 4). */
  vote?: WatchVote;
  /** upcoming videos (host adds/removes) + pending viewer requests the host approves. Everyone sees both. */
  queue?: QueuedVideo[];
  requests?: QueuedVideo[];
}

/** 🗳️ A live watcher vote to revoke someone's ad-pause power (playback holds while it runs). Counts are
 *  public; who voted what stays server-side. `endsAt` is shared-clock ms (compare against nowShared). */
export interface WatchVote { target: number; targetName: string; yes: number; no: number; eligible: number; endsAt: number }

/** A video in the watch queue / a pending request: its id + title + who added it. */
export interface QueuedVideo { videoId: string; title: string; byId: number; byName: string; }

export interface SessionState {
  /** the DEFAULT tempo for owners who haven't set their own (see `MasterRef.bpm` / `bpmOf`). */
  bpm: number;
  items: MediaItem[];
  /** per-owner master bus (FX + pan + jam tempo). Optional so older states/clients without it still parse. */
  masters?: MasterRef[];
  /** active watch rooms (social co-watching), keyed by theaterId. Optional so older states still parse. */
  watches?: WatchRef[];
  /** giant-chess balcony occupants (playerId per side), or undefined when empty. */
  chessSeats?: { w?: number; e?: number };
  /** the giant-chess game on the board (always present once the room exists). */
  chess?: ChessGame;
  /** roller-coaster ride state (seat occupancy + ready flags + clock anchors). */
  coaster?: CoasterState;
  /** basketball arcade 1v1 match state (box occupancy + scores + clock anchors). */
  arcades?: ArcadeState;
  /** swing-ride seat occupancy + ready flags + clock anchors (same shape/lifecycle as the coaster). */
  swing?: SwingState;
  /** ghost-train car occupancy (continuous ride; no lifecycle — just who's aboard each car). */
  ghost?: GhostState;
  /** piano-hero 1v1 match state (the two versus cabinets: box occupancy + scores + chosen song/mode + clock). */
  pianos?: PianoState;
  /** 🎨 active world sprays (player graffiti decals). PNG bytes live in R2 — these rows are just pointers. */
  sprays?: SprayItem[];
}

/** 🎨 One placed spray: a ground decal at (x, z) rotated `rot`, whose PNG is fetched from R2 by `cid` (the
 *  golden rule holds — bytes never ride the relay). `at` is the server clock stamp that drives the shared
 *  30-minute fade on every client. ownerId/ownerKey are server-stamped for attribution + replace-oldest. */
export interface SprayItem {
  id: string;        // server-assigned ("sp<N>")
  ownerId: number;   // placer's live player id (report/moderation attribution)
  ownerKey: string;  // placer's cid (server-stamped; keys the per-owner budget)
  cid: string;       // R2 content id of the spray PNG
  x: number;
  z: number;
  rot: number;       // yaw radians the decal is rotated on the ground
  at: number;        // server clock ms when placed (fade + expiry anchor)
}

/** Piano-Hero 1v1 (the two versus cabinets). Mirrors `ArcadeState`: who stands in each box, the live scores, the
 *  chosen built-in `song` + `mode`, and the match clock anchors (server-stamped in `Room.updatePianos`). The
 *  game length is the SONG'S length: the song-picker client reports `durMs`, the server clamps it and sets
 *  `endAt = startAt + durMs`. Phase derives from the clock exactly like the basketball arcade. Note BYTES never
 *  travel — both clients render the falling notes locally from the shared `song` id + `startAt`. */
export interface PianoState {
  players: { [machine: number]: number }; // versus machine 0/1 -> playerId standing in that box (occupied only)
  scores: { [machine: number]: number };  // versus machine 0/1 -> current accumulated score
  song: string;                            // built-in chart id both cabinets play (uploads stay solo-only)
  mode: PianoMode;                         // "normal" (1 octave) or "hard" (2 octaves)
  durMs: number;                           // the song's length in ms (drives endAt); set by the picker, server-clamped
  startAt?: number;                        // song-start time (clock ms)
  endAt?: number;                          // match end time (= startAt + durMs)
}

/** Swing ride: who's seated, who's ready, and the clock anchors for the lifecycle. Identical shape + lifecycle to
 *  the coaster (`startedAt` set ⇒ the ride is spinning; ends after SWING_PERIOD_S). Server-stamped clock. */
export interface SwingState {
  seats: { [index: number]: number }; // seat index (0..SWING_SEATS-1) -> playerId; occupied seats only
  ready: number[];                     // seat indices whose rider pressed Ready
  startedAt?: number;                  // launch time — the ride is SPINNING iff this is set
  deadline?: number;                   // when the 30s "first-ready" countdown auto-launches
}

/** Basketball arcade 1v1: who's standing in each cabinet's box, the live scores, and the match clock anchors
 *  (server `performance.now()` ms, stamped in `Room.updateArcades` since `applyControl` is clockless). Phase is
 *  derived from the clock: both boxes filled → `startAt` is set in the FUTURE (5s COUNTDOWN), then `startAt ≤
 *  now < endAt` is the 60s GAME, then `now ≥ endAt` is the RESULT (compare scores). A box emptying clears it. */
export interface ArcadeState {
  players: { [machine: number]: number }; // machine 0/1 -> playerId standing in that box (occupied boxes only)
  scores: { [machine: number]: number };  // machine 0/1 -> current basket score
  startAt?: number;                        // tip-off time
  endAt?: number;                          // match end time
}

/** Roller-coaster ride: who's seated, who's ready, and the clock anchors for the lifecycle. `startedAt`/`deadline`
 *  are server `performance.now()` ms (the same synced timebase the watch party uses), stamped server-side. */
export interface CoasterState {
  seats: { [index: number]: number }; // seat index (0..COASTER_SEATS-1) -> playerId; occupied seats only
  ready: number[];                     // seat indices whose rider pressed Ready
  startedAt?: number;                  // launch time — the ride is RUNNING iff this is set
  deadline?: number;                   // when the 30s "first-ready" countdown auto-launches
}

/** Underground ghost train: same parked → Ready → launch → one-loop lifecycle as the coaster/swing (server-stamped
 *  clock anchors). Parked at the station while `startedAt` is unset; riders board a car, ready up, and the train runs
 *  one loop then returns. Remotes place each rider on their car from the shared clock (zero per-frame traffic). */
export interface GhostState {
  seats: { [car: number]: number }; // car index (0..GHOST_CARS-1) -> playerId; occupied cars only
  ready: number[];                   // car indices whose rider pressed Ready
  startedAt?: number;                // launch time — the train is RUNNING iff this is set
  deadline?: number;                 // when the first-ready countdown auto-launches
}

export function emptySession(): SessionState {
  return { bpm: 120, items: [], masters: [], watches: [], chess: startGame(), coaster: { seats: {}, ready: [] }, arcades: { players: {}, scores: {} }, swing: { seats: {}, ready: [] }, ghost: { seats: {}, ready: [] }, pianos: { players: {}, scores: {}, song: "twinkle", mode: "normal", durMs: 0 } };
}

/**
 * Warp ratio for a track: how fast its audio must play to lock to the session
 * tempo (Ableton-style). rate>1 speeds up, <1 slows down. Tracks with no known
 * bpm play unwarped. Clamped so a wild bpm can't make audio inaudible.
 */
export function rateOf(item: MediaItem, sessionBpm: number): number {
  // Natural playback unless the track opts into warping -- so correcting a wrong
  // "original bpm" is pure metadata and never resamples the audio.
  if (!item.warp || !item.bpm || item.bpm <= 0) return 1;
  return Math.max(0.25, Math.min(4, sessionBpm / item.bpm));
}

/**
 * An owner's jam tempo. BPM is PER-OWNER (kept on the owner's `MasterRef`), not room-wide, so each
 * player runs their own jam at their own tempo and warps only their own stems. Falls back to the
 * session default for an owner who never set one. Use this (not the bare `state.bpm`) when warping an
 * item — pass `item.ownerKey` so a stem follows ITS owner's tempo.
 */
export function bpmOf(state: SessionState, ownerKey: string): number {
  const m = state.masters?.find((x) => x.ownerKey === ownerKey);
  return m?.bpm ?? state.bpm;
}

/**
 * A watch room's current CONTENT position (seconds) at shared time `now`. Frozen (strict-mode ad wait) or
 * paused → the held `positionSec`; else advances from the `startedAt` anchor at `rate` (the same anchor math
 * audio uses). Lets every viewer seek their local embed to the synced spot with no media bytes.
 */
export function watchPositionOf(ref: WatchRef, now: number): number {
  if (ref.playing && ref.startedAt != null && !ref.frozen) {
    return Math.max(0, ((now - ref.startedAt) / 1000) * ref.rate);
  }
  return Math.max(0, ref.positionSec);
}

/**
 * Current playback position in BUFFER seconds (0..duration) at shared time `now`.
 * `rate` is the warp ratio (see rateOf): media advances `rate` buffer-seconds per
 * real second, so the timeline/cues stay in buffer time regardless of tempo.
 */
export function positionOf(item: MediaItem, now: number, rate = 1): number {
  if (item.playing && item.startedAt != null) {
    let p = ((now - item.startedAt) / 1000) * rate;
    if (item.loop && item.duration > 0) p = ((p % item.duration) + item.duration) % item.duration;
    return Math.max(0, p);
  }
  return item.offset;
}

/** Control messages travel the reliable plane (rare, tiny, ordered). */
export type ControlMsg =
  | { t: "state"; state: SessionState } // server -> client: authoritative full sync
  // per-owner jam tempo — owner-authoritative (server stamps ownerId + checks ownerKey == sender cid),
  // exactly like master.fx/master.pan, so a player only ever changes their OWN jam's BPM.
  | { t: "bpm"; bpm: number; ownerKey: string; ownerId: number }
  | { t: "item.add"; item: MediaItem }
  | { t: "item.remove"; id: string }
  | { t: "item.gain"; id: string; gain: number }
  | { t: "item.play"; id: string; playing: boolean; startedAt: number | null; offset: number }
  | { t: "item.bpm"; id: string; bpm: number | null }
  | { t: "item.warp"; id: string; warp: boolean }
  | { t: "item.preserve"; id: string; preservePitch: boolean }
  | { t: "item.color"; id: string; color: string }
  | { t: "item.cues"; id: string; cues: Cue[] }
  | { t: "item.pan"; id: string; pan: number }
  | { t: "item.fx"; id: string; fx: FxRef[] }
  // master ("apply to all") bus — owner-authoritative (server checks ownerKey == sender cid):
  | { t: "master.fx"; ownerKey: string; ownerId: number; fx: FxRef[] }
  | { t: "master.pan"; ownerKey: string; ownerId: number; pan: number }
  // watch room (co-watching) — host-authoritative (server checks hostKey == sender cid + no hijack):
  | { t: "watch.set"; ref: WatchRef }
  | { t: "watch.clear"; theaterId: string }
  // watch QUEUE (host-auth) + viewer REQUESTS (rate-limited on the server, host approves):
  | { t: "watch.queue.add"; theaterId: string; item: QueuedVideo }      // host adds to the queue
  | { t: "watch.queue.remove"; theaterId: string; index: number }       // host removes a queued item
  | { t: "watch.queue.move"; theaterId: string; from: number; to: number } // host drags to reorder (to = gap index)
  | { t: "watch.req.add"; theaterId: string; item: QueuedVideo }        // a viewer requests a video (1/min)
  | { t: "watch.req.resolve"; theaterId: string; index: number; approve: boolean } // host approves→queue / rejects
  // a viewer reports their OWN ad status (server-intercepted, NOT applied to state here — it aggregates
  // these into WatchRef.frozen + .viewers, see Room.reconcileWatch):
  | { t: "watch.status"; ad: boolean }
  // 🌌 C→S (server-intercepted, like watch.status): my viewer playback reached the event movie's end —
  // Room counts an in-zone majority of these to end movie night PER LOBBY (ad-holds stretch lobbies apart).
  | { t: "watch.ended"; theaterId: string }
  // 🗳️ C→S (server-intercepted): watcher vote against ad-button abuse (docs/EVENTS.md batch 4). Any
  // in-zone watcher may start one against another; playback holds during the 60s window; a majority of the
  // OTHER in-zone watchers passes it → the target's ad-pause power is revoked (they keep watching).
  | { t: "watch.vote.start"; target: number }
  | { t: "watch.vote.cast"; yes: boolean }
  // giant-chess balcony seats: a player takes/releases the west or east balcony (server stamps playerId,
  // and frees it on disconnect). Occupant is shown on a ground plaque both sides; only one player per seat.
  | { t: "chess.seat"; side: "w" | "e"; take: boolean; playerId?: number }
  // giant-chess gameplay: the seated player of the side-to-move makes a move; either seated player can reset.
  | { t: "chess.move"; from: number; to: number; promo?: PieceType; playerId?: number }
  | { t: "chess.reset"; playerId?: number }
  // roller-coaster: take/release a ride seat (server stamps playerId, frees on disconnect), and mark ready.
  // The launch/countdown timing is stamped server-side (Room.updateCoaster) since applyControl has no clock.
  | { t: "coaster.seat"; index: number; take: boolean; playerId?: number }
  | { t: "coaster.ready"; index: number; playerId?: number }
  // basketball arcade 1v1: step into / out of a cabinet's floor box (server stamps playerId, frees on
  // disconnect) and report a made basket (client-authoritative score; server checks box ownership + a live
  // match). The 5s-countdown / 60s-game / result timing is stamped server-side (Room.updateArcades) — clockless here.
  | { t: "arcade.box"; machine: number; take: boolean; playerId?: number }
  | { t: "arcade.score"; machine: number; score: number; playerId?: number }
  // piano-hero 1v1: step into / out of a versus cabinet's box (server stamps playerId, frees on disconnect),
  // pick the shared built-in song + difficulty while idle (a box holder), and report the live score (client-
  // authoritative, monotonic). The countdown/song-length/result timing is stamped server-side (Room.updatePianos).
  | { t: "piano.box"; machine: number; take: boolean; playerId?: number }
  | { t: "piano.song"; song: string; mode: PianoMode; durMs: number; playerId?: number }
  | { t: "piano.score"; machine: number; score: number; playerId?: number }
  // swing ride: take/release a seat + mark ready (mirrors the coaster; Room.updateSwing times the launch).
  | { t: "swing.seat"; index: number; take: boolean; playerId?: number }
  | { t: "swing.ready"; index: number; playerId?: number }
  // ghost train: board/leave a car + mark ready (mirrors the coaster/swing; Room.updateGhost times the launch).
  | { t: "ghost.seat"; index: number; take: boolean; playerId?: number }
  | { t: "ghost.ready"; index: number; playerId?: number }
  // ---- Party: a transient in-room social group (host + members, cap 8). These are SERVER-INTERCEPTED in
  // Room (member-scoped routing) and are NOT part of SessionState, so applyControl no-ops them (returns false).
  // party.invite: `to` targets a player in MY room; `toUid` (account id) additionally lets the server find the
  // target in ANY room on this relay — a cross-lobby invite. party.invited carries `room` when the inviter is in
  // a DIFFERENT room: accepting is then a HOP (client reconnects with ?room=; the server auto-joins the party on
  // arrival via the pending cross-invite it registered), not a party.accept frame.
  | { t: "party.invite"; to: number; toUid?: string }       // C→S: invite a player (same room by id, cross-room by uid)
  | { t: "party.invited"; from: number; fromName: string; room?: string; fromUid?: string } // S→C: invited by `from` (room ⇒ they're in another lobby; fromUid lets the client drop blocked inviters, from is 0 cross-room)
  | { t: "party.accept"; from: number }                     // C→S: accept the invite from `from`
  | { t: "party.decline"; from: number }                    // C→S: decline the invite from `from`
  | { t: "party.leave" }                                    // C→S: leave my current party
  | { t: "party.kick"; id: number }                         // C→S: host removes a member
  | { t: "party.state"; hostId: number; members: number[] } // S→C: my party roster (hostId 0 / [] = no party)
  | { t: "party.chat"; text: string }                       // C→S: send a message to my party only
  | { t: "party.msg"; id: number; text: string }            // S→C: a party message from member `id`
  | { t: "party.notice"; text: string }                     // S→C: a small party notice (e.g. "party full")
  // ---- Social pings: real-time, in-room notifications (server relays to the target). The friend GRAPH itself
  // lives in D1 via the Worker; this only POKES an online target so a request pops up instantly instead of only
  // showing in the Friends window on next refresh.
  | { t: "social.friendreq"; to: number }                   // C→S: I just sent a friend request to player `to`
  | { t: "social.friendreq.in"; from: number; fromName: string } // S→C: player `from` sent you a friend request
  // block/unblock poke: tells the TARGET to re-pull their block lists NOW, so the mutual grey-out (and its
  // removal) applies in real time instead of on their next sign-in. Deliberately carries NO ids/names — the
  // receiver re-fetches the authoritative lists from the Worker; the ping itself leaks nothing.
  | { t: "social.blockrefresh"; to: number }                // C→S: I just blocked/unblocked player `to`
  | { t: "social.blockrefresh.in" }                         // S→C: someone's block state toward you changed
  // 🎨 place a spray decal. The client fills cid + pose; the server stamps id/ownerId/ownerKey/at and
  // enforces the cooldown; applyControl enforces the per-owner + room budgets.
  | { t: "spray.add"; item: SprayItem }
  // 📢 system broadcast (S→C only): ops messages to everyone in every room — e.g. "update in progress,
  // you'll reconnect in a moment" fired by deploy.sh via the relay's key-gated POST /announce.
  | { t: "sys.notice"; text: string }
  // 🔒 PRIVATE VIP ROOMS. Access = invite (uid whitelist) OR the room's temporary code. All S→C except
  // room.invite. The join CODE rides the ws URL (?code=), not a control frame (it's presented before join).
  | { t: "room.code"; code: string }                          // S→C: your private room's join code (to share)
  | { t: "room.invite"; toUid: string }                       // C→S: whitelist an account into my private room + ping them
  | { t: "room.invited"; fromName: string; room: string; code: string } // S→C: invited to a private room — hop to `room` (code carries you in)
  | { t: "room.notice"; text: string }                        // S→C: a small private-room notice (e.g. "invite sent")
  | { t: "room.flags"; vip: boolean; private: boolean }       // S→C: the room's tier changed (e.g. VIP→public when the last VIP left)
  // 🌌 VIP-room movie night (docs/EVENTS.md "VIP nights"): the room's CREATOR schedules their own night,
  // room-scoped — it may freely clash with a global event (their room, their night; the global one skips
  // rooms with their own). Client-side reminders (Ǝ button + bossbar) run the SAME 1h/30m/10m/1m ladder.
  | { t: "room.event.set"; videoId: string; title: string; startsAt: number } // C→S (server-intercepted): schedule ("" videoId = cancel)
  | { t: "room.event"; videoId: string; title: string; startsAt: number; canHost: boolean }; // S→C: the room's night ("" = none); canHost = YOU may schedule here

export const BPM_MIN = 40;
export const BPM_MAX = 240;
export const MAX_CUES = 16;
export const MAX_FX = 16;
// watch rooms: YouTube ids are 11 chars of [A-Za-z0-9_-]; rate matches YouTube's supported range.
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const WATCH_RATE_MIN = 0.25;
export const WATCH_RATE_MAX = 2;
const cleanVideoId = (v: unknown): string => (typeof v === "string" && VIDEO_ID_RE.test(v) ? v : "");
const cleanRate = (r: unknown): number =>
  typeof r === "number" && Number.isFinite(r) ? Math.max(WATCH_RATE_MIN, Math.min(WATCH_RATE_MAX, r)) : 1;

/** A safe CSS colour (hex only) -- prevents a forged item.color from injecting CSS via
 *  any `style="background:${color}"` render path. Anything else falls back to a default. */
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const cleanColor = (c: unknown): string => (typeof c === "string" && HEX_COLOR.test(c) ? c : "#3399ff");
const clamp01 = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.8);
const cleanCues = (cues: unknown): Cue[] =>
  Array.isArray(cues)
    ? cues.slice(0, MAX_CUES).map((c) => ({ pos: Math.max(0, typeof c?.pos === "number" ? c.pos : 0), color: cleanColor(c?.color) }))
    : [];
const cleanPan = (p: unknown): number => (typeof p === "number" && Number.isFinite(p) ? Math.max(-1, Math.min(1, p)) : 0);
const cleanParams = (p: unknown): Record<string, number> | undefined => {
  if (!p || typeof p !== "object") return undefined;
  const out: Record<string, number> = {};
  let n = 0;
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (n >= 8) break;                                  // cap params per effect
    if (typeof v === "number" && Number.isFinite(v)) { out[k.slice(0, 16)] = v; n++; } // schema clamps client-side
  }
  return n ? out : undefined;
};
const cleanFx = (fx: unknown): FxRef[] =>
  Array.isArray(fx)
    ? fx.slice(0, MAX_FX).filter((f) => f && typeof f.id === "string").map((f) => {
        const ref: FxRef = { id: (f.id as string).slice(0, 24), intensity: clamp01(f.intensity) };
        const ps = cleanParams(f.params);
        if (ps) ref.params = ps;
        return ref;
      })
    : [];

/**
 * Apply a control mutation to a session in place and return whether it changed.
 * Lives in shared so client optimistic-apply and server authoritative-apply use
 * the EXACT same logic -- no drift between predicted and confirmed state.
 */
export function applyControl(state: SessionState, msg: ControlMsg): boolean {
  switch (msg.t) {
    case "state":
      state.bpm = msg.state.bpm;
      state.items = msg.state.items;
      state.masters = msg.state.masters ?? [];
      state.watches = msg.state.watches ?? [];
      state.sprays = msg.state.sprays ?? [];
      return true;
    case "spray.add": {
      // sanitize at the authority: a forged cid/pose can't inject garbage. Budgets: a player's oldest spray
      // makes room past SPRAY_MAX_PER_OWNER; the room drops its overall oldest past SPRAY_MAX_ROOM.
      const it = msg.item;
      if (typeof it.cid !== "string" || !/^[a-z0-9][a-z0-9-]{7,63}$/i.test(it.cid)) return false;
      if (!Number.isFinite(it.x) || !Number.isFinite(it.z) || !Number.isFinite(it.rot)) return false;
      it.x = Math.max(-WORLD_HALF, Math.min(WORLD_HALF, it.x));
      it.z = Math.max(-WORLD_HALF, Math.min(WORLD_HALF, it.z));
      it.rot = it.rot % (Math.PI * 2);
      let list = state.sprays ?? [];
      const mine = list.filter((s) => s.ownerKey === it.ownerKey).sort((a, b) => a.at - b.at);
      if (mine.length >= SPRAY_MAX_PER_OWNER) {
        const drop = new Set(mine.slice(0, mine.length - SPRAY_MAX_PER_OWNER + 1).map((s) => s.id));
        list = list.filter((s) => !drop.has(s.id));
      }
      list.push(it);
      if (list.length > SPRAY_MAX_ROOM) list = list.slice(list.length - SPRAY_MAX_ROOM);
      state.sprays = list;
      return true;
    }
    case "bpm":
      // per-owner: a player's tempo lives on THEIR master entry (created on demand), so changing it
      // never touches the room default or anyone else's jam.
      ensureMaster(state, msg.ownerKey, msg.ownerId).bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, msg.bpm));
      return true;
    case "item.add": {
      if (state.items.some((i) => i.id === msg.item.id)) return false;
      // sanitise untrusted item fields at the authority (forged/abusive control msgs):
      const it = msg.item;
      it.gain = clamp01(it.gain);
      it.color = cleanColor(it.color);
      it.name = typeof it.name === "string" ? it.name.slice(0, MAX_NAME_LEN) : "";
      it.offset = Math.max(0, typeof it.offset === "number" ? it.offset : 0);
      it.cues = cleanCues(it.cues);
      if (it.pan !== undefined) it.pan = cleanPan(it.pan);
      if (it.fx !== undefined) it.fx = cleanFx(it.fx);
      state.items.push(it);
      return true;
    }
    case "item.remove": {
      const n = state.items.length;
      state.items = state.items.filter((i) => i.id !== msg.id);
      return state.items.length !== n;
    }
    case "item.gain": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.gain = Math.max(0, Math.min(1, msg.gain));
      return true;
    }
    case "item.play": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.playing = msg.playing;
      it.startedAt = msg.startedAt;
      it.offset = Math.max(0, msg.offset);
      return true;
    }
    case "item.bpm": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.bpm = msg.bpm;
      return true;
    }
    case "item.warp": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.warp = msg.warp;
      return true;
    }
    case "item.preserve": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.preservePitch = msg.preservePitch;
      return true;
    }
    case "item.color": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.color = cleanColor(msg.color);
      return true;
    }
    case "item.cues": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.cues = msg.cues
        .map((c) => ({ pos: Math.max(0, c.pos), color: cleanColor(c.color) }))
        .sort((a, b) => a.pos - b.pos)
        .slice(0, MAX_CUES);
      return true;
    }
    case "item.pan": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.pan = cleanPan(msg.pan);
      return true;
    }
    case "item.fx": {
      const it = state.items.find((i) => i.id === msg.id);
      if (!it) return false;
      it.fx = cleanFx(msg.fx);
      return true;
    }
    case "master.fx": {
      ensureMaster(state, msg.ownerKey, msg.ownerId).fx = cleanFx(msg.fx);
      return true;
    }
    case "master.pan": {
      ensureMaster(state, msg.ownerKey, msg.ownerId).pan = cleanPan(msg.pan);
      return true;
    }
    case "watch.set": {
      const r = msg.ref;
      const theaterId = typeof r.theaterId === "string" && r.theaterId ? r.theaterId.slice(0, 32) : "main";
      state.watches ??= [];
      const existing = state.watches.find((w) => w.theaterId === theaterId);
      // sanitise the HOST-controlled fields; PRESERVE the SERVER-managed ones (frozen, viewers) so a host
      // play/pause/seek can't clobber an in-progress ad freeze or the viewer status list.
      const ref: WatchRef = {
        theaterId,
        hostKey: typeof r.hostKey === "string" ? r.hostKey : "",
        hostId: typeof r.hostId === "number" ? r.hostId : 0,
        videoId: cleanVideoId(r.videoId),
        playing: !!r.playing,
        startedAt: typeof r.startedAt === "number" ? r.startedAt : null,
        positionSec: Math.max(0, typeof r.positionSec === "number" ? r.positionSec : 0),
        rate: cleanRate(r.rate),
        allowJam: !!r.allowJam,
        frozen: existing?.frozen ?? false,
        viewers: existing?.viewers ?? [],
        vote: existing?.vote,               // the live 🗳️ vote is server-managed too
        queue: existing?.queue ?? [],       // play-now must not clobber the queue/requests
        requests: existing?.requests ?? [],
      };
      const i = state.watches.findIndex((w) => w.theaterId === theaterId);
      if (i >= 0) state.watches[i] = ref; else state.watches.push(ref);
      return true;
    }
    case "watch.clear": {
      if (!state.watches) return false;
      const n = state.watches.length;
      state.watches = state.watches.filter((w) => w.theaterId !== msg.theaterId);
      return state.watches.length !== n;
    }
    case "watch.queue.add": {
      const w = state.watches?.find((x) => x.theaterId === msg.theaterId); if (!w) return false;
      w.queue = [...(w.queue ?? []), cleanQueuedVideo(msg.item)].slice(0, 50);
      return true;
    }
    case "watch.queue.remove": {
      const w = state.watches?.find((x) => x.theaterId === msg.theaterId); if (!w || !w.queue) return false;
      if (msg.index < 0 || msg.index >= w.queue.length) return false;
      w.queue = w.queue.filter((_, i) => i !== msg.index);
      return true;
    }
    case "watch.queue.move": {
      // Reorder the queue: `to` is the GAP index (0..len, like the FX-chain drop gaps). Removing `from`
      // shifts later slots left by one, so adjust the target the same way moveFxToIndex does.
      const w = state.watches?.find((x) => x.theaterId === msg.theaterId); if (!w || !w.queue) return false;
      if (msg.from < 0 || msg.from >= w.queue.length) return false;
      const target = msg.from < msg.to ? msg.to - 1 : msg.to;
      const dst = Math.max(0, Math.min(w.queue.length - 1, target));
      if (dst === msg.from) return false; // dropped into its own gap -> no-op
      const q = w.queue.slice();
      const [item] = q.splice(msg.from, 1);
      q.splice(dst, 0, item!);
      w.queue = q;
      return true;
    }
    case "watch.req.add": {
      const w = state.watches?.find((x) => x.theaterId === msg.theaterId); if (!w) return false;
      const item = cleanQueuedVideo(msg.item); if (!item.videoId) return false;
      w.requests = [...(w.requests ?? []), item].slice(0, 30);
      return true;
    }
    case "watch.req.resolve": {
      const w = state.watches?.find((x) => x.theaterId === msg.theaterId); if (!w || !w.requests) return false;
      if (msg.index < 0 || msg.index >= w.requests.length) return false;
      const req = w.requests[msg.index]!;
      w.requests = w.requests.filter((_, i) => i !== msg.index);
      if (msg.approve && req.videoId) w.queue = [...(w.queue ?? []), req].slice(0, 50);
      return true;
    }
    case "watch.status":
    case "watch.ended":
    case "watch.vote.start":
    case "watch.vote.cast":
      return false; // server-intercepted (Room.reconcileWatch / handleWatchEnded / handleVote*); never applied to session state directly
    case "chess.seat": {
      const seats = state.chessSeats ?? (state.chessSeats = {});
      const id = msg.playerId ?? 0; // stamped server-side in authorize()
      if (msg.take) {
        if (seats[msg.side] != null && seats[msg.side] !== id) return false; // held by someone else
        if (seats[msg.side] === id) return false;                            // already mine -> no change
        seats[msg.side] = id; return true;
      }
      if (seats[msg.side] !== id) return false;                              // can only release my own
      delete seats[msg.side];
      // CHESS END: a player walking off the balcony when the game is finished resets the field for the next pair.
      if (isGameOver(state.chess)) state.chess = startGame();
      return true;
    }
    case "chess.move": {
      const g = state.chess; if (!g) return false;
      const seatKey = g.turn === "w" ? "w" : "e"; // white plays the west balcony, black the east
      if (state.chessSeats?.[seatKey] !== msg.playerId) return false; // only the seated side-to-move may move
      const ng = applyMove(g, { from: msg.from, to: msg.to, promo: msg.promo });
      if (!ng) return false;
      state.chess = ng; return true;
    }
    case "chess.reset": {
      const pid = msg.playerId; // either seated player may start a fresh game
      if (state.chessSeats?.w !== pid && state.chessSeats?.e !== pid) return false;
      state.chess = startGame(); return true;
    }
    case "coaster.seat": {
      const cs = state.coaster ?? (state.coaster = { seats: {}, ready: [] });
      const id = msg.playerId ?? 0, i = msg.index;
      if (i < 0 || i >= COASTER_SEATS) return false;
      if (msg.take) {
        if (cs.startedAt != null) return false;                         // can't board a moving train
        if (cs.seats[i] != null && cs.seats[i] !== id) return false;    // taken by someone else
        if (cs.seats[i] === id) return false;                           // already mine -> no change
        cs.seats[i] = id; return true;
      }
      if (cs.seats[i] !== id) return false;                             // can only release my own seat
      delete cs.seats[i];
      cs.ready = cs.ready.filter((x) => x !== i);
      if (Object.keys(cs.seats).length === 0) { cs.startedAt = undefined; cs.deadline = undefined; cs.ready = []; } // empty -> reset
      return true;
    }
    case "coaster.ready": {
      const cs = state.coaster; if (!cs) return false;
      const id = msg.playerId ?? 0, i = msg.index;
      if (cs.startedAt != null) return false;        // already running
      if (cs.seats[i] !== id) return false;          // must be the rider of that seat
      if (cs.ready.includes(i)) return false;        // already ready
      cs.ready.push(i); return true;                 // Room.updateCoaster stamps the launch/countdown
    }
    case "arcade.box": {
      const a = state.arcades ?? (state.arcades = { players: {}, scores: {} });
      const id = msg.playerId ?? 0, m = msg.machine;
      if (m < 0 || m >= ARCADE_MACHINES) return false;
      if (msg.take) {
        if (a.players[m] != null && a.players[m] !== id) return false; // box taken by someone else
        if (a.players[m] === id) return false;                          // already mine -> no change
        a.players[m] = id; return true;                                 // Room.updateArcades arms the match when both fill
      }
      if (a.players[m] !== id) return false;                            // can only leave my OWN box
      delete a.players[m];
      a.startAt = undefined; a.endAt = undefined; a.scores = {};        // leaving aborts/cancels the match (re-armed if both fill again)
      return true;
    }
    case "arcade.score": {
      const a = state.arcades; if (!a) return false;
      const id = msg.playerId ?? 0, m = msg.machine;
      if (a.players[m] !== id) return false;                  // must own the box
      if (a.startAt == null || a.endAt == null) return false; // only during a scheduled/live match
      const prev = a.scores[m] ?? 0;
      if (msg.score <= prev || msg.score > prev + 3) return false; // monotonic + anti-spike (≤ one basket's worth)
      a.scores[m] = msg.score; return true;
    }
    case "piano.box": {
      const pr = state.pianos ?? (state.pianos = { players: {}, scores: {}, song: "twinkle", mode: "normal", durMs: 0 });
      const id = msg.playerId ?? 0, m = msg.machine;
      if (m < 0 || m >= PIANO_VERSUS_MACHINES) return false;
      if (msg.take) {
        if (pr.players[m] != null && pr.players[m] !== id) return false; // box taken by someone else
        if (pr.players[m] === id) return false;                          // already mine -> no change
        pr.players[m] = id; return true;                                 // Room.updatePianos arms the match when both fill
      }
      if (pr.players[m] !== id) return false;                            // can only leave my OWN box
      delete pr.players[m];
      pr.startAt = undefined; pr.endAt = undefined; pr.scores = {};      // leaving aborts/cancels the match (re-armed if both fill again)
      return true;
    }
    case "piano.song": {
      const pr = state.pianos; if (!pr) return false;
      const id = msg.playerId ?? 0;
      if (pr.players[0] !== id && pr.players[1] !== id) return false;     // only a box holder may pick the song
      if (pr.startAt != null) return false;                              // locked once a match is armed/live (idle only)
      if (msg.mode !== "normal" && msg.mode !== "hard") return false;
      pr.song = String(msg.song).slice(0, 64);
      pr.mode = msg.mode;
      pr.durMs = Math.max(0, Math.min(PIANO_MAX_GAME_MS, Math.floor(msg.durMs) || 0)); // server clamps (forged durMs can't hang a match)
      return true;
    }
    case "piano.score": {
      const pr = state.pianos; if (!pr) return false;
      const id = msg.playerId ?? 0, m = msg.machine;
      if (pr.players[m] !== id) return false;                  // must own the box
      if (pr.startAt == null || pr.endAt == null) return false; // only during a scheduled/live match
      const prev = pr.scores[m] ?? 0;
      if (msg.score <= prev || msg.score > prev + 5000) return false; // monotonic + generous anti-spike (dense passages score fast)
      pr.scores[m] = msg.score; return true;
    }
    case "swing.seat": {
      const sw = state.swing ?? (state.swing = { seats: {}, ready: [] });
      const id = msg.playerId ?? 0, i = msg.index;
      if (i < 0 || i >= SWING_SEATS) return false;
      if (msg.take) {
        if (sw.startedAt != null) return false;                       // can't board a spinning ride
        if (sw.seats[i] != null && sw.seats[i] !== id) return false;  // taken by someone else
        if (sw.seats[i] === id) return false;                         // already mine -> no change
        sw.seats[i] = id; return true;
      }
      if (sw.seats[i] !== id) return false;                           // can only release my own seat
      delete sw.seats[i];
      sw.ready = sw.ready.filter((x) => x !== i);
      if (Object.keys(sw.seats).length === 0) { sw.startedAt = undefined; sw.deadline = undefined; sw.ready = []; } // empty -> reset
      return true;
    }
    case "swing.ready": {
      const sw = state.swing; if (!sw) return false;
      const id = msg.playerId ?? 0, i = msg.index;
      if (sw.startedAt != null) return false;        // already running
      if (sw.seats[i] !== id) return false;          // must be the rider of that seat
      if (sw.ready.includes(i)) return false;        // already ready
      sw.ready.push(i); return true;                 // Room.updateSwing stamps the launch/countdown
    }
    case "ghost.seat": {
      const gs = state.ghost ?? (state.ghost = { seats: {}, ready: [] });
      const id = msg.playerId ?? 0, i = msg.index;
      if (i < 0 || i >= GHOST_CARS) return false;
      if (msg.take) {
        if (gs.startedAt != null) return false;                      // can't board a moving train
        if (gs.seats[i] != null && gs.seats[i] !== id) return false; // car taken by someone else
        for (const k of Object.keys(gs.seats)) if (gs.seats[+k] === id && +k !== i) { delete gs.seats[+k]; gs.ready = gs.ready.filter((x) => x !== +k); } // a rider holds ONE car
        if (gs.seats[i] === id) return false;                        // already mine -> no change
        gs.seats[i] = id; return true;
      }
      if (gs.seats[i] !== id) return false;                          // can only leave my own car
      delete gs.seats[i];
      gs.ready = gs.ready.filter((x) => x !== i);
      if (Object.keys(gs.seats).length === 0) { gs.startedAt = undefined; gs.deadline = undefined; gs.ready = []; } // empty -> reset
      return true;
    }
    case "ghost.ready": {
      const gs = state.ghost; if (!gs) return false;
      const id = msg.playerId ?? 0, i = msg.index;
      if (gs.startedAt != null) return false;        // already running
      if (gs.seats[i] !== id) return false;          // must be the rider of that car
      if (gs.ready.includes(i)) return false;        // already ready
      gs.ready.push(i); return true;                 // Room.updateGhost stamps the launch/countdown
    }
  }
  return false; // party.* (server-intercepted, never reaches here) + any future non-state control → no-op
}

/** Sanitise a queue/request item (clean video id + bounded title/name). */
function cleanQueuedVideo(v: QueuedVideo): QueuedVideo {
  return {
    videoId: cleanVideoId(v?.videoId ?? ""),
    title: String(v?.title ?? "").slice(0, 120),
    byId: typeof v?.byId === "number" ? v.byId : 0,
    byName: String(v?.byName ?? "").slice(0, 40),
  };
}

/** Find (or create) the master-bus entry for an owner. ownerId is refreshed each time (it's the
 *  ephemeral presence id; ownerKey is the stable identity). */
function ensureMaster(state: SessionState, ownerKey: string, ownerId: number): MasterRef {
  state.masters ??= [];
  let m = state.masters.find((x) => x.ownerKey === ownerKey);
  if (!m) { m = { ownerKey, ownerId }; state.masters.push(m); }
  else m.ownerId = ownerId;
  return m;
}
