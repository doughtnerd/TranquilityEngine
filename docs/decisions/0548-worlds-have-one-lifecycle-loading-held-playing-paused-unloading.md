# 0548. Worlds have one lifecycle (idle, loading, held, playing, paused, suspended, unloading, destroyed), separate from whether they're shown or heard

- **Status:** Proposed
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0032, 0034, 0068, 0132, 0157, 0239, 0547

## Context

A World's lifetime is a few unrelated switches today:
- `WorldHandle.pause()` / `resume()` set `World._paused`. A paused World skips its frames; the editor can redraw it
  without stepping (`World.redraw`). Nothing else changes.
- `loadScene` resolves at the swap. Nothing says when a load has finished warming up and lighting, or whether a World is
  between loads.
- `destroy()` tears down at once.
- Whether a World is shown is the view allocator's business (`_handView`, tiles, ADR 0034 and 0068). Whether it's heard
  is decided per frame by the audio system (`reportView` in `plugins/audio/runtime/audioSystem.ts`): only the World
  with the view is audible.

**Problems this causes:**
- **Paused Worlds keep playing silently.** The audio rule (A3.4b, architecture §3.9) makes a World without the view
  inaudible: its voices go *virtual*, keeping time in silence, and aren't stopped. A paused World is just a World
  without the view, so its voices keep running. In the pirates sample the menu's looping ocean (`menu.scene.json`,
  `Ocean Sound`) shows as playing for the whole match, a second voice in the audio profiler beside the arena's own. It
  holds a voice slot and advances its playlist for nothing.
- **ADR 0547 needs a World that has loaded but mustn't start.** A match World loaded behind the menu would otherwise run
  the arena's `onStart`, physics and sounds while hidden. The hold described there is ad hoc unless Worlds have it.
- **Games can't ask a World what it's doing.** Scripts and the editor read `paused` and `alive` and guess the rest.

Unity has scenes loading with `allowSceneActivation = false` (loaded and held until released) and
`OnApplicationPause`. Unreal has level streaming states (unloaded, loading, loaded, visible) and `SetGamePaused`.
Godot has `process_mode` per node and `SceneTree.paused`. None of them separates "held after loading" from "paused" as
first-class World states, but all have both.

## Decision

### Two separate things: lifecycle and presentation

- **Lifecycle** is what a World *does*: whether it steps, starts content, plays sound.
- **Presentation** is whether it's *shown* (has the view or a tile, or draws hidden) and *heard* (the World with the
  view is audible; others are virtual).

