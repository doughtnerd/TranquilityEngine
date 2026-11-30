# 0599. Model names stay distinct, recent-project checks keep the newest, and skinning versions never repeat

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0089, 0118, 0370, 0372, 0465, 0589, 0591, 0593

## Context

Wave 22 picked up follow-ups that earlier reviews left open:

- **FBX sibling nodes with one name merged** (0591 open question). Node paths are names (0118). FBXLoader, unlike glTF's loader, leaves duplicate names, so two sibling `Arm` groups baked into one model node, and both arms' meshes hung under it.
- **An unnamed material's `Material N` could collide** with a material the file itself names `Material N` (0591 open question). Material slots are keyed by name (0089), so the two shared one sidecar mapping.
- **A stale "Missing" on the projects screens** (0593 open). Each screen checked every recent project with its own copy of `checkAll`. When an older, slower check finished after a newer one, it overwrote the newer result.
- **Skinning versions could repeat.** Each Animator counted its own `version` from 0. When one Animator replaced another on the same Skeleton, `skinningVersion` could show render sync a number it had already uploaded, so the skin wasn't redrawn.
- **The lighting test set the rig's private `environment.skybox` field**, against CLAUDE.md's test rule.

## Decision

- **Siblings that share a name get distinct names before baking.** `separateSiblingNames(root)` in `engine/models/names.ts` runs first in `bakeMeshes`. The first sibling keeps its name. Each later one gets `name_2`, `name_3`… (core `uniqueName`, `UNDERSCORED`), picking a name no node in the file has. FBX tracks bind to the first node with their name, so they still reach the same node. Bones keep their file names (`rig.ts` reads `userData.originalName`).
- **An unnamed material's `Material N` skips names the file uses.** Before converting, `bakeMeshes` collects every material name in the file, variant materials included (`sourceMaterials`). An unnamed material gets `Material N`, with N counting from the number of materials converted so far (as before) up to the first free name.
- **The recent projects list owns the check.** `RecentProjects.checkAll(fs | Promise<fs>)` checks every listed project and publishes all their states together in the `states` signal. Each call takes a run number, and only the latest call publishes. Both projects screens (`StartProjects`, `ProjectsTab`) call it and read `states`. Their copies of `checkAll` and their own `states` signals are gone.
- **One counter for every Animator's skinning version.** `matricesChanged(rt)` in `features/instances.ts` sets `rt.version` from a module-wide counter. A new runtime starts with a fresh number too. Every place that wrote `rt.version++` (apply, bone overrides, unbind, the recorder and take replay) calls it instead.
- **The lighting test drives the skybox through an Environment component** (`map` plus `skybox: true`). NullEngine can't upload a cube, so the test tells Babylon's `CubeTexture.isReady` that the map has loaded. It then reads the box by name from the scene.

## Alternatives considered

- **Path-based node identity (indices instead of names).** This would change every saved scene's model-node references and the drop (0118). Renaming only the duplicates changes nothing for files that had none.
- **Fixing the FBX names in `parse.ts` only.** The other three.js loaders (OBJ) can produce duplicates as well, and the rename does nothing to glTF's names, which are already unique.
- **A per-view cancellation token for the project checks.** The two screens would each still keep a copy. With the token in the model, one place owns it and it can be tested without a view.
- **Mixing an Animator id into the version.** That needs a wider number or hashing, while one counter is simpler and can't collide.

## Consequences

**Positive**
- Each FBX group with a repeated sibling name is its own node, with its own pose and children.
- Unnamed and named materials keep separate slots and sidecar mappings.
- The projects screens show the newest check, and the logic lives in one place.
- An Animator that takes over a Skeleton is always re-skinned.

**Behaviour changed on purpose**
- In a model whose siblings repeat a name, the later siblings are renamed (`Arm_2`…). Scenes that referenced the merged node keep pointing at the first sibling.
- An unnamed material whose `Material N` the file already uses becomes the next free `Material N`.
- Both projects screens share one states map (they never show at once).

**Negative / costs**
- One extra traversal of the model per bake, to collect names.

## Deprecates

The projects screens' own `checkAll` and `states` (removed).

## Open questions

- **Negative-speed slot plays.** Checked through the real interface (an Animator with root motion on a solo World): the core starts a slot play at its section's start and finishes it at once when the speed is negative, with no root motion. Predicted root motion also gives none (`t1 > t0` fails), so the two paths already agree, and nothing changed here. Playing a section backward from its end would be a core change to slot sections (`anim-graph/src/slots.rs`), and it needs its own record.

## References

- `src/engine/models/names.ts`, `bake.ts`; `src/editor/recentProjectList.ts`; `src/plugins/animation/runtime/features/instances.ts`.
- Tests: `engine/tests/models.test.ts` ("FBX names"), `editor/recentProjects.test.ts` (latest check publishes), `plugins/animation/runtime/features/playback.node.test.ts` (versions never repeat), `engine/tests/babylonLighting.test.ts` (skybox fit through an Environment).
