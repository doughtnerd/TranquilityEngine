# 0615. Worlds have one lifecycle (held, activating, playing, paused, unloading, destroyed), separate from loading and from whether they're shown or heard

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0032 (amended: see "Pausing a game is not pausing its World"), 0034, 0068, 0132, 0135, 0157, 0239, 0616

## Context

A World's lifetime is a few unrelated switches today:
- `WorldHandle.pause()` / `resume()` set `World._paused`, and `Engine.step` skips such a World (`boot/Engine.ts:451`).
  Nothing else changes: its network goes silent and its sounds keep playing.
- `loadScene` / `SceneManager.load` resolve at the swap. Concurrent loads aren't queued: each swaps when its own
  preparation finishes. A load still in flight when its World is destroyed runs its swap against the dead World.
- At the swap, behaviours' `awake` and `onEnable` run, and `AudioSource` starts play-on-awake voices
  (`AudioSource.ts:352`). Only `start` waits for the World's next step.
- `destroy()` tears down at once.
- Whether a World is shown is decided by the view allocator (`boot/viewAllocator.ts`, ADR 0034 and 0068). Whether it is
  heard is decided by `worldPlays` (`plugins/audio/runtime/AudioSource.ts:43`): any World with a surface (the main
  view, an editor tile) or an audio-only World. Other Worlds' voices go *virtual*: they keep time in silence and stay
  in the core's selection table (`core/selection.ts`).
- Networking runs as World systems (`engine.NetReceiveTick`, `engine.NetReceive`, `engine.NetSend`,
  `net/session.ts:833-848`). A World that doesn't step sends no pings, and its peers drop it after
  `DEFAULT_IDLE_TIMEOUT_MS` (15 s, `session.ts:157`).

**Problems:**
- **A paused World keeps sounding.** In the pirates sample, the lobby pauses the menu World when a match takes the
  screen (ADR 0068). The menu's looping ocean (`menu.scene.json`, `Ocean Sound`) stays a live voice for the whole
  match: a second ocean in the audio profiler, a held voice slot, and a playlist that keeps advancing.
- **ADR 0616 needs a World that has loaded but mustn't start.** A match World loaded behind the menu would otherwise
  run the arena's scripts, physics and sounds while hidden, and be dropped by its server if it simply stopped stepping.
- **Games can't ask a World what it's doing.** Scripts and the editor read `paused` and `alive` and guess the rest.

Reviewed before this version by an architect, an engine engineer and an API designer. Their findings changed the
network rules, made loading a flag instead of a state, added activation, kept `resume()`, and moved suspending a World
to a later record.

## Decision

### Three separate things

- **Lifecycle (`state`):** whether the World steps, starts content and plays sound. This record.
- **Loading (`loading`, `ready`, `loadProgress`):** whether a load is in flight and whether the last one reached
  readiness (ADR 0616). A load never changes whether the World steps.
- **Presentation:** whether it's shown (the view allocator) and heard (below).

### The states

```ts
export const WORLD_STATES = ["held", "activating", "playing", "paused", "unloading", "destroyed"] as const;
export type WorldState = (typeof WORLD_STATES)[number];
```

| State | Systems, scripts, physics | New content's `start` and play-on-awake | Time | Audio |
|---|---|---|---|---|
| **held**: a load swapped in; waiting for `activate()` | no (engine readiness work only, below) | deferred | frozen | gated: nothing sounds |
| **activating**: running deferred `start`s, hidden, in budgeted slices | no (readiness work and deferred `start`s) | `start` runs; play-on-awake still deferred | frozen | gated |
| **playing** | yes | yes | runs | as presented |
| **paused** | no (readiness work only) | deferred | frozen | gated, voices paused in place |
| **unloading**: `unload()` called | no | no | frozen | 50 ms fade on the audio thread, then stop |
| **destroyed** | — | — | — | — |

- **A new World is `playing`** whether or not it has a scene. `WorldConfig.start: "held"` sets `holdPending`, so the
  World's first replacing load enters `held` at its swap. The World plays until then, so it can receive the message
  that says what to load.