The two combine freely. A playing World without the view runs and is virtual (an editor World beside play mode). A
held World can draw hidden (ADR 0547's match World).

### The states

```ts
export type WorldState = "idle" | "loading" | "held" | "playing" | "paused" | "suspended" | "unloading" | "destroyed";
```

| State | Steps systems and scripts | Starts new content (`onStart`, play-on-awake) | Audio | Drawn |
|---|---|---|---|---|
| **idle**: created, no scene yet | yes | — | as presentation | if it has a surface |
| **loading**: a load is preparing assets and warming up; the old scene, if any, carries on | yes | the old scene's only | as presentation | yes: the old scene, plus warm-up batches |
| **held**: the load has swapped in; the World waits for `play()` | **no** | **no** (deferred to `play()`) | **silent**: no voices start; voices from before the hold are paused | yes, without stepping (for readiness: captures, the frame phase) |
| **playing** | yes | yes | as presentation (audible with the view, else virtual) | yes |
| **paused** | **no** | **no** | **paused**: every voice is paused, keeping its position; not playing, not virtual | only when redrawn |
| **suspended**: kept in memory, its GPU and audio resources released | no | no | **stopped**: voices stop; looping and play-on-awake sources restart on `play()`, one-shots are dropped | no: its surface, meshes, textures and pipelines are released |
| **unloading**: `unload()` called | no | no | voices fade out over 50 ms, then stop | no |
| **destroyed** | — | — | — | — |

Notes on the states:
- **Network in held and paused:** the connection is kept alive (heartbeats continue) and incoming messages wait in its
  transport. They're delivered in order when the World plays.
- **Asset and pipeline work** (loads, async compiles, probe captures) carries on in every state up to unloading, except
  suspended. Those are promises and GPU work, not systems.
- **Suspended** keeps the World's ECS data, scripts' fields and network session, and frees what can be rebuilt from
  them: its render surface and everything on it (meshes, textures, pipelines, probe captures) and its audio voices.
  `play()` (or `pause()`, to restore without starting) rebuilds them: the World is `loading` while its assets reload
  and warm up (ADR 0547 progress applies), then plays or pauses. **Use cases:** the menu World behind a match (its
  scene, textures and ocean hold GPU memory for the whole match: real cost on mobile, Switch and low-end PCs), and a
  streamed level kept behind the player. A suspended network client keeps heartbeats like a paused one; a host that
  suspends longer than the server's timeout is dropped as now.
- **`loading` and additive loads:** a World that is playing and loads additively stays `playing`, with `loading` as a
  separate flag (below). `loading` as a state is for a World whose first or replacing scene is on its way.

### The API

```ts
interface WorldHandle {
  readonly state: WorldState;
  /** A load is in progress (additive loads into a playing World included). */
  readonly loading: boolean;
  /** The last load reached readiness (ADR 0547). */
  readonly ready: boolean;
  /** ADR 0547: progress of the current load, or null. */
  loadProgress(): LoadProgress | null;
  /** Load a scene. Resolves at the swap. `hold`: enter `held` at the swap instead of playing. */
  load(path: string, options?: { additive?: boolean; hold?: boolean; onProgress?: LoadProgressCallback }): Promise<void>;
  /** Resolves when the last load is ready (ADR 0547). */
  whenReady(): Promise<void>;
  /** From held or paused: step again; held content's `onStart` and play-on-awake run now. */
  play(): void;
  pause(): void;
  /** Release the World's GPU and audio resources, keeping its data; `play()` or `pause()` restores it. */
  suspend(): void;
  /** Tear down: unloading, then destroyed. Resolves once its GPU and audio resources are released. */
  unload(): Promise<void>;
  /** Called after each state change (the editor's Worlds list, a lobby's loading screen). */
  onStateChange(listener: (state: WorldState, previous: WorldState) => void): () => void;
}
```

- **Inside a World,** scripts read their own World's state through the World handle behaviors already reach (ADR 0132):
  `this.world.state`.
- **Behaviors learn of pauses** through two new optional callbacks, `onWorldPause()` and `onWorldPlay()`. They're called
  at the transition, the only time a paused World's scripts run. A held World's behaviors get only `onStart` at
  `play()`.
- **`WorldConfig.start`:** `"playing"` (the default) or `"held"`. A World created held holds through its first load
  until `play()`. This is how ADR 0547's lobby client creates the match World.
- **Kept for compatibility:**
  - `loadScene(path, opts)`: `load` without `hold`.
  - `resume()`: `play()`.
  - `paused`: `state === "paused"`.
  - `destroy()`: `unload()` without waiting.
  - `alive`: `state !== "destroyed"`.
- **Transitions:**
  - `pause()` and `play()` are allowed from playing, held, paused and suspended (from suspended, through `loading`).
  - `suspend()` is allowed from playing, held and paused.
  - `pause()` on a held World makes it paused. Its deferred content still waits for `play()`.
  - Calls on an unloading or destroyed World throw, as calls on a destroyed handle do now.
  - `load()` while `loading` queues behind the current load, as loads do now.

### Audio follows the lifecycle

- **Paused and held Worlds pause their voices** through the backend's existing per-voice pause (`backendSeam.ts`'s
  playback `pause()` / `resume()`, `babylonVoice.ts`). They're paused, not virtual, so:
  - their playheads and playlists stop;
  - the profiler shows them as paused, not playing;
  - the core's selection already treats a paused voice as forced virtual for its slot budget (`core/selection.ts`).
