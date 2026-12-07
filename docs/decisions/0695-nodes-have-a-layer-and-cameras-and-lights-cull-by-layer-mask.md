# 0695. Nodes have a layer, and cameras and lights cull by layer mask, as in Unity

- **Status:** Accepted (the owner approved a camera-layer record on condition that it works nearly identically to Unity/Unreal, 2026-12-07)
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0005, 0010, 0013, 0014, 0042, 0108, 0109, 0129, 0136, 0287, 0464, 0542

## Context

A camera draws everything in its World. The tech demo shows its 2D features on an in-world screen: an orthographic
camera draws into a render texture (ADR 0109), and the screen's material shows that texture. Nothing keeps the main
camera from drawing the mini-game, or the screen's camera from drawing the village, so the sample hides the mini-game
2.4 km away and 1.1 km up behind an opaque backdrop (`docs/design/techdemo/build-log.md`, M6 "Engine gaps" item 1).

Unity solves this with layers: 32 named slots in *Tags and Layers*, one `GameObject.layer` per object,
`Camera.cullingMask` and `Light.cullingMask` bitmasks, and the `LayerMask` helpers. Unreal's equivalents are a scene
capture's show-only and hidden lists and lighting channels.

What exists:
- **Physics layers** (ADR 0005, 0464): `physics.layers`, at most 16 names (Rapier's interaction groups are 16 + 16 bits),
  named per collider (`Collider2D.layer`, a string), with a collision matrix; queries take layer-name lists
  (`Physics2D.raycast(…, ["Ground"])`). There is no node layer.
- **Sorting layers** (ADR 0014, 0440, 0612): draw order for 2D, unrelated to culling.
- **Babylon masks**: `AbstractMesh.layerMask` and `Camera.layerMask` are 32-bit integers; a mesh draws for a camera when
  `mesh.layerMask & camera.layerMask` is not 0 (the scene passes set `forceLayerMaskCheck`). Both default to
  `0x0FFFFFFF`. The engine uses bit 28 (`EDITOR_LAYER_MASK`) for the editor's grid and axes, and cameras set
  `0xFFFFFFFF` (scene view) or `0x0FFFFFFF` (game views). Lights have `includeOnlyWithLayerMask`.

## Decision

We will add Unity's layers to the renderer: a project layer table, one layer per node, and culling masks on cameras and
lights.

**The layer table.** `project.json` `render.layers`: a list of at most 31 names, index = layer number. Entry 0 is always
`"Default"`; `""` is an unnamed slot, so a layer keeps its number when another is cleared (as in Unity, slots aren't
removed or reordered). Missing: `["Default"]`. A repeated name is a problem (the first one wins). The Project panel's
Rendering section edits it (removing a layer clears its slot; the last one is dropped).

**Why 31, not 32.** Babylon's masks are 32 bits, and the editor needs one bit for editor-only meshes (the grid, the axes)
that no game camera may draw, whatever its mask. That bit moves from 28 to 31; layers 0–30 are bits 0–30. Unity reserves
eight of its 32 slots for built-in layers; Myco reserves one.

**Nodes.** `GameObject.layer: number` (0–30; setting anything else throws a `RangeError`), stored in a `Uint8Array` beside
the other per-entity columns. Children don't inherit it. Scene and prefab node entries write `"layer": n`, omitted for 0
(old files load on Default). Prefab instances override it like tags (`{ "target": [...], "layer": 3 }`, ADR 0287). The
layer is stored as a number, so renaming a layer keeps its objects, as in Unity.

**Camera.** `Camera.cullingMask: number`, default `-1` (Everything); a missing field reads as Everything. Bit `n` set: the
camera draws objects on layer `n`. The Babylon camera's mask is `cullingMask` with bit 31 cleared; the editor's scene
view adds bit 31 and ANDs in the scene view's layer visibility (below). Shadows aren't culled by a camera's mask (as in
Unity: a light's shadow map is the light's).

**Light.** `Light.cullingMask: number`, default Everything: the layers the light lights. Babylon's
`includeOnlyWithLayerMask` takes it (Everything writes 0, Babylon's "all"; Nothing excludes every bit). A point or spot
light with a mask other than Everything isn't put in the clustered light container (ADR 0079), whose shader lights every
mesh; it becomes one of the scene's own lights.

**What carries the layer.** Each render feature puts its node's layer on what it draws: MeshRenderer meshes (instances,
thin batches and whole meshes; the layer joins the batch key, ADR 0108), skinned meshes, sprites (the batcher splits runs
by layer, ADR 0108; a sprite's own quad batch), and quad batches (`QuadBatch.setLayer`, ADR 0136: tile layers, 2D lines
and trails, skinned sprites, 2D light volumes). Any other mesh in the main scene is put on Default (each sync, before
anything draws, the renderer moves a mesh still on Babylon's default mask to bit 0), so a camera that leaves out Default leaves it out
too. The sky draws on every layer: as in Unity, layers don't hide the sky (a camera's background does).

