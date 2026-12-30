# skinmorph3d: one mesh that is morphed and skinned

A project for the reference harness (`tools/render-core-frame/`) made for core-frame task **D14 part 1** (the render
core's skin kernel: `native/render/crates/render-core/src/skin/`, `passes/kinds/skin.rs`). `skinned3d` has skins and
morph targets on separate meshes; this one has **both on one mesh**, drawn three times, so the laptop's pictures show
what that fixture cannot:

- the kernel's **order**: the morph deltas are added to the rest vertex first, then the joints move the sum
  (`skin/twin.rs`; the old kernel's, `render/skinning/skinKernel.ts`);
- a target with **no normal deltas**: the rest normal is kept and then turned by the joints;
- **three skin instances of one mesh**, each with its own run of the morph weight list (`frame/skinDrawer.ts`), one of
  them under a palette of identities.

Every file here but this README is made by `node tools/render-core-frame/fixtures/skinmorph3d.mjs`; change the script
and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the script's, that
the layout holds, that the model is well formed, and that this script's posing with the target at 0 is skinned3d's.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/skinmorph3d --out test-results/skinmorph3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project skinmorph3d   # the rest from its entry in fixtures/index.mjs
```

The stations are `scene` and `yaw15`; the sets are `shadows` and `colour` (a skinned caster is drawn into every
cascade it reaches, from the same deformed vertices as the picture). Nothing moves: the cache sequence is none.

## The scene

The camera, the sun, the ambient light and the floor are skinned3d's (2.5 m up at z −8 looking along +Z, 12° down; the
sun from the upper right, cascaded PCF shadows; an 80 × 80 m plane that receives and casts nothing). The model
(`models/both.gltf`) is skinned3d's `rig4` (5 bones 0.5 m apart, a tapered 2.1 m octagonal tube, 194 vertices, 4
influences a vertex) with one morph target, `swell`: the tube's radius grows by 90 % at mid height (a sine up the
tube), position deltas only. Three nodes hold a `Skeleton` of it, each with a `SkinnedMeshRenderer` child; they stand
in a row 9 m from the camera, left to right on the screen:

| Object | Pose | `swell` | What it tests |
|---|---|---|---|
| `bind` (x = −2.4) | none: no Animator, so the bind pose (a palette of identities) | 0.5 | the morph alone, through the kernel: a straight tube, swollen |
| `both-b` (x = 0.6) | the clip `pose-b` | 0 | a skin alone on a mesh that has a target: skinned3d's `rig4-b`, to the vertex |
| `both-a` (x = 3.4) | the clip `pose-a` | 0.8 | morphed, then skinned: the swollen tube bent. Adding the delta after the joints would put vertices more than 5 cm elsewhere (the test measures it) |

Each clip holds one pose at every key (skinned3d's `poseClip`), so any time gives it; the World is paused.

## What the laptop's run must show

The core's pictures of the three tubes against Babylon's, within the harness's bounds in both sets: `both-a` swollen
**and** bent (a tube that is bent but thin, or swollen but straight, is the kernel reading no weights or no palette;
one whose bulge leans away from the bend is the wrong order), `both-b` thin and bent, `bind` swollen and straight, and
each one's shadow the shape of its own picture. A tube drawn straight and thin on the core alone is the rest pose: the
kernel did not run or its output range was refused (the error ring names `skin` once).

## What is left out, and why

No motion (the previous position, R138, is not seen by a still picture: the Rust tests hold it), no hashed cutout
(K30), no normal map (the tangent's handedness under a skin is pinned by the kernel's vectors), no 8 influences
(skinned3d's `rig8`). The project has no `bootstrap` and no `graphics`: the harness starts the default World paused and
adds its tiers.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
