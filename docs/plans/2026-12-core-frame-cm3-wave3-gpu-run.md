# CM3 wave 3: the GPU run before R131

> **Superseded (2026-12-29), never taken:** [the exit's runs](2026-12-core-frame-cm3-exit-gpu-run.md) replace
> this list, at a later commit with the fix round, layout revision 14 and wave 4's tools.

Wave 3's steps 1 to 3 were built in a cloud container with no GPU: every kernel, every shader path and every
picture below is unseen. This run is taken at the commit titled **"CM3 wave 3: K55 merged; its records"** on
`claude/quirky-bell-s3hug7` (step 3's merge with the row-reuse tests and one host fix after it), before R131 (the exact sRGB curve) changes most pictures, so a
difference found here has one cause. The register is
[the review findings](2026-12-core-frame-cm3-review-findings.md); each fixture's README says what its report
must show.

## Set-up, once

```sh
npm ci
npm run build
```

The committed wasm is the merged source's (`node native/render/build.mjs --check` says so); no Rust is needed.

## 1. The kinds wave 3 built (first: each has never run)

For each fixture: `npm run export -- tools/render-core-frame/fixtures/<name> --out test-results/<name>-export`,
then the line below.

| Fixture | Run | What it is the first sight of |
|---|---|---|
| `occluded3d` | `node tools/render-core-frame/run.mjs --project occluded3d` | the instance cull's kernels, the region binding (F25, F25b, F25c) |
| `clusters3d` | `node tools/render-core-frame/run.mjs --project clusters3d` | the clusters after the vertex seam and the early store |
| `clustertangents3d` | `node tools/render-core-frame/run.mjs --project clustertangents3d --warm 300` | a cluster's own tangents (the vertex seam) |
| `clustershadows3d` | `node tools/render-core-frame/run.mjs --project clustershadows3d --warm 300` | the three shadow kernels, the kept layers, K29 (a hashed hole standing still) |
| `skinned3d` | `node tools/render-core-frame/run.mjs --project skinned3d` and again with `--stations yaw-19pitch-16,yaw-49pitch-12` | the skin kernel; the posed bounds (the bent tube whose rest box is out of frame) |
| `skinmorph3d` | `node tools/render-core-frame/run.mjs --project skinmorph3d` | morphs, then joints, with their shadows |
| `terrain3d` | `node tools/render-core-frame/run.mjs --project terrain3d` and again with `--no-pause --warm 90 --out test-results/render-core-frame-terrain3d-time` | the terrain, its matrix (the `outcrop`), the details and their wind |
| `impostor3d` | `node tools/render-core-frame/run.mjs --project impostor3d` | the impostor's card and its crossfade |
| `static3d` | `node tools/render-core-frame/run.mjs --project static3d` | static blocks with HLOD (unchanged pictures expected: its tier does not fade) |

Each must end with exit 0, no WebGPU validation error and no "skin", "cluster" or "terrain" error line; the
READMEs' "what a report must show" sections are the judge of the pictures.

## 2. Everything else, since the cull is now on for every opaque mesh

`basic3d`, `cameras3d`, `crowds3d`, `graph3d`, `hairskineye3d`, `instances3d`, `lightmap3d`, `shadowplane3d`,
`shadows3d`, `straightalpha3d`, `vertexcolour3d`: the same two lines each. A row that read equal before wave 3
and differs now is a finding.

## 3. The worker, and the specs

```sh
npx playwright test tests/e2e/render-core-w12a.spec.ts tests/e2e/render-core-d8b.spec.ts tests/e2e/render-core-d8c.spec.ts tests/e2e/render-core-o1.spec.ts tests/e2e/render-core-device.spec.ts --trace off
```

`render-core-w12a` must print, a fixture, `[render-core-w12a] <fixture>: worker against page: …` with equal
draw calls and triangles, and must not print: `this World's core frame draws on the page instead`, `a new
worker takes its place`, `still has not taken a mesh, a texture, a cluster page or a buffer`, `the worker still
does not draw them`, `records did not reach`, `the device refused`, `has no memory to take a cluster mesh's
bytes`, or `the core frame does not draw … yet` where the page path does not print it too.

## 4. By eye, in the editor on the core's frame

- K30: a hashed cutout on a skinned or wind-bent mesh does not swim.
- K38: a terrain's shadow at a distance against the ground it falls on.
- K52: the cost of grass that casts (the second `terrain3d` run's frame time against the first's).
- The fade twins: the harness's tiers do not fade (`hlodFadeFrames` 0), so a static block's crossfade with its
  HLOD proxy is seen only in a play on a tier that fades: nothing pops at either end, and no hole mid-fade.
- K57, K60: a pop at a first fade or a hole after a refusal, if either is seen.
- FX26, FX27, FX30's editor checks, still owed from wave 2.

## What this run cannot print

The kernels' counters (instances the GPU culled, indirect draws, vertices skinned, terrain patches and tiles,
cluster instances and layers in shadow maps) are read by the host but are on no public key, so the harness
prints none of them (register K48). Until they are, a kernel that does nothing shows only as a wrong picture.
