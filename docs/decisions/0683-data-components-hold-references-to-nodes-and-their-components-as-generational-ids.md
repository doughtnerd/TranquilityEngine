# 0683. Data components hold references to nodes and their components as generational ids (`ref(GameObject)`, `ref(Hud)`)

- **Status:** Accepted
- **Date:** 2026-12-04
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0009, 0012, 0013, 0017, 0032, 0124, 0401, 0679, 0680, 0681, 0682

## Context

Data component fields cover numbers, booleans, fixed strings, nested objects and lists (0680). They can't point at a
node or a component, so the questions "which HUD belongs to this player?" and "which ship is this cannonball's
owner?" are answered by searching: Pirates' HUD systems call `GameObject.findObjectOfType(Hud)` every frame (11 calls
to `findObjectOfType` across samples and plugins), and data that relates nodes keeps ids by hand (`carrier: i32`, a
team number, a `ControlledBy` player index). Unity DOTS answers this with `UnityObjectRef<T>`: a blittable struct
holding an object's instance id, read back as the object, so an ECS component can point at a managed object.

What Myco already has:

- **Node identity is generational (0012).** A node is a slot in its World (`entity`) plus `World.generations[entity]`,
  bumped when the slot is freed; `world.isAlive(e, generation)` and `world.handle(e)` exist. So an 8-byte
  (slot, generation) pair names a node safely: once the node is destroyed, the pair stops resolving, even when the slot
  is reused.
- **Behaviour fields already reference nodes** (`@field(GameObject)`), saved in scenes as `{"$node": "<id>"}` and
  resolved on load (`SceneLoader`), kept as overrides in prefabs (0401), edited in the Inspector with a node picker.
- 0680 left "node references and enums as field types" open (O5 in open-questions).

## Decision

**1. One field type, `ref(Class)`.** `ref(GameObject)` holds a node; `ref(Hud)` (any component or behaviour class)
holds a node and reads that node's component of that class, attached or on one of its component nodes (0009), as
`node.getBehaviorInComponents(Hud)` finds it. Both are stored as two `u32` leaves, the node's slot and
generation (8 bytes; `0, 0` is "none": slot 0 is never a node). It's blittable: columns, snapshots, prediction
restores and change versions treat it like any other leaf.

```ts
const LocalPlayer = defineComponent("game.LocalPlayer", { player: u8, hud: ref(Hud), camera: ref(GameObject) });

for (const { localPlayer } of query) {
  localPlayer.hud?.showResults();       // Hud | null: null if the node is gone or no longer has a Hud
}
spawned.addData(LocalPlayer, { player: 0, hud: hudNode.getBehavior(Hud), camera: rig });
```

