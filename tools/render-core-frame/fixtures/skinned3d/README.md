# skinned3d: the reference harness's skinned and morphed mesh fixture

A project for the reference harness (`tools/render-core-frame/`, task S0d-1) whose picture on Babylon's path uses only
what the core frame draws at this milestone: one cascaded sun that casts, a plain ground that receives, lit opaque
materials, and skinned and morphed meshes held still. It serves the core-frame task **D14** (skinned and morphed
draws: the skin palette, 4 and 8 influences, morph deltas). Every file here but this README is made by `node
tools/render-core-frame/fixtures/skinned3d.mjs`; change the script and run it again, never the files. `node --test
tools/render-core-frame/` checks that the files are the script's, that the layout holds (every posed vertex of every
mesh is in the frame at `scene` and `yaw15`, each caster's shadow falls in it), and that the models are well formed.

## How the kind is authored

A model enters a project as a file the engine's importer reads (glTF through three.js's loader, ADR 0044; `models/bake.ts`
bakes its meshes, `models/rig.ts` its skeleton, skins and morph targets, ADR 0371), so the script writes **`.gltf` files**
(JSON with the buffer as a data URI, as `samples/animation/tools/generate.mjs` writes that sample's sprout): three
models, generated from numbers, no binary made by hand. In the scene (`src/plugins/animation/runtime/components/`):

- a node with a **`Skeleton`** (`asset:models/rig4.gltf#Skeleton`: the model's bones, rest pose and inverse binds) and a
  child node with a **`SkinnedMeshRenderer`** (`mesh: asset:models/rig4.gltf`, a `material` asset for the whole mesh);
  the renderer is placed by the skeleton node's transform;
- the 8-influence rig's sidecar says `"animation": { "influences": 8 }` (`animation/import/clips.ts`): the importer then
  reads `JOINTS_1` and `WEIGHTS_1` beside `JOINTS_0` and `WEIGHTS_0` (`models/rig.ts` `meshSkin`);
- a morphed mesh is a glTF mesh with `targets` (`POSITION` and `NORMAL` deltas); `SkinnedMeshRenderer.morphWeights` sets
  their weights, and with no skeleton the mesh draws at the bind pose, morphed (`render/skinning/skinData.ts`).

## Holding a pose still

Every rig has an **Animator** whose `defaultClip` (`clips/pose-a.anim.json`, `pose-b`, `pose-rig8`; `myco.anim-source@1`,
each bone's absolute local rotation, the same at every key) is one pose at every time, so sampled at any instant, with the
World paused and `Time.time` 0, it is the same pose. A Skeleton with no Animator draws the **bind pose**, not the glTF's node
rotations (`src/plugins/animation/runtime/features/skinning/sync.ts` line 10: "No pose yet (or no skeleton): identities, the
bind pose"; the rest pose is read only for bone attachments, `features/bones.ts` line 85), so the files' rest pose is straight.
`rig4-a` and `rig4-b` share one mesh and skeleton asset with two clips.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/skinned3d --out test-results/skinned3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project skinned3d   # the rest from its entry in fixtures/index.mjs
```

The stations are `scene` and `yaw15`. The shadows set runs on the harness's shadow tier (`HarnessShadows`: 4 cascades
over 40 m, PCF): a skinned caster is drawn into every cascade it reaches.

### The posed bounds (task D14b, K40)

```sh
node tools/render-core-frame/run.mjs --project skinned3d --stations yaw-19pitch-16,yaw-49pitch-12
```

Two more stations of the same export, each turned so that one rig's **rest box** (the straight tube: what the core
culled a skinned drawable by before K40) is wholly out of the frame while a good part of its **posed** tube is in it:
`yaw-19pitch-16` for `rig4-a`, with 65 of its 194 posed vertices in the frame, and `yaw-49pitch-12` for `rig8`, with
101 of 194.
The fixture's test holds both. The core's pictures must show the bent part of that tube as Babylon's do, in both
sets, with its shadow. A picture with nothing of the rig where Babylon draws it is the drawable culled by its rest
box: `SkinHost.setBounds` did not reach the core's rows (`frame/skinDrawer.ts`).

## The scene

The camera stands as basic3d's: 2.5 m up at z −8, looking along +Z, 12° down; +X is the screen's **right** (the camera's right vector, up × forward in the engine's left-handed space). The sun comes
from the camera's upper right (it travels to −X), intensity 1.4, cascaded PCF shadows; an ambient light of 0.3; no image-based light. `floor`
is an 80 × 80 m plane that receives and casts nothing. The four objects stand in a row 9 m from the camera (z = 1), 2.5 m
apart, left to right on the screen: `morph` (x = −3.1), `rig8` (−0.6), `rig4-b` (1.9), `rig4-a` (4.4) (the test checks the order).

| Object | Model | What it tests |
|---|---|---|
| `rig4-a` | `rig4.gltf`: 5 bones 0.5 m apart, a tapered 2.1 m octagonal tube, 194 vertices | 4 influences a vertex (the heaviest four of the bones within 1.1 m, normalised), held by the clip `pose-a` (bends of 8°, 22°, 24°, 20°, 12° and twists of 25° and −20°) |
| `rig4-b` | `rig4.gltf` (the same mesh and skeleton asset) | another pose of the same mesh: an Animator whose clip `pose-b` holds the pose `[−6, −24, −20, 18, 22]°` bends (with twists) at every time |
| `rig8` | `rig8.gltf`: 8 bones 0.3 m apart, the same tube | 8 influences a vertex (`JOINTS_1`, `WEIGHTS_1`, sidecar `influences: 8`: up to 8 live on a vertex, most with 6 or more), a strong S-shaped pose from the clip `pose-rig8` (bends of 24°, 32°, 24°, −6°, −30°, −36°, −22°) |
| `morph` | `morph.gltf`: a 1.6 m tube of 12 sides, two targets | `bulge` (radial, a sine up the tube) and `lean` (a shear growing with the square of the height) at weights 0.7 and 0.45; the targets' normals are the rest normals moved by each target's displacement (inverse transpose of its Jacobian); no skin and no skeleton |

The layout check poses each mesh on the CPU as the engine does (skin matrices from the clip's pose times the inverse bind,
the import's mirror in x) and refuses a layout in which a posed vertex is outside the frame, a caster's shadow lands
outside it, the two rigs are posed alike or a rig is in its bind pose, or two objects come within 0.15 m.

## What is left out, and why

Nothing the core frame does not draw at this milestone: no transparency, no cutout, no textures (the models have a plain
material the scene's material assets replace), no post effects, no particles, no sky, no water, no UI, no local lights.
The project has no `bootstrap` and no `graphics`: the harness starts the default World paused and adds its tiers.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