- **Engine readiness work** runs for every World that doesn't step (held, activating, paused). The Engine runs it from
  a frame hook (`Engine._addFrameHook`), never through the World's systems:
  - the network pump (below);
  - replication applying the newest state (spawns and despawns, no interpolation);
  - asset loads and pipeline compiles (promises and GPU work);
  - transform propagation;
  - drawing through `World.redraw` when the World has a surface (ADR 0616's readiness frames).

  Behaviours of content spawned meanwhile get `awake` and `onEnable` at once (as at a swap today), and `start` at
  activation.
- **Activation** (`activate()`) is a separate step, so that releasing a hold isn't a spike on the first visible frame:
  1. The World enters `activating`. Deferred `start`s run in creation order, in slices of at most
     `activationBudgetMs` per frame (default 4 ms, a `WorldConfig` field). Time stays frozen (`deltaTime` 0), and
     nothing steps.
  2. Content those `start`s create, such as the buoys the pirates scripts build, is warmed and drawn hidden. ADR 0616's
     frame phase runs again.
  3. Then the World enters `playing`: the fixed-step accumulator is zeroed, the network clock resynced, play-on-awake
     voices start, and the first step runs next frame with `deltaTime` clamped by `maxFrameTime`.

  This is the activation step of Unity's `allowSceneActivation` and Unreal's time-limited actor streaming.

### Transitions

Every call takes effect at the end of the World's current frame (now, between frames), as `destroy` does. A call that
names the state the World is already in does nothing.

| From \ call | `load` | `activate()` | `pause()` | `resume()` | `unload()` |
|---|---|---|---|---|---|
| **held** | ok; a replacing load with `hold` stays held | → activating | → paused (remembers held) | no-op | → unloading |
| **activating** | throws | no-op (same promise) | throws | no-op | → unloading (`activate` rejects) |
| **playing** | ok; `hold` → held at the swap | no-op | → paused | no-op | → unloading |
| **paused** | ok (swaps; content deferred) | throws: resume first | no-op | → held or playing, as before the pause | → unloading |
| **unloading** | throws | throws | throws | throws | same promise |
| **destroyed** | throws | throws | throws | throws | resolved |

- **Error messages** name the World, its state and what to do. For example: `World "Match 3 Client" is activating;
  pause() needs held, playing or paused. Await activate() first.`
- **Server Worlds** (tag `server`) can't be paused or held: that would drop every client. `pause()` and `hold` throw.
- **Loads:**
  - A replacing load started while another replacing load is in flight cancels the earlier one ("last wins"): its
    promise rejects with an `AbortError` and the earlier scene stays until the new swap.
  - Additive loads run independently. `hold` is accepted only on replacing loads (the options type forbids it with
    `additive`).
  - `unload()` rejects every pending load and `whenReady()` with a `WorldUnloadedError`, and no swap runs against an
    unloading World.
  - Loads are tracked in core (the lifecycle module and `SceneManager`), so a script's `SceneManager.load` counts like
    a handle's `load`.

### The API

```ts
interface WorldLoadOptions extends LoadSceneOptions {
  /** Enter `held` at the swap instead of going on playing (replacing loads only). */
  hold?: boolean;
  /** Cancel before the swap: rejects with an AbortError and leaves the old scene in place. */
  signal?: AbortSignal;
}
type LoadProgressCallback = (progress: number, detail: LoadProgress) => void; // exported with LoadProgress (ADR 0616)

interface WorldChange { state: WorldState; previous: WorldState; loading: boolean; ready: boolean; holdPending: boolean }

interface WorldHandle {
  readonly state: WorldState;
  readonly loading: boolean;
  readonly ready: boolean;
  /** The next replacing load will hold (`WorldConfig.start: "held"`, or a `hold` load still preparing). */
  readonly holdPending: boolean;
  readonly loadProgress: LoadProgress | null;
  /** Resolves at the swap. Rejects with AbortError (cancelled or replaced) or WorldUnloadedError. */
  load(path: string, options?: WorldLoadOptions): Promise<void>;
  /** Resolves when no load is pending and the latest is ready; at once if nothing was loaded; rejects if it failed. */
  whenReady(): Promise<void>;
  /** held → activating → playing. Resolves when the World is playing. */
  activate(): Promise<void>;
  /** Stop stepping and silence the World. For Worlds nobody is looking at; a pause menu uses Time.timeScale = 0. */
  pause(options?: { audioFadeMs?: number }): void;
  resume(): void;
  /** Tear down. `alive` is false from now on. Resolves once its audio has faded and its resources are released. */
  unload(): Promise<void>;
  /** After each change of state, loading, ready or holdPending. Returns the unsubscribe. */
  onChange(listener: (change: WorldChange) => void): () => void;
  readonly alive: boolean; // state is neither unloading nor destroyed
}
```

- **Events:**
  - `onChange` listeners run synchronously at the end of the frame, after behaviours' callbacks.
  - A transition requested inside a listener waits for the listeners to return.
  - Listeners are dropped at `destroyed`.
- **Inside a World,** scripts read `this.world.state` (ADR 0132). Behaviours get two optional callbacks:
  - `onWorldPause()` and `onWorldResume()`, at those transitions.
  - Held content never paused, so it gets only `start` (at activation), not `onWorldResume`.
- **`SceneManager.load` and `SceneManager.whenReady`** are the in-World forms. They return the scene node, which a
  handle never exposes (ADR 0032). The docs say: SceneManager when you need the scene node, the handle for the World's
  lifetime. Both go through the same core.
- **Kept, unchanged:** `resume()`, `loadScene()` (now a deprecated alias of `load` without options), `paused`
  (deprecated: `state === "paused"`), and `destroy()` (deprecated: `unload()` without awaiting; its teardown is now
  asynchronous, so it logs a one-time note). The old names get `@deprecated` JSDoc tags and are removed in the next
  breaking release, with an old → new table in the migration guide.
- **A one-time warning:** `pause()` called outside the editor on the World with the main view or input logs "pausing
  a World stops its input and UI; for a pause menu set Time.timeScale = 0".

### Ownership

- **`core/worldLifecycle.ts`** owns the state, `holdPending`, the load tracking and the transition rules. `World`
  holds an instance. `Engine.step` reads it to decide what steps (ADR 0239), and the handle only delegates.
- **Observers subscribe through a port:** world services (ADR 0135) gain an optional
  `onWorldState(world, change)` hook and an optional async `release()` for unloading.
  - The net session uses it for the pump and resync.
  - The audio plugin uses it for gating, deferral and the unload fade.
  - The view allocator listens from `boot/`.
- **Core imports none of them.** The domain guard tests check that.

### The network across held, activating and paused

- **The pump:** an Engine frame hook pumps the transport of every World that doesn't step. It sends and answers
  pings, keeps the connection alive and reads the clock, so a held or paused client isn't dropped.
- **What's kept while not stepping:**
  - Reliable messages (RPCs, spawns, despawns) queue in order.
  - Unreliable snapshots keep only the newest per entity. Held and activating Worlds apply it at once (no
    interpolation); paused Worlds keep it.
- **On entering playing:**
  1. The clock resyncs.
  2. The interpolation tick is rebased.
  3. Queued reliable messages are delivered.
  4. A full baseline is requested before the first fixed step.

  Unreal's seamless travel keeps replication running through a transition in the same way.

### Time

- **Game time and fixed time** freeze in every state but playing.
- **`Time.realtimeSinceStartup` becomes Engine-wide**: real time, the same in every World, paused or not. Today each
  World's copy freezes with it.
- **Known limit:** `await`, `setTimeout` and `fetch` continuations started by a World's scripts still run while it
  is held or paused. The docs say so: check `this.world.state`, or use the engine's timers, which follow game time.

### Audio follows the lifecycle

- **Gating is per World, in the core:** one message gates a World's voices (held, activating, paused) with a 5–10 ms
  ramp, so nothing clicks.
  - Gated voices are paused in place: playheads and playlists stop.
  - The profiler shows them as paused.
  - They leave the per-frame selection work.
  - `pause({ audioFadeMs })` lengthens the ramp; the lobby uses 300 ms for the menu's music at the hand-over.
  - `resume()` and activation ramp them back.
- **Play-on-awake** is deferred while held or activating. `AudioSource` asks the World's lifecycle state through the
  port before starting its voice.
- **Unloading** fades over 50 ms on the audio thread. The World's resources aren't released before the fade ends,
  and the services' async `release()` is what `unload()` awaits.
- **Heard** is redefined in presentation terms: a World is heard when it has a *visible* surface (the main view or an
  editor tile) or is audio-only, and it's playing. Hidden surfaces (ADR 0616's surface for a World that loads behind
  the menu) don't count.
