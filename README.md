# moonlite-netcode

This is the `shared` package out of [MoonLite](https://play.moonlite.gg) — the multiplayer 3D "after-hours park" I've been building solo since June 2026. It's the part of the codebase that both the browser client and the Node relay import: the binary wire protocol, the clock sync, the position quantization, the session/control-plane model, and the deterministic simulations for every mini-game in the park. It has zero dependencies and it's the most heavily tested code I own (14 test files, ~200 cases), so it made sense to publish it on its own.

Nothing here talks to a server or touches the DOM. It's all pure functions and typed encoders/decoders.

## The idea in one paragraph

Most "everyone in one 3D room" projects fall over for the same reason: every event fans out to every player over the same reliable channel, so O(n²) traffic and a music glitch every time someone spams an emote. MoonLite splits traffic into three planes that never share a buffer:

- **control** — reliable, ordered, rare JSON (`ControlMsg`). Mix state, who owns what, room state.
- **presence** — lossy, int16-quantized positions, batched by the server at a fixed 15 Hz tick, culled by area-of-interest, interpolated client-side. A player input is 7 bytes; a snapshot is 8 bytes of header + 9 bytes per player, and after the first keyframe only players whose quantized state changed are sent.
- **reaction** — lossy, batched, and past a distance the crowd collapses into aggregate counts.

The server's per-tick work is bounded by the tick rate, not by how hard clients hammer it. Same philosophy for the mini-games: nothing streams frames. Each game is a pure `step(state, inputs)` function that both sides run; the wire only carries tick-stamped input ops and the occasional snapshot for late joiners (a whole whack-a-mole game fits in 54 bytes). That's also why they're so easy to test — the tests caught a wrong Catmull-Rom coefficient in the kart track, a pinball ball getting re-energised forever by a slingshot, and a "toddler at the wheel" case where random steering wedged a kart into the barriers.

## What's inside

| file | what |
|---|---|
| `protocol.ts` | ~60 message types with hand-rolled `Reader`/`Writer` codecs, plus `spliceRelay` (the relay re-tags a client frame without re-encoding it) |
| `quantize.ts` | position/angle ↔ int16 |
| `clock.ts` | `ClockSync` — shared time base so every device hits beat N at the same instant |
| `constants.ts` | tick rate, AoI radius, rate limits, room caps… all in one place |
| `session.ts` | the control-plane model (`ControlMsg`, `applyControl`) |
| `chess.ts` `pool.ts` `bowling.ts` `golf.ts` `pinball.ts` `whack.ts` `kart.ts` `piano.ts` | deterministic game sims |
| `coaster.ts` `swingride.ts` `ghosttrain.ts` | ride paths — a seat position is a pure function of a networked `startedAt` |

## Numbers, since people ask

Load-tested with a bot that speaks this exact protocol (see [ws-loadbot](https://github.com/lectorsalamanca/ws-loadbot)) against a €4/month 2-vCPU Hetzner box through the real Cloudflare path: 480 concurrent players across 24 rooms at 1.5–2.5 ms worst tick against a 66 ms budget, zero drops. One event room holds ~300 all-active players comfortably.

## Using it

```
npm i github:lectorsalamanca/moonlite-netcode
```

```ts
import { encodeInput, decodeSnapshot, ClockSync, newPinball, pinballOp, pinballTicks } from "moonlite-netcode";
```

`npm test` runs the suite, `npm run typecheck` runs tsc in strict mode with `noUncheckedIndexedAccess` on (which is why you'll see a lot of `!`).

## Caveats

This is a snapshot extracted from a private monorepo, so it's shaped by one game's needs rather than being a general library. I'll keep it roughly in sync but the monorepo is the source of truth. MIT, do what you want with it.
