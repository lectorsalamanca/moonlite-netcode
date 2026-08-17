/**
 * Tunables shared by client + server. Keep these here so the wire format and
 * the simulation never disagree about units, rates, or world bounds.
 */

export enum Mode {
  /** Up to ~20 people, everyone can hold audible tracks + FX. */
  Lobby = 0,
  /** 100..1000+ people, 1-2 jammers audible, rest are synced listeners. */
  Event = 1,
}

// Capacity plan (user, 2026-07-07): the 1000+ mega-event ambition is dropped — every room shape now fits
// one CX box (drill: 480 lobby players @ ~2ms, 300 all-active event players "playable"). Regular lobbies
// stay 20; the "Event" tier is repurposed as VIP rooms capped at ~100 (VIP = who may create them; entitlement
// + private/coded VIP rooms are the next batch). maxJammers for VIP is left at 2 pending the VIP jam design.
export const MODE_LIMITS = {
  [Mode.Lobby]: { maxPlayers: 20, maxJammers: 20 },
  [Mode.Event]: { maxPlayers: 100, maxJammers: 2 },
} as const;

/** Server simulation + snapshot broadcast rate (Hz). */
export const TICK_HZ = 15;
export const TICK_MS = 1000 / TICK_HZ;

/** How often each client samples + sends its own input (Hz). */
export const INPUT_HZ = 12;
export const INPUT_MS = 1000 / INPUT_HZ;

/**
 * World is a square arena centered on origin. Positions are quantized to int16
 * across this range, giving ~ (WORLD_SIZE / 65535) m resolution -- plenty for a
 * dance floor and 2 bytes instead of an 8-byte double.
 */
export const WORLD_SIZE = 500; // meters across (was 400; +50m walkable on every side -> rides sit well inside the
// edge so the camera spring-arm no longer clips the world boundary near them). WORLD_HALF drives the server +
// client movement clamps, presence quantization range, ground plane, and ground picks — all follow this one value.
export const WORLD_HALF = WORLD_SIZE / 2;

/** Movement speed in m/s, applied client-side; server validates against it. */
export const MOVE_SPEED = 8;

/**
 * Area-of-interest radius (meters). In Event mode, full-rate position updates
 * are only sent for players within this radius; the rest collapse to aggregate
 * crowd density. This is what makes 1k+ affordable.
 */
export const AOI_RADIUS = 40;

/** Max full-detail neighbours streamed to a client per tick (hard cap). */
export const AOI_MAX_NEIGHBOURS = 80;

// 🎨 world sprays (player graffiti decals). The PNG bytes live in R2 (golden rule); the session only carries
// tiny {cid, pose, at} rows. Budgets keep the data bounded with zero visual compromise: a player's 4th spray
// replaces their oldest, a room holds at most SPRAY_MAX_ROOM, and every spray fades out after SPRAY_TTL_MS
// (each client derives the fade locally from `at` + the shared clock — no per-frame network).
export const SPRAY_TTL_MS = 30 * 60_000;   // sprays fade away after 30 minutes
export const SPRAY_MAX_PER_OWNER = 3;      // active sprays per player (a 4th replaces their oldest)
export const SPRAY_MAX_ROOM = 60;          // hard cap per room (oldest dropped)
export const SPRAY_COOLDOWN_MS = 10_000;   // min gap between placements (server-enforced)

/**
 * Control-plane interest radius (meters): a player's media items are only SENT to
 * clients within this distance of the owner (proximity-scoped control plane, the
 * Stage-2 of "don't stream every mix to everyone"). Matches AoI so you still see a
 * jam's circle as you approach and can walk in to mix it.
 */
export const CONTROL_RADIUS = AOI_RADIUS;

/**
 * Listening-circle radius (meters): inside this you HEAR a player's stems and their
 * LIVE synth (notes + patch) -- the actual audio earshot, tighter than CONTROL_RADIUS
 * (which is just "see the jam exists"). Live notes/patch only stream within this.
 */
export const LISTEN_RADIUS = 14;