**Public API** (`src/engine/index.ts`):

```ts
class LayerMask {
  static readonly everything: -1; static readonly nothing: 0;
  static getMask(...names: string[]): number;   // unknown names add nothing
  static nameToLayer(name: string): number;      // -1 when unknown
  static layerToName(layer: number): string;     // "" when unnamed or out of range
  static contains(mask: number, layer: number): boolean;
}
GameObject.layer; Camera.cullingMask; Light.cullingMask
```

They read the current World's settings (`World.require()`), as `Camera.main` does.

**Editor.** The Inspector's node header gets a Layer dropdown of the named layers (a prefab override like tags, with ↺).
A number field declared `layerMask: true` (`FieldOptions`) shows as a mask dropdown: Nothing, Everything and a checkbox
per named layer, with "Mixed…" for a partial mask, as Unity's. The scene view's toolbar gets a Layers dropdown (beside View) that
hides layers in the scene view only (an editor preference; `RenderPolicy.sceneLayers`).

**Physics stays separate.** Unity's one table serves rendering and physics. Myco's physics layers stay their own 16-name
table on colliders (ADR 0005, 0464): Rapier's groups have 16 membership bits, colliders name their layer themselves, and
queries already take layer lists. Merging them would move every collider's layer to its node and halve the table; a
later record can do that.

## Alternatives considered

- **32 layers, editor meshes hidden another way** (toggling the grid's `isEnabled` before each view, or an object list
  per view) — every pass that walks the scene's meshes (depth, geometry, the transparent pass) would have to know; one
  reserved bit is cheaper and can't drift.
- **One table for rendering and physics, as Unity** — see "Physics stays separate"; the 16-bit Rapier limit would cap
  render layers at 16.
- **Unreal's model: a scene capture's show-only and hidden actor lists, and lighting channels** — lists of objects are
  per-object authoring work and don't follow new objects; a layer on the object and a mask on the camera say it once.
  Lighting channels (three bits) are a smaller version of a light's culling mask.
- **Layer names in scene files** — readable, but a rename would orphan objects; Unity stores the number.
- **Inherit the layer from the parent** — Unity doesn't (its editor offers to set children too); a per-node value keeps
  `GameObject.layer` cheap to read.

## Consequences

**Positive**
- A render-texture camera can draw only its own layer, and the main camera can leave that layer out: the tech demo's
  screen no longer depends on distance and an opaque backdrop to stay isolated.
- Scripts written against Unity's `layer`, `cullingMask` and `LayerMask.GetMask` port with a lower-case first letter.
- Reading a node's layer per frame costs one typed-array read; masks change only when a layer or mask changes.

**Negative / costs**
- 31 layers, not 32; layer 31 is the editor's.
- Babylon meshes no render feature owns start on Default only: a camera without Default doesn't draw them.
- A layer change re-acquires a MeshRenderer's drawables (another batch), like a material change.
- Light culling masks don't cull shadow casters, and a masked point or spot light leaves the clustered container (one of
  a material's eight light slots).
- Water, terrain, particles, world-space UI canvases, 2D and 3D decals and 3D lines and trails draw on Default until their
  features carry the layer (open question 1).

## Deprecates

`EDITOR_LAYER_MASK = 0x10000000` becomes `0x80000000` (bit 31); the hard-coded `0x0fffffff`/`0xffffffff` camera masks in
`cameraRig.ts` are replaced by the camera's culling mask.

## Open questions

1. Carry the layer in the remaining features (water, terrain, particles, world UI canvases, 3D decals, 3D lines and
   trails, text). Each is a line where the feature sets its mesh's matrix. 2D decals batch several nodes' decals into one
   quad batch, so they need a batch per layer, as sprites have.
2. Unity's camera *clear flags* (Skybox / Solid Color / Depth only): the tech demo's screen camera still draws the sky and
   the analytic fog. That is a camera background option, not a layer.
3. Merge physics layers into this table (Unity's model), and let raycasts take a `LayerMask` number.
4. Replicate `GameObject.layer` with the node structure (ADR 0100).

## References

- Unity: `GameObject.layer`, `Camera.cullingMask`, `Light.cullingMask`, `LayerMask` (Manual: Layers; Tags and Layers).
- Unreal: `USceneCaptureComponent::ShowOnlyActors` / `HiddenActors`, `FLightingChannels`.
- Babylon.js 9: `AbstractMesh.layerMask`, `Camera.layerMask`, `ObjectRenderer.forceLayerMaskCheck`, `Light.includeOnlyWithLayerMask`.
- `docs/design/techdemo/build-log.md` (M6, Engine gaps 1).
