# 0681. UI views show data components: a view's props are the components it lists on its node and the rows it binds; UI services are removed

- **Status:** Accepted
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** 0668 in part (UI services, its part 1, and the service half of part 2)
- **Related:** 0017, 0336, 0337, 0338, 0667, 0668, 0678, 0679, 0680

## Context

0668 put a service layer between a World and its views: `defineUIService("ui/Hud.svelte", { create })` makes one
instance per World (or per player), keyed by component file, holding Svelte stores as the view's `model`, updated once
a frame by `engine.UIServices`. It works, but it isn't ECS:

- **State lives in closures** inside service instances, not in components. Queries, replication, the editor's data
  view and snapshots can't see it.
- **Lifetime is its own**, keyed by file path and World, alongside entity lifetime; a renamed file silently loses its
  service (0668's warning for that was never built).
- **Split screen** needs a `perPlayer` option and a player passed around, while the input system (0337) already says
  which player a node belongs to with `ControlledBy { player }`.

The Pirates HUD (`samples/pirates/scripts/hudService.ts`) already groups its facts by how often they change (player,
match, timers, scores, chart, markers, screen, controls; `hudModel.ts`), each in one store. Those groups are data
components in all but name. Its lists (leaderboard, chart marks, off-screen markers) are derived from ships, filtered by
what this captain can see (`awareness.ts`).

## Decision

**1. A view's model is data on its node, listed by the view.** A `UIView` names the data components it shows, under
the prop names its component uses (`props`: prop name → component id). Only listed components are bound; engine
components on the same node (`ControlledBy`, input components) never leak into props, two components with the same
short name can't collide, and a renamed component shows up in the data:

```jsonc
// prefabs/Hud.prefab.json
{ "name": "Hud", "components": [
  { "type": "ui.UIView", "component": "ui/Hud.svelte",
    "props": { "hudPlayer": "pirates.HudPlayer", "hudTimers": "pirates.HudTimers" } },
  { "type": "pirates.HudPlayer", "hp": 100, "reload": 0, "powerUp": 0 },
  { "type": "pirates.HudTimers", "clock": 300, "results": 0 }
]}
```

```svelte
<script lang="ts">
  let { hudPlayer, hudTimers } = $props();   // stores, as 0667's pattern: $hudPlayer.hp
</script>
```

- Components are authored on the prefab (data the view always has); a system may add one at runtime only for facts a
  prefab can't express.
- **Game systems write the data**; they never know views exist. A stateless system queries the view entities and the
  game state:

```ts
defineSystem({
  name: "pirates.HudFacts",
  group: PresentationSystemGroup,
  before: [UISystemGroup],
  query: [HudPlayer, ControlledBy],
  onUpdate(rows, state) {
    for (const r of rows) {
      const ship = shipOf(r.controlledBy.player);
      r.hudPlayer.hp = ship?.hp ?? SHIP_HP;
    }
  },
});
```

**2. The engine binds data to views.** A built-in in `UISystemGroup` (`engine.UIViewBind`, before `engine.UIHostFlush`):

- for each mounted `UIView`, compares each bound row's **change version** (0680, kept by core's data stores) with the
  version it last gave the view: one number per bound component per view, no copies of field values, so an unchanged
  HUD costs a compare per bound component (0667);
- sets that component's store when its version moved. One store per component keeps 0667's "split by how often it
  changes": a component is the unit of change. Stores are the UI plugin's detail; game code never makes one.
- String fields (0680) arrive as strings, through 0680's decode cache.
- **No per-frame allocation.** The prop object for a component is made once per view and updated in place; Svelte's
  `writable` notifies on `set` even with the same object, so reuse is safe.

**3. Lists are entities, bound by query.** A `UIView` may bind queries, authored as data:

```jsonc
{ "type": "ui.UIView", "component": "ui/Hud.svelte",
  "bind": { "ships": ["pirates.ShipInfo", "pirates.Team", "pirates.Awareness"] } }
```