/**
 * Watch-party theater (social co-watching). A FIXED in-world location (unlike jams, which ride a player).
 * Walk inside `WATCH_ZONE_RADIUS` of the zone centre to join (the client creates the video player); the
 * server only SENDS the watch state to players within `WATCH_RECEIVE_RADIUS` (a small margin so it's ready
 * as you arrive). So once you walk well clear of the theater you stop receiving the media's content AND its
 * sync info — it's gated by the THEATER's location, not the host's body.
 */
export const WATCH_ZONE_X = 0;
export const WATCH_ZONE_Z = -55;         // moved further out from the hub (was -45) so the theater sits on open ground
export const WATCH_ZONE_RADIUS = 16;     // client: create/teardown the VIDEO as you cross this (content stops here on leave)
// server: relay the tiny watch STATE within this. Wider than the zone so (a) it's ready as you approach and
// (b) the jam-blocker (which keeps a jam circle out of the watch circle: gap = WATCH_ZONE_RADIUS + LISTEN_RADIUS
// = 30m) has the state before a jammer is close enough to disturb watchers. Only a few control bytes — the
// VIDEO content still stops at the zone.
export const WATCH_RECEIVE_RADIUS = 34;
// The single fixed theater's id (client watch UI + the relay's event injection must agree on it).
export const WATCH_THEATER_MAIN = "main";
// 🌌 Reserved WatchRef.hostKey while a scheduled EVENT drives the cinema (docs/EVENTS.md batch 3): no
// player cid can ever be this (cids are UUIDs / "acct:…"), so nobody "is" the host — the relay owns the
// timeline, every client is a viewer, and the watch tab is locked until the event ends in that room.
export const WATCH_EVENT_HOST_KEY = "🌌event";

/**
 * Giant chess (a fixed in-world attraction, like the theater). The board sits on the theme-park side. Only
 * players within `CHESS_RECEIVE_RADIUS` of the board centre receive the LIVE game state (real piece positions +
 * the seat occupancy); everyone farther just renders the static opening tableau locally (zero bytes). Wide
 * enough to cover both balconies (±18m) and the N/S spectator stands, so players AND watchers see the live game.
 */
export const CHESS_BOARD_X = -75;
export const CHESS_BOARD_Z = 105;
export const CHESS_RECEIVE_RADIUS = 40;

/**
 * Basketball arcade — a fixed in-world 1v1 attraction (two cabinets side by side: 0 = yellow, 1 = purple). Like
 * chess, only players within `ARCADE_RECEIVE_RADIUS` of the cabinets get the LIVE match state (box occupancy +
 * scores + clock anchors); far players render idle signs. Ball THROWS are streamed as one-shot relay events
 * (`MsgType.Bball`), AoI-culled exactly like notes and NEVER stored — so cost is bounded by throws (~1/s), not
 * frames. Each near client re-simulates the identical parabola from that one event (the golden rule).
 */
export const ARCADE_X = 70;          // cabinet-pair centre (open ground east of the hub; tune freely)
export const ARCADE_Z = 60;
export const ARCADE_RECEIVE_RADIUS = 40;
export const ARCADE_MACHINES = 2;            // two cabinets
export const ARCADE_COUNTDOWN_MS = 5_000;    // both boxes filled -> 5s to tip-off
export const ARCADE_GAME_MS = 60_000;        // a match is 60s; most baskets wins
export const ARCADE_RESULT_MS = 6_000;       // hold the winner this long, then rematch if both stay (else idle)
export const ARCADE_BASKET_POINTS = 2;       // points per made basket (so the sign racks up like the real machine)

/**
 * Swing ride (chairoplane / wave swinger) — a fixed clock-driven attraction. Like the coaster, the entire motion
 * is a pure function of a networked `startedAt`, so it costs ~nothing on the wire; its tiny seat/ready state ships
 * GLOBALLY (it spins tall and visible from across the map, and riders are placed from the shared clock).
 */