- **On `play()`** they resume where they were. Being heard still follows presentation: a playing World without the
  view stays virtual, as today.
- **This fixes the menu ocean:** the lobby pauses the menu World when the match takes the screen (ADR 0068), so its
  ocean pauses and comes back with the menu.

### Pausing a game is not pausing its World

An in-game pause menu should go on stepping (its UI animates, input reaches it). Games keep using `Time.timeScale = 0`
for that. `pause()` is for a World nobody is looking at: the menu behind a match, a level kept loaded behind another,
a server World suspended by its host. The docs say so where both are described.

## Alternatives considered

- **Fix only the ocean: make inaudible Worlds' voices pause instead of going virtual.** That would break the editor
  World beside play mode and any World that keeps running unseen, whose sounds should keep time. Paused and unseen are
  different things, which is why lifecycle and presentation are kept apart.
- **One combined enum including shown and hidden** (`visible`, `background`, …). The combinations multiply (held and
  hidden, playing and hidden, paused and shown in the editor), and presentation is already the view allocator's.
- **Hold through `timeScale = 0`.** Scripts' `onStart`, physics' first step, `Update` with a zero delta and
  play-on-awake sounds would all still run.
- **Per-node process modes (Godot).** Finer-grained, but it's a different feature (which parts of a World pause). A
  World-level lifecycle is needed either way, and process modes can come later on top.
- **Keep the hold private to the lobby client.** A single-World game streaming its next level, and the editor, want the
  same thing. A public state is no more code than a private one.

## Consequences

**Positive**
- One answer to "what is this World doing", for scripts, the editor and lobbies.
- Paused Worlds really stop, sound included. The duplicate ocean voice goes, as do wasted voice slots and playlist
  steps behind every match.
- ADR 0547's loading behind the screen uses a public, tested state instead of a special case.
- Suspended Worlds give memory back without losing their state, for menus behind matches and streamed levels.

**Negative / costs**
- `play()` from held runs every deferred `onStart` and play-on-awake in one frame: a spike at the hand-over. Content
  start-up was already one frame's work at the swap; it moves, it doesn't grow.
- Network messages queued during a long hold or pause can pile up. The transport's existing limits apply; a client
  paused past the server's timeout is dropped as now.
- Two new behavior callbacks and a state enum in the public API to keep stable.
- Suspend needs every renderer resource to be rebuildable from World data. Anything created only from a script at run
  time (a generated mesh) needs a way to be rebuilt, or suspend must refuse a World holding one.

## Deprecates

- `WorldHandle.loadScene`, `resume`, `paused`, `destroy` are kept as aliases, marked deprecated in their doc comments, and
  removed in a later breaking release.
- The audio rule "a World without the view goes virtual" stays for playing Worlds only; paused and held Worlds pause.
  Architecture §3.9's text is updated to say so.

## Open questions

- **Systems that run while held:** a `defineSystem` option to opt in (a loading spinner inside the held World itself)?
  Nothing needs it yet.
- **Who suspends the lobby's menu World:** always when a match starts, or only under a memory budget? Restoring it costs a
  load when the match ends.
- **The editor's Worlds list** (ADR 0232) should show the state. That's part of building this.

## References

- `src/engine/core/worlds.ts` (`WorldHandle`), `src/engine/boot/WorldHandle.ts`, `src/engine/core/World.ts` (`_paused`,
  `redraw`, `step`), `src/engine/boot/Engine.ts`, `src/engine/boot/viewAllocator.ts`
- `src/plugins/audio/runtime/audioSystem.ts` (`reportView`), `core/selection.ts` (`setWorldAudible`, paused voices),
  `backendSeam.ts`, `babylonVoice.ts`
- `src/engine/net/lobby/client.ts` (`takeScreen`); `samples/pirates/scenes/menu.scene.json`
- Unity `AsyncOperation.allowSceneActivation`, `OnApplicationPause`; Unreal level streaming states, `SetGamePaused`;
  Godot `SceneTree.paused`, `Node.process_mode`