- **This fixes the menu's ocean:** the paused menu World's voices are paused, not virtual, and come back when the menu
  does.

### Pausing a game is not pausing its World

- **A pause menu should keep stepping:** its UI animates and input reaches it. Games use `Time.timeScale = 0`.
- **`pause()` is for a World nobody is looking at:** the menu behind a match, or a level kept loaded behind another.
- **This amends ADR 0032**, which says "a pause menu can stop a match World" through its handle. It is marked amended
  when this record is accepted, and the guide is updated.

### The editor's own pause

The game view's Pause and Step (`src/editor/gameView.ts`, `Engine._stepWorld`) are a debugger. They freeze a World's
scheduling without changing its state and fire no callbacks: an internal Engine freeze, separate from `pause()`. A
debugger must not change what it observes.

### Engines stopping and disposing

- **`Engine.dispose`** takes every World through `unloading` without the fade, and fires `onChange` with `destroyed`.
- **`Engine.stop`** leaves states as they were: `state` is the World's intent, not whether its Engine is running.

### As built

- **A World created later starts at the Engine's real time.** It's set when the World is made, not at its first
  frame. Otherwise a match World made a minute into play would see real time jump a minute on its first frame, and its
  network session, which times handshakes by it, would drop its connection as timed out.
- **`destroy()` keeps its synchronous teardown.** It is deprecated, but it still removes the World at once, without
  the audio fade, as `Engine.dispose` does. Making it asynchronous would have broken every caller that checks
  `findWorld` right after it. `unload()` is the asynchronous path, with the fade.