// On the hub's centre-line (X=0), on the OPPOSITE side from the cinema (which sits at -Z): the ghost-train entry is
// adjacent to the hub and the swing ride is farther out along the same line (cinema --- hub --- tunnel --- swing).
/**
 * Piano-Hero arcade — a falling-notes rhythm game (Synthesia/Guitar-Hero style, but with REAL piano notes the
 * player performs on the keyboard). FOUR cabinets in a row: two SOLO (purely local — no networking at all) and
 * two that form ONE 1v1 pair (machine 0/1). The 1v1 pair syncs EXACTLY like the basketball arcade: only the live
 * SCORE + the chosen song/mode + the match clock anchors travel the wire (AoI-scoped to `PIANO_RECEIVE_RADIUS`).
 * Every client renders the identical falling-note stream LOCALLY from the shared chart id + `startAt` — no
 * per-note bytes ever cross the server (the golden rule). Solo cabinets carry zero network state.
 */
export const PIANO_X = 95;          // cabinet-row centre (open ground east of the basketball arcade; tune freely)
export const PIANO_Z = 60;
export const PIANO_RECEIVE_RADIUS = 40;
export const PIANO_VERSUS_MACHINES = 2;       // the two 1v1 cabinets (the two solo ones are client-only)
export const PIANO_COUNTDOWN_MS = 5_000;      // both versus boxes filled -> 5s to the song start
export const PIANO_RESULT_MS = 8_000;         // hold the win/lose result this long, then rematch if both stay
export const PIANO_MAX_GAME_MS = 600_000;     // clamp a song's length server-side (10 min) so a forged durMs can't hang a match

export const SWING_X = 0;
export const SWING_Z = 100;

/**
 * 🪩 MOON CADET pinball — a solo machine IN the arcade plaza (user placement, 2026-08-13): across the
 * corridor from the basketball/piano rows (which face +z), front facing NORTH (−z) straight at the old
 * arcades, ~14 m of plaza between them — and well away from the bowling alley (111,27) to the SE.
 * Sim + netcode contract in shared/pinball.ts: tick-stamped input ops + snapshot heartbeats,
 * deterministic re-sim — no frame ever crosses the wire.
 */
export const PINBALL_X = 74;
export const PINBALL_Z = 74;

/** 🔨 MOON MOLES whack-a-mole — just LEFT of the pinball as you face the machines from the plaza
 *  (player faces south → left = east), same row, front facing NORTH at the old arcades like its
 *  neighbour. Solo + streamed: sim/netcode contract in shared/whack.ts. */
export const WHACK_X = 80;
export const WHACK_Z = 74;

/** Ghost-train (korku tüneli) entrance — a fixed in-world structure (a spooky sign + stairs descending into an
 *  underground landing). Client-only scenery for now; the ride through the tunnel comes later. */
export const KORKU_X = 0;
export const KORKU_Z = 46;

/** Hard caps to bound abuse of the (unauthenticated) control plane. */
export const MAX_ITEMS_PER_OWNER = 16; // a player can't flood the session (world shows ~8 stems)
export const MAX_NAME_LEN = 80;        // track-name length (also bounds broadcast size)

/** Reaction / emote ids (number keys 1-6). One byte on the wire. Rendered as drawn yellow emoji faces. */
export enum Emote {
  None = 0,
  Laugh = 1,        // 😂
  Love = 2,         // 😍
  Cool = 3,         // 😎
  Cry = 4,          // 😢
  Shocked = 5,      // 😱
  Dissatisfied = 6, // 😒
}

/** Per-client server-side rate limits (events per second). */
export const RATE_LIMIT = {
  emotePerSec: 4,
  controlPerSec: 30,
  notePerSec: 128, // live-jam note PLANE (notes + aftertouch + expression share this): fast playing + bends
  chatPerSec: 1,   // chat is ROOM-WIDE fan-out (never AoI-culled) -> its own tiny bucket, not the control bucket
  chatBurst: 3,    // humans don't type faster; a short burst absorbs quick back-to-back lines
  inputPerSec: 40, // movement floor: legit clients send 12 Hz; a per-frame flooder gets dropped past this
  inputBurst: 30,  // absorbs reconnect/tab-refocus bursts without dropping real movement
} as const;

/**
 * Live-note lookahead (ms): a played note is stamped to sound at shared-time + this, so the
 * event reaches every nearby client before its scheduled moment and fires together. Must
 * exceed worst-case one-way latency; you hear your OWN notes instantly (dry, local).
 */
export const NOTE_LOOKAHEAD_MS = 120;