`ref("id")` with a string is the plain form of a reference, `{ "$node": "id" }`, for scene builders (what the scene
builder's `ref` already made); one name covers both.

**2. Reading resolves, writing records.** A view reads `GameObject | null` (`world.isAlive(slot, generation)`, then
`handle`) or, for a component class, `node.getBehaviorInComponents(Class)`. Writing takes the node, a component on it
(its node is stored), `{ "$node": … }` or `null`; anything else throws a `TypeError`. A view's property is typed as
what it reads (`Hud | null`), so assigning a node to a `ref(Hud)` property is a type error even though it's accepted;
`addData` takes the node, typed. A destroyed target reads `null` without anyone writing: the row's change version
doesn't move (0680), so code that caches by version keeps what it read: UI binding (0681) shows the old `{ $node }`
until the row changes for another reason. Code that needs to know reads the ref.

**3. Same World only.** A ref points into its row's World. Writing a node from another World throws, like reparenting
across Worlds (0032).

**4. Columns.** `query.column(def)` gives a ref as its two leaves, `"<field>.$slot"` and `"<field>.$generation"`
(`Uint32Array`), named like list lengths (`"$length"`, 0680). Comparing refs in a hot loop is comparing two numbers.

**5. Scenes and prefabs** save a ref as `{"$node": "<id>"}`, as behaviour fields do, resolved among the file's own nodes after they all
exist (a prefab instanced twice points each copy at its own node); a component ref saves the node (the class is in
the schema). Prefab overrides and references to scene nodes from a prefab follow 0401. The Inspector lists a ref as
its node and edits it with the node picker behaviour fields use.

**6. Replication.** A ref to a replicated node goes on the wire as its ghost id and resolves to the client's ghost
(arriving before or after its target: unresolved until the target spawns, then resolved). A ref to a node that isn't
replicated, or isn't sent to that client, arrives as none. A ref can't be `predicted` (it travels as a ghost id, with
no local value to compare): `replicate` refuses it. `NET_PROTOCOL_VERSION` moves on.

**7. Not a general object handle.** A ref names a node, and through it one of its components. References to plain JS
objects, assets or functions (`Hud.leaveMatch`) stay on behaviours: they can't be saved, replicated or rolled back.
Asset paths in data stay strings (`str128`).

**8. JSON form.** `toJSON`, `DataValues` (UI props, 0681) and the editor's plain values show a ref as
`{ "$node": <the node's scene id or "#slot:generation"> }` or `null`, so plain data never holds live objects.

## Alternatives considered

- **A per-World object table (Unity's `UnityObjectRef` exactly):** any JS object gets a generational handle in a
  table; a field holds the handle. Most general, but those objects can't be saved in scenes, replicated or restored on
  rollback, and the table keeps objects alive until someone frees them. Nodes and components cover the cases asked for
  ("HUD on the local player") and have all three.
- **Keep ids by hand (`i32` slot fields).** What samples do today; no generation check, so a reused slot reads as the
  wrong node, and nothing saves or replicates it as a reference.
- **A `node` type without component refs.** Simpler, but every reader repeats `getBehavior(Hud)` and loses the type.
  `ref(Hud)` costs the same storage.
- **Store a stable node id (a scene id or a global counter) instead of slot + generation.** Survives save/load
  without remapping, but every read needs a map lookup; slot + generation is O(1), and scenes already remap `$node`.

## Consequences

**Positive**
- Systems find related nodes through data: `query(LocalPlayer)` instead of `findObjectOfType(Hud)` each frame; the
  reference is typed (`Hud | null`).
- Refs work everywhere data does: queries, columns, scenes, prefabs, the Inspector, replication, prediction.

**Negative / costs**
- A ref read is a generation check plus, for a component ref, a component lookup on the node (not free in very hot
  loops; columns give the raw ids).
- Replication needs the ghost-id mapping for ref leaves, including a ref that arrives before its target.
- A destroyed target doesn't bump the row's version: version-based caches (UI props) keep showing it until the row
  changes.

## Deprecates

Nothing. Pirates' HUD systems no longer call `findObjectOfType(Hud)` (see Example). Answers O5's node reference part
(enums stay open).

## Open questions

- Whether `ref(Class)` should also accept a data component def (`ref(Ship)`, reading the view on that node).
- Asset references as a field type (today a path string).
- The Inspector's picker lists every node for `ref(Hud)`; filtering it to nodes with a `Hud` is still to do.
- A warning when a replicated ref points at a node that isn't a ghost (it arrives as none, silently).

## Example: Pirates

Two ways out of `findObjectOfType(Hud)`, both in the sample:

- **Join on `ControlledBy`** when the relation is "this player's": the HUD prefab carries `ControlledBy { player: 0 }`
  and so does the ship this client owns (`pirates.ClaimShip`), so `pirates.HudFacts` queries
  `[ControlledBy, HudPlayer, …]` and finds each HUD's ship by its player. No reference needed.
- **A `ref`** when one node points at a particular other: the Leave dialog's `LeaveChoice { canLeave, hud: ref(Hud) }`
  is set in the HUD prefab as `{ "$node": "hud" }`, and the flag's `FlagState.holder: ref(GameObject)` is replicated,
  replacing the search for the carrier team's ship.

## As built

- **Layout** (`core/layout/types.ts`, `layout.ts`): `ref(Class)` (and `ref("id")`), `RefType`, `isRefType`; a ref
  node of two `u32` leaves (`Leaf.ref` is `"slot"` or `"generation"`); `RefJson` (how plain JSON reads and writes
  refs; `plainRefs` without a World), `storeRef`, `refId`/`parseRefId`. `$slot` and `$generation` can't be field
  names. Types: `FieldValue` is `InstanceOf<C> | null`, `FieldInit` takes an object or `RefJSON`, `PlainFieldValue`
  is `RefJSON | null`, `Columns` has the two leaves.
- **Stores** (`core/dataStore.ts`, `worldRefs.ts`, `worldData.ts`, `World.ts`): a `RefResolver` per store, the World's
  `WorldRefs` (resolve, locate, JSON by scene id or `#slot:generation`; another World throws); views read and assign
  refs, lists of refs; a write bumps the version only when the slot or generation changed.
- **Scenes** (`scene/SceneLoader.ts`): data fields holding `{ "$node" }` (or lists of them) are written empty, then
  again by the instantiation's fixups in the file's scope, for components and overrides alike.
- **Replication** (`net/replication/layout.ts`, `ghosts.ts`, `client.ts`, `net/replication.ts`): `readState` sends
  ghost ids, `Binding.nodeOfGhost` maps them back on every apply (so a ref to a ghost that spawns later resolves the
  next frame); predicted refs refused; `NET_PROTOCOL_VERSION` 9.
- **Editor**: `sceneNodes.listComponents` lists refs as nodes; `writeField` resolves `{ "$node" }` as the document's;
  `fields/kinds.ts` edits `ref` as a node field (lists too). Animation tracks refuse refs (only scalar leaves animate).
- **UI** (`plugins/ui/runtime/uiViewBind.ts`): props show refs as `{ "$node" }`, the same object while it's unchanged.
- **Tests**: `engine/tests/dataRefs.test.ts`, `dataFieldsNet.test.ts` (replicating refs), `piratesRules.test.ts` (the
  flag holder), `editor/liveEdits.test.ts`, `editor/fields/kinds.test.ts`, `plugins/ui/runtime/uiViewBind.test.ts`.

## References

- `src/engine/core/World.ts` (`generations`, `isAlive`, `handle`), `src/engine/core/layout/` (leaves, `$length`),
  `src/engine/scene/SceneLoader.ts` (`$node` resolution), `src/engine/net/replication/ghosts.ts` (ghost ids).
- Unity Entities: `UnityObjectRef<T>`.