- **Two ways to follow a lifecycle.**
  - Modules that aren't World services (the network session, the view allocator) register an observer with
    `_observeWorldLifecycle` (`core/worldLifecycle.ts`). It has `onChange` and `idleFrame`, the per-frame hook for
    Worlds that don't step.
  - World services (the audio plugin) implement `onWorldState` and `release`.
  - Core imports neither.
- **`load()` never throws.** It rejects instead, including for illegal calls (loading while activating, `hold` with
  `additive`, `hold` on a server World), so callers handle one failure path.
- **The audio gate needs no new core command.** Gating a World writes one SET_PAUSED per live voice of the World,
  all in that frame's one batch (the per-voice pause the core already has, with its 5 ms fade; a rebuild's replay
  re-sends them). Selection skips a gated World's paused virtual voices, which is the record's point. A longer
  `audioFadeMs` is a gain ramp to silence with the pause stamped where it ends. Playlist instances of a gated World
  pause (their timers wait), so playlists don't advance. On the Babylon fallback, Worlds without a host share take a
  World key of their own (counted down from 255) so their voices can be gated.
- **Play-on-awake also waits while a World is paused, or while a holding load instantiates** (`holdingLoad`: a holding
  load in flight that hasn't swapped yet; the scene is instantiated before the swap enters `held`), and starts when the
  World plays. `start: "held"` alone doesn't make it wait, so sources enabled before the first load play.
- **A World paused with `audioFadeMs` stays audible for its fade,** even once its view has gone (the lobby hands the view
  over before pausing the menu), so the fade is heard; its voices then pause.
- **`unload()` counts only alive Worlds** for the last-World rule, so two unloads at once can't strand one.
- **The network pump is a lifecycle observer, not a frame hook.** `net/session.ts` registers one: its `idleFrame`
  sends, polls, answers and sends pings, times out and updates `time.network` without advancing the tick.
  `net/replication/systems.ts` registers a second, run after it, that has held and activating client Worlds read
  what arrived, apply ghosts' newest state and ack. RPC rows received while idle are delivered by the first receive
  pass once the World plays, which comes before the first fixed step's systems.
  - "Newest per entity" is kept as the newest tick's unreliable messages per kind (`MessageInbox.pushIdle`).
    Reliable ones queue uncapped while idle.
  - **No baseline request.** The protocol has none, and it isn't needed. A paused client prunes no states, so the
    newest kept snapshot still decodes against the baseline it last acked. After `BASELINE_WINDOW` ticks without an
    ack, the server sends full states anyway.
  - **Resync:** entering playing pings at once and takes that sample's clock offset whole. `time.network` is rebased
    at that moment. Its interpolation tick never went stale, because idle frames kept updating it from pongs.
- **Cancellation is noticed at the load's next step.** A cancelled load stops after its current wait (the scene
  file's services, its assets) and never swaps. Its promise rejects then, not at the moment of cancelling.
- **Fixes after review (2026-12-01):**
  - Unloading keeps a gated World's audio gate on: the audio service no longer lifts it on `unloading`, which resumed a
    paused World's voices for the length of the 50 ms fade. The gate is lifted at the service's dispose, after the voices
    stopped, so the key's next World isn't gated.
  - `destroy()` counts only live Worlds for the last-World rule (as `unload()` does): destroying the only other World
    while one unloads is refused instead of leaving the Engine with none and the unload rejecting.
  - A transition asked for inside a listener waits for every listener even when an earlier listener changed a loading
    flag (a nested change): the emit depth is counted, not a flag the nested change cleared.

## Alternatives considered

- **Fix only the ocean: make inaudible Worlds' voices pause instead of going virtual.** That would break the editor
  World beside play mode, whose sounds should keep time. Paused and unseen are different, which is why lifecycle and
  presentation are separate.
- **`loading` (and `idle`) as states.** `load()` on a paused World would make it step, and replacing and additive
  loads would disagree about it. A flag says what's true.
- **Release a hold in one frame (`play()`).** Every deferred `start`, the first physics step and the first spawns
  would land on the first frame the player sees, along with the pipelines for content `start` creates.
- **Rename `resume()` to `play()`.** It would collide with editor Play mode and `AudioSource.play()`, and force a
  deprecation for no gain.
- **Hold through `timeScale = 0`.** `start`, physics' first step, `Update` with a zero delta and play-on-awake would
  all still run.
- **Pause voices one by one through the backend.** That's N messages per transition, and paused voices would stay in
  selection for the whole match. A World gate is one message.
- **Queue script continuations through the World until it plays.** It would mean wrapping every promise and timer;
  documenting the limit is enough for now.
- **Per-node process modes (Godot).** A different feature (which parts of a World pause); it can come later on top.
- **Suspending a World (keeping its data, releasing its GPU and audio resources).** Moved to a later record. Restore
  is a full reload. Script-made resources can't be rebuilt from World data. Each World has its own Babylon engine, so
  assets can't be shared. Below.

## Consequences

**Positive**
- One answer to "what is this World doing", for scripts, the editor and lobbies, with every transition defined.
- Paused Worlds really stop, sound included: no duplicate ocean, no wasted voices or playlist steps behind a match.
- Held and paused clients stay connected and come back with a resynced clock instead of stale snapshots.
- Releasing a hold costs its `start`s spread over hidden frames, not one visible spike.
- ADR 0616's loading behind the screen uses a public, tested state.

**Negative / costs**
- The network pump outside the World's systems, the activation step and the audio gate are new machinery in three
  domains.
- Activation adds frames between readiness and the hand-over: about `start` time ÷ 4 ms, plus one readiness frame.
- A new public enum, two behaviour callbacks and new handle members to keep stable, and four deprecated names to retire.
- Script continuations running in a paused World stay a documented trap.

## Deprecates

- `WorldHandle.loadScene`, `paused` and `destroy` are deprecated (JSDoc `@deprecated`) and removed in the next breaking
  release. `resume()` stays.
- The audio rule "a World without the view goes virtual" becomes "a playing World without a visible surface goes
  virtual; held, activating and paused Worlds are gated". Architecture §3.9's text is updated.
- ADR 0032's "a pause menu can stop a match World" is amended as above.

## Open questions

- **Later records:**
  - Asset residency under a memory budget: shared, refcounted caches with byte accounting, and eviction (texture mip
    tails first). This is what suspending a World would need, and what a console player needs anyway (one GPU
    device, not one per World).
  - An Engine-level application suspend and resume (the equivalent of Unity's `OnApplicationPause`): device loss,
    releasing the audio device, Xbox and Switch lifecycle events. The word "suspend" is kept for this, its meaning on
    consoles and mobile.
- **`activationBudgetMs`:** is 4 ms right? Measure on the pirates match.
- **The editor's Worlds list** (ADR 0232) shows the state; part of building this.

## References

- `src/engine/core/worlds.ts` (`WorldHandle`, `WorldConfig`), `src/engine/boot/WorldHandle.ts`, `src/engine/core/World.ts` (`_paused`, `step`, `redraw`), `src/engine/boot/Engine.ts` (`step`, `_stepWorld`, `_addFrameHook`), `src/engine/boot/viewAllocator.ts`
- `src/engine/scene/SceneManager.ts`, `src/engine/core/behaviourLifecycle.ts`, `src/engine/net/session.ts`
- `src/plugins/audio/runtime/audioSystem.ts` (`reportView`), `AudioSource.ts` (`worldPlays`, play-on-awake), `core/selection.ts`
- `src/editor/gameView.ts`; `src/engine/net/lobby/client.ts`; `samples/pirates/scenes/menu.scene.json`
- Unity `AsyncOperation.allowSceneActivation`, `OnApplicationPause`; Unreal level streaming, seamless travel, `SetGamePaused`; Godot `SceneTree.paused`, `Node.process_mode`
