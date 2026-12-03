# 0668. Game UI is layered: services feed views, commands are input actions, and screens are a stack of named routes

- **Status:** Accepted; partly superseded by [0681](0681-ui-views-show-data-components-and-ui-services-are-removed.md) (UI services removed; views show data components)
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0337, 0340, 0423, 0425, 0431, 0519, 0667

## Context

Game UI is Svelte (0423) mounted by a `UIView` node in a scene. Between the game and a view there's no structure: a
script pushes `view.props` whenever it runs, the component calls back through function props, and screens are shown by
toggling nodes or `display: none`. The Pirates HUD shows what that costs (ADR 0667 as built):

- **Order.** `UIView` mounts when it activates, which can be before the script that owns its data starts, so the
  component mounts without its props. The HUD needed a wrapper component (`ui/Hud.svelte`) that waits for them.
- **No service layer.** The HUD script both reads the World and decides what the UI gets, and the dialog's buttons call
  script callbacks that set behaviour flags. Nothing says where game-to-UI translation lives, or how a UI action reaches
  the simulation in a networked game.
- **No navigation.** The leave dialog is a `class:hidden` block inside the HUD; there's no way to push a screen, go back,
  or name where the player is.

The layered model of desktop and server-rendered apps (data → service → view state → view, composed by the
application) maps onto the engine: the World is the data layer (components, data components, replicated state, the
queries games write), Svelte stores are view state (0667's pattern), Svelte components are views. Missing: a service
layer, a composition step that hands a view its model, a defined way for the UI to act on the game, and navigation.

**Review of the design before building** (2026-12-02):

- **Commands as input actions.** Actions are rebindable, recorded, networked as input streams (0337) and read by game code
  the same way from any device. But nothing can perform an action from code: the evaluator reads only device controls
  (virtual devices go through `Input.inject` device events, ADR 0337). A UI source has to be added to the evaluator.
- **Who gets the press.** A view belongs to a player (`UIView.player`, -1: any); a command presses the action for that
  player (player 0 for -1), so local co-op works.
- **Prompts.** A UI press must not change the player's last-used device family (prompts would flip to a "UI" family).
- **Services per World.** One process runs several Worlds (Pirates' server and client match Worlds; the editor's edit
  and play Worlds); a service is per World, never a module singleton, and only in the Worlds it names (no UI on a server).
  Edit mode runs no scripts, so no services there: a view gets its authored props.
- **Resolution by file.** Services are found by the component file the `UIView` lists. A renamed file loses its service
  silently unless something reports it: a service registered for a file no view in the World lists is warned once.
- **Split screen.** Two views of one component for two players need two models: a service may be per player.
- **Hot reload.** Reloading scripts re-registers services; a World's instances are disposed and made again, and views
  mount again with the new model.
- **Routers.** `history`'s memory history (the usual stack under web routers) was last published in 2022 and pulls in
  `@babel/runtime`. `universal-router` 10.0.3 (January 2026, no dependencies) matches paths and names routes
  (`generateUrls`), framework-agnostic, and could serve a Svelte editor later. A stack needs no library.
- **Focus and back.** Pushing a screen over another must move focus to it and keep it there (0340's modal canvas and
  `autoFocus`); the UI `cancel` action (0340) is back.
- **State of popped screens.** A screen unmounted by `pop` or `replace` loses its component state; SvelteKit's
  `export const snapshot = { capture, restore }` is the familiar way to keep it, and `UIView.exports` already exposes a
  component's exports.

## Decision

**1. UI services: the service layer.** A game declares a service for a component file:

```ts
export const hud = defineUIService("ui/Hud.svelte", {
  worlds: ["client"],           // optional: the Worlds it runs in (as systems); edit mode never
  perPlayer: false,             // optional: one instance per view player (split screen)
  create({ world, player }) {
    const model = makeHudModel(world);           // stores (0667)
    return { model, update() { /* once a frame */ }, dispose() {} };
  },
});
```

- **Instances** are made per World (per World and player with `perPlayer`) the first time a view of that file mounts,
  `update`d once a frame in `lateUpdate` before the UI host flushes (`engine.UIServices`), and disposed with the World
  or when scripts reload (then views remount with the new instance).
- **The service reads the World and owns the view's model;** game systems never know services exist; services never
  import components.

**2. Composition: `UIView` resolves its props.** When a `UIView` mounts, it asks for its file's service and mounts the
component with `{ ...props, model, commands, route }`: the authored or script-set props (`view.props` still works, and
is all a view without a service gets), the service's `model`, the view's `commands`, and its route (below). A view
mounts once its service exists, so mount order no longer matters, and the HUD's wrapper goes.

**3. Commands are input actions.** `commands.perform(action)` presses `action` (a name, or `set.action`, resolved as
`input.performed` resolves it) for the view's player in the next input evaluation, as if a bound control was pressed for
one frame: game code reads it with `input.performed("leave")` like any press, rebinding and recording see it, and a
networked action set carries it as input (0337). The press doesn't change the player's last-used device family.
`commands.performed(action)` reads the action back for the view.

**4. Screens are a stack of named routes.** A `UIView` with a `route` (a name, e.g. `results`) and an optional `path`
(a `universal-router` pattern, default `/` + the name, e.g. `/results/:matchId`) is a screen. `UIScreens` navigates a
World's stack:

- `UIScreens.push(name, params?)` shows the screen on top: its node becomes active, its canvas draws above the screen
  below (`sortOrder` raised past it) and takes focus (it's modal while on top); screens below stay shown and mounted but
  lose focus.
- `pop()`, `replace(name, params?)`, `clear(name?, params?)` (back to one screen, or none), `back()` (pop, unless only
  the root is left), `go(path)` (resolve a path, push its screen), `pathOf(name, params?)`, `current`, `stack`.
- Routed views start inactive (the stack activates them); views without a route are untouched (a HUD stays on).
- **Back:** the UI `cancel` action on the top screen's canvas pops it (`UIView.cancelPops`, default true; see As built).
- **Route prop:** `{ name, path, params }`, updated when the same screen is pushed with new params.
- **Snapshots:** a screen whose component exports `snapshot = { capture, restore }` has `capture()` called when it's
  unmounted by navigation, and `restore(value)` when the same path mounts again in that World.
- `universal-router` resolves paths and names (a new dependency, internal: no router type is public API, ADR 0010).

## As built (2026-12-02)

- **Input:** `engine/input/uiPresses.ts` (`pressFromUI`, `takeUIPresses`); `engine.InputEvaluate` counts an action a view
  pressed as pressed this frame, at its level, as a bound button would, leaving `lastFamily`.
- **Services:** `plugins/ui/runtime/uiServices.ts` (`defineUIService`, keyed by `assetPathKey`, so case doesn't matter;
  a second declaration for a file throws except while scripts reload). Instances per World (and player with
  `perPlayer`), made at the first mount, updated by `engine.UIServices` (lateUpdate, after the late-update scripts and
  before `engine.UIHostFlush`), disposed when a reload replaces the declaration (views mount again: `UIView`'s source check
  asks `uiServiceCurrent`) or when their World unloads (`_observeWorldLifecycle`).
  - **Added:** a view whose file has a service that doesn't run in its World doesn't mount there (the Pirates HUD prefab
    also loads into the match's server World).
  - **Not built:** the warning for a service whose file no view lists.
- **Composition:** `UIView` mounts with `{ ...props, commands, model?, route? }`; its own props go back to `view.props`
  when it unmounts, the composed ones don't. `commands.perform(action)` presses for the view's player (player 0 for -1).
  - **Simpler than decided:** no `commands.performed` (a view reads game state through its model).
- **Screens:** `plugins/ui/runtime/uiScreens.ts`. `UIScreens` statics act on the current World;
  `UIScreens.of(world)` (a `UIScreenStack`) on any, so game code outside a World's frame, and scripts holding
  `this.world`, navigate the right World. `universal-router/sync` matches paths, `universal-router/generate-urls` names
  them. A routed view mounts only while in its World's stack; on top its canvas is modal and auto-focused, drawn above the
  screen below (`sortOrder` raised past it), and its `firstSelected` element takes focus when it comes to the top.
  Snapshots go through the component's `export const snapshot` (`UIView.exports`). Views destroyed leave the stack.
  - **Changed:** the UI `cancel` action takes the top screen off whenever its view's `cancelPops` is on, even the only
    screen (a dialog over a HUD that isn't a screen); `back()` keeps the root. A root menu that must stay sets
    `cancelPops` off.
- **Pirates:** `scripts/hudService.ts` holds the HUD's and the leave dialog's services (the facts code moved there from
  `behaviors/Hud.ts`); `behaviors/Hud.ts` keeps the game's side: `leaving` (a getter and setter over the screen stack),
  the `leave` action pushing and popping the `leave` screen, `confirmLeave` (a new `pirates.Dialog` action set the dialog's
  Leave button performs) leaving the match, rumble, the mix. `ui/Hud.svelte` is the HUD again (no wrapper); the dialog is
  `ui/LeaveDialog.svelte`, a `Leave` node under the HUD in `prefabs/hud.prefab.json` (route `leave`, `firstSelected`
  `leave-stay`).
- **Dependency:** `universal-router` 10.0.3 (exact).
- **Tests:** `plugins/ui/runtime/uiServicesScreens.test.ts` (services: model per World, updates, no service, a second
  declaration; commands pressing an action without changing the device family; screens: mounting only in the stack, top
  above with focus, pop, back keeping the root, paths and names, replace and clear, snapshots, cancel); the Pirates
  sample's leave tests now drive the `Leave` screen (keyboard, mouse and gamepad).

## Alternatives considered

- **A screen table in code instead of `UIView` nodes.** Clean composition, but screens leave the scene: not placed,
  inspected or previewed in the editor. Rejected; the scene stays the place views live.
- **A separate command channel instead of input actions.** No evaluator change, but commands would need their own
  rebinding, recording and networking. Rejected for game commands; navigation itself (`UIScreens`) is local and isn't an
  action.
- **Path-based routing only (a web router).** Powerful, but more concepts than game menus need. The stack is the API;
  paths are names with parameters on top.
- **Stack only.** No addresses (deep links, a debug console's "go to", tests); paths cost little on top.
- **`history` + `universal-router`.** `history` is unmaintained since 2022; a stack is a few lines.
- **Svelte's SSR `render` / `hydrate`** (as integration points). `render` gives a static string; `hydrate` is disabled
  for custom renderers (Svelte's `custom-renderer/state.js`). Not used.

## Consequences

**Positive**
- Each layer has one job: the World holds data, services translate, stores hold view state, components draw, and the
  engine composes. A UI button and a key press reach game code the same way, networked and rebindable.
- Mount order stops mattering; screens have names, a back stack and parameters.

**Negative / costs**
- A new dependency (`universal-router`) and a change in the input evaluator (a UI source).
- More structure for tiny UIs; `view.props` stays the direct path for them.
- Services are found by file path: a rename needs the service updated (warned).

## Deprecates

Nothing removed. `view.props` and function props keep working; the Pirates HUD moves to a service, commands and a routed
leave dialog as the worked example.

## Open questions

- Several stacks per World (game screens and popups over them) if one stack proves too few.
- Persisting the stack (where the player was) across sessions, with player settings (0431).
- Transitions between screens (Svelte transitions run on mount and unmount already).

## References

- Svelte custom renderer: `node_modules/svelte/src/internal/client/custom-renderer/state.js` ("Custom renderers never
  hydrate").
- `universal-router` (npm, 10.0.3), `history` (npm, 5.3.0, 2022).
- `src/plugins/ui/runtime/UIView.ts`, `src/engine/input/evaluate.ts`, ADR 0337 (virtual devices, networked actions),
  ADR 0340 (`cancel`, modal canvases).