The view gets `ships`: a store of plain row objects (each with the node's id, for keyed `{#each}`), updated when a row
joins, leaves, or changes (by change version). One object per bound entity is made when it joins and updated in place
after; the array is reused, so a steady list allocates nothing. Per-viewer filtering is data too: a system writes what each team can see as bit masks
(`Awareness { seenBy: i32, chartedBy: i32 }`), and the view keeps the rows whose mask has its team's bit. Presentation
(texts, colours, layout from rows) stays in the component, as `hudFormat.ts` does today.

**4. A view's player is `ControlledBy`, and the view doesn't set it.** `UIView.player` is removed. A view's player is
the nearest `ControlledBy { player }` up its hierarchy (the rule behaviours' `this.input` uses, 0337); without one, any
local player drives it (today's `-1`). Commands (0668: input actions pressed from the UI) go to that player.

`UIView` reads `ControlledBy`; it never adds it. Whatever owns a node's player owns its `ControlledBy`:

- a view that always belongs to one player has it **authored on its prefab** (or on a parent);
- per-player UI (split screen) is spawned by the game's player-join handling, the same code or system that spawns that
  player's pawn and gives it `ControlledBy` (0337); putting the view under the player's rig gives it the player by the
  hierarchy rule, with nothing set at all.

**5. Edit mode** runs no game systems, but `engine.UIViewBind` is an engine system and runs in the editor World too
(its `worlds` filter is `["*"]`): a view shows its node's authored component values, so the HUD previews with the data
a designer typed into its prefab.

**6. What stays from 0668:** commands as input actions, the screen stack and routes (`UIScreens`), `UIView` composition
of props, and views that don't run in a World (a view bound to components no system in that World writes simply shows
their values; a HUD prefab that shouldn't exist on a server isn't spawned there).

**7. Dependencies.** The UI plugin reads core's data stores and `engine/input`'s `ControlledBy`; it already imports
`engine/input` (`UIView.ts`, `UIControlMapper.ts`), so no new edge. Game systems never import the UI plugin: they write
components, and order against `UISystemGroup` from core's group contract (0679).

**Pirates migration:** `hudService.ts` becomes data components (`HudPlayer`, `HudMatch`, `HudTimers`, `HudScores`,
`HudScreen`, `HudControls`) authored on `Hud.prefab.json`, listed in its `UIView`'s `props`, and systems that write them; the leaderboard and markers bind
ship rows with an `Awareness` component written by a system from `awareness.ts`'s rules; the leave dialog's
`canLeave` becomes a `u8` field on a component of the dialog's node.

## As built (2026-12-03)

Differences from the decision above, and what it left open:

- **The field is `dataProps`, not `props`.** `UIView.props` already is the mounted component's props (`view.props.coins =
  10`), which every sample's script uses (the navigation sample's is frozen). The type stays `engine.UIView`, as before.
- **Bound rows are `{ entity, id, <key>: {…} }`.** Nodes made at runtime have no node id (`id` is empty), so a keyed
  `{#each}` keys by `entity` (the node's index, unique among the rows); each component's values sit under its `key`
  (`scoreCard`), as in system rows. Rows keep join order. Only active nodes match; a view in a scene being edited binds
  that scene's nodes and a playing view the others.
- **Stores.** The UI plugin still imports no Svelte (0425): `BindStore` is the store contract (`subscribe`, `set`),
  notifying on every `set`. A listed component the node doesn't have gives `null`. In runes mode a keyed `{#each}`
  over a `$derived` array doesn't redraw rows whose objects stayed the same, so a component iterates `$rows` itself or
  derives new objects (Pirates sorts its score cards into a new array).
- **When it binds.** `dataProps` and `bind` are read when the view mounts; replacing either object mounts it again
  (mutating one in place isn't seen). The names `commands` and `route` stay the view's own (warned, not bound).
- **The player.** `UIView.player` is a getter now (the nearest `ControlledBy`), so scripts and the canvas read it as
  before. `UIControlMapper` owns its view's node, so it puts `ControlledBy { player }` there (none under a game canvas,
  whose hierarchy then decides).
- **`DataValues<S>`** (`myco`): a component's fields as plain values, the type of a prop's store value.
- **Writers just write.** A write that leaves the stored value as it was doesn't bump a row's version (0680's
  amendment, 2026-12-03), so Pirates' systems assign every field every frame; the `put` compare-first helper is gone.
- **Pirates.** Text fields are strings where the HUD showed words (`phase`, `battery`, `flag`, `edge`, `fog`), so
  `hudFormat.ts` stays pure. Beyond the six HUD components: `LeaveChoice { canLeave: bool }` on the dialog's node;
  `ScoreCard` on ships (the leaderboard's row: name, colour, whole score; `pirates.Captain` is the action set's id);
  `Awareness { seenBy, chartedBy }` on ships, with bit 31 for a viewer without a ship (`teams.ts`); and `ChartSpot`
  (kind, place on the chart, size, colour, shown) on everything the minimap shows (ships, the obstacle, cloud and power-up
  prefabs, the arenas' flag nodes), replacing `Hud.land` and the `pirates.Chart` system. The view binds `captains`
  (`ScoreCard`), `chart` (`ChartSpot`) and `fleet` (`ChartSpot`, `Awareness`, `ScoreCard`), and keeps the ships whose
  `chartedBy` has its team's bit itself (`hudFormat.ts dotsOf`): the bind system knows nothing of viewers.
  `HudControls` holds the controls' names; the view words the battery boxes and help line. The HUD's views and data are
  for `client` Worlds (`worlds` on their prefab entries), as the services were. Its node has no `ControlledBy`: player 0
  drives it, as before.

## Alternatives considered

- **Keep `defineUIService` (0668).** Works today, but keeps view state outside ECS, a second lifetime keyed by file
  path, and its own per-player mechanism.
- **Fold services into systems with `provideViewModel(world, file, model)`.** Removes a concept but keeps opaque
  store objects and per-World state in systems; still not data.
- **`UIView` adds the player component from its own setting.** Convenient, but mixes the view's job (show data) with
  assigning players, which belongs to whoever spawns the player's things.
- **Every data component on the node becomes a prop (this record's first draft).** Less to author, but leaks engine
  components into props, lets short names collide, and couples a view to whatever else is on its node.
- **One store per field instead of per component.** Finer updates, but many stores for a big HUD; the component is
  already the author's chosen unit of change.

## Consequences

**Positive**
- View state is plain data: queryable, replicable by schema if a game wants, visible in the editor, previewed in edit
  mode.
- No file-path keys: renaming a component file can't break its data.
- Split screen is two view entities with two `ControlledBy`s; no `perPlayer`.

**Negative / costs**
- Breaking: `defineUIService` and `UIView.player` are removed; Pirates' HUD and leave dialog are rewritten.
- Lists need entities and components where a service could build arrays ad hoc; view-relative lists need data (masks)
  written by a system.
- Depends on 0679 (groups, `state`) and 0680 (strings, nested and list fields) for the HUD's names, labels and records.

## Deprecates

`defineUIService`, `UIServiceContext`, `UIServiceDef`, `UIServiceInstance`, `UIServiceOptions`, `engine.UIServices`
(`plugins/ui/runtime/uiServices.ts`), and `UIView.player`: removed. Pirates' `hudService.ts`: replaced as above.

## Open questions

- Variable-length per-entity lists (Unity's `DynamicBuffer`) for data that is a list but not a set of entities.
- Whether a bound query may be written in code (a component class's static) as well as in the prefab.

## References

- Architecture review (2026-12-03): explicit `props` list, change versions instead of snapshots, allocation-free list
  binds, the bind system in the editor World, dependency directions.

- `src/plugins/ui/runtime/uiServices.ts`, `src/plugins/ui/runtime/UIView.ts`, `src/engine/input/players.ts`
  (`ControlledBy`), `samples/pirates/scripts/hudService.ts`, `hudModel.ts`, `awareness.ts`.
