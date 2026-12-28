# 0833. `Graphics.deviceState` tells a game when the graphics device is lost or gone for good, as a field it reads

- **Status:** Accepted (2026-12-25; built by task C13 the same day)
- **Date:** 2026-12-25
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0832 (item 9 asks for this record), 0827, 0828, 0017 (no engine event system), 0010 (no renderer type
  in the public API), 0829

## Glossary

- **Graphics device:** the browser's handle to the graphics card (`GPUDevice`). The browser can take it away at any
  time: a driver update, the card removed, the GPU process restarted. Everything drawn with it is gone.
- **Lost:** the device was taken away and the engine is asking for another. Usually one comes back within seconds.
- **Unavailable:** the engine asked three times (at once, after 1 second, after 5) and got none. Nothing will be drawn
  again until the page reloads.

## Context

From task C1 (stage c1) the render core's host makes the graphics device and owns what happens when it is lost
(`architecture.md` §2.2 and §3.4; `src/engine/render/babylon/sharedDevice.ts` already holds the state and the three
requests for the proof's shared device). While a replacement is being made the host holds the World behind the loading
screen and re-uploads what it kept. When no replacement comes, the surface keeps its last picture and the game goes on
running blind: it cannot tell its player anything, because nothing public says what happened.

The design planned a public field "with an event" (ruling R23, contract A18, `api-and-models.md` §5.4), and ADR 0832
item 9 asks for its record before task C13 builds it. The engine has no event system (ADR 0017): a behaviour learns of
a change by reading data.

## Decision

**1. One read-only field: `Graphics.deviceState: "ready" | "lost" | "unavailable"`.**

| Value | Means | What a game does |
|---|---|---|
| `"ready"` | the device is there | nothing |
| `"lost"` | the device was lost and the engine is getting another; the World is held and the loading screen is up | nothing; it becomes `"ready"` or `"unavailable"` |
| `"unavailable"` | no device came back, or the renderer could not be started again (it failed three times in a row: completed 2026-12-28, below); nothing will be drawn until the page reloads | shows its own message (HTML, since the canvas is frozen), saves, offers a reload |

**2. No event.** A game reads the field, in a behaviour's `update` or a system, as it reads `Graphics.quality`
(ADR 0017). The design's "with its event" is dropped; `api-and-models.md` §1 and §5.4 and `architecture.md` §3.4 and
§9 are corrected to say so.

**3. It is true whichever renderer owns the device.** Where the core's host owns it (from C1, with a
`Graphics.renderCore` switch that needs the device), the field is the host's state. Where Babylon owns it, the field
follows Babylon's own lost and restored notifications, and is `"unavailable"` when its re-initialisation fails. On
the WebGL2 fallback it follows the context's lost and restored events the same way.

**4. It describes the main surface's device.** Previews and thumbnails in the editor keep their own devices and do
not change it. With no surface yet it reads `"ready"`.

*Completed while building (2026-12-28, CM3's fix round 3; the record was silent on both):* **which surface is the main
one among several World surfaces** (the editor's scene view and the game it plays, a tile, a surface prepared hidden):
the newest that still draws, its device lost and being replaced included; a surface that is starting, that only waits
for the page's one render core, or that draws no more is passed over while another draws, and `"unavailable"` is read
only where no other surface is followed. A surface that draws nothing cannot say what the game draws on. And **a
renderer that gives up** (the render core threw or trapped and could not be started again three times in a row) reads
`"unavailable"` like a device that never came back: to a game the two are the same, and the remedy is the same.

**5. No renderer type and no reason string in it** (ADR 0010). The browser's reason for the loss goes to the console
and to `diagnostics()`, not to the field.

**6. Built by task C13** (`Graphics.ts`, with tests through `Graphics` itself: a device destroyed on purpose reads
`"lost"` then `"ready"`; three refused requests read `"unavailable"`), after C1. The `FrameStats` additions the
design planned beside it are not part of this record; the worker's get their own at stage (w) (ADR 0832 item 9).

## Alternatives considered

- **A field and an event** (the design's wording). The engine has no event system (ADR 0017), and a state that changes
  a few times in a session is cheap to read each frame.
- **A boolean `Graphics.deviceLost`.** It cannot tell "wait" from "give up", which is the one thing a game acts on.
- **A `diagnostics()` value only.** Diagnostics are for tools; a shipped game needs this to tell its player.
- **Expose the reason** (`"destroyed"`, the browser's message). It is a renderer detail, different on every platform,
  and a game can do nothing different with it.
- **Wait for stage (e).** From C1 the engine, not Babylon, decides that no device is coming back; the game should be
  able to learn that from the same step.

## Consequences

**Positive**
- A game can tell its player the truth when graphics are gone for good, and save first.
- One field covers the core, Babylon and the WebGL2 fallback, so it does not change when Babylon leaves.

**Negative / costs**
- A public member to keep (2 days, task C13, in the plan).
- The Babylon-owned path needs its own wiring to Babylon's notifications, removed with Babylon in stage (e).
- A game that never reads it behaves as today.

## Deprecates

Nothing. In the design: the "event" of ruling R23 and contract A18.

## Open questions

- Whether the editor should show `"unavailable"` itself (a banner over the viewport) rather than leave it to the
  game. Proposed: yes, in stage (e), with the editor's own device handling.

## References

- `docs/design/0827-render-core/architecture.md` §2.2, §3.4, §9; `api-and-models.md` §1, §5.4, task C13 (§11.5)
- `docs/design/0827-render-core/rulings.md` R23; `contracts-from-architect.md` A18
- `src/engine/render/babylon/sharedDevice.ts` (the state and the three requests, as built for the proof)
- `docs/decisions/0017-user-systems-and-data-components.md`
