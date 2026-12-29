# lodfade3d: the reference harness's fade fixture

A project for the reference harness (`tools/render-core-frame/`) that shows two crossfades held part-way, for ruling
**R157**: a model fading from one of its **mesh levels to another** (ADR 0542; impostor3d has the mesh and the card), and a
**streamed cell fading with the HLOD proxy** that stands for it (ADR 0786 §2.1; static3d has both whole), under one
cascaded sun casting PCF shadows on a plain ground. Every file here but this README and `scripts/HoldFades.ts` is made by
`node tools/render-core-frame/fixtures/lodfade3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lodfade3d --out test-results/lodfade3d-export
node tools/render-core-frame/run.mjs --project lodfade3d   # the rest from its entry in fixtures/index.mjs
```

The export makes what is not stored here: the partition's build (`scenes/main.partition/`) and the model's coarser level
(`models/knob.obj.meta.json`, `lod`).

## The scene

The camera stands 5.5 m up at z −13, looking along +Z, 15° down; +X is the screen's right.

| In front, left to right | Level | What it shows |
|---|---|---|
| `fine` | 0, forced | the model's own mesh, whole |
| `fading` | 1 to 0, held at 0.375 | level 0 in 6 of the dither's 16 thresholds, level 1 in the other 10; its shadow is level 1's |
| `coarse` | 1, forced | the coarser mesh, whole |

| Behind, left to right (cells of 6 m) | Drawn as | What it shows |
|---|---|---|
| cell `0,0,0` | the cell | a static block, whole |
| cell `0,1,0` | the cell and its proxy, held at a half | each in half of the thresholds |
| cell `0,2,0` | its proxy | an HLOD proxy, whole |

Each cell holds two boxes, one mirrored, and a ball; a proxy's ball is coarser than the cell's.

## What makes them fade, and stand still

The harness's own tiers set `lodCrossfade` off and `hlodFadeFrames` 0, so nothing fades on them. The fixture has a tier of
its own, `Fading` (project.json): the harness's shadow tier with `lodCrossfade` on and `hlodFadeFrames` 32. Its registry
entry names it, and every set runs on it. No setting holds a fade still, so `scripts/HoldFades.ts` does, through the
public API:

- **The cell.** A proxy's opacity steps by 1/32 a frame toward drawn or not. The script shrinks the `StreamingSource`'s
  range on one frame and restores it on the next, so the cell is let go and taken back in turn and the opacity steps
  between 15/32 and 16/32. On every even `Time.frameCount` it is a half, the proxy coming in. The kind
  (`kinds/lodfade3d.mjs`) takes every capture on an even frame. On the odd frames between, the two swap patterns.
- **The model.** The script forces the other level with a crossfade of 1e9 s, gives it one frame that is 0.375 of its
  duration, and stops it again. Both frames run this fade on real time (`Time.realtimeSinceStartup`: Babylon's by the
  visibility service's clock, the core's by the fade clock its surface writes, `FrameSettings.fade_time`, layout
  revision 14), so the frame's length is the real seconds since the frame before and the World stays paused:
  `Time.time` reads 0 in every capture. (Until revision 14 the core faded on `Time.time`, and the script ran the World
  for that one frame.)

The model is held after the cell, so its level reading 0 says both are held: that is what the kind waits for.

## What its report must show

- The kind's checks met on both arms: levels 0, 0 and 1, two cells active, two proxies drawn, no load failed.
- `scene held` and a noise floor near zero. If it is not, a capture was not on an even frame, or a fade was not held.
- `geometry` and `colour`, the three models and the first and last cells: as in static3d and impostor3d.
- **`fading`, the model:** the same pixels from the same level on both arms: Babylon has the same rule (0542 §4).
- **The fading cell differs, and the core is right (R154, R107).** The rule: every pixel is drawn by exactly one of the
  cell and its proxy. Babylon draws the cell whole under the dithered proxy (nothing of it reads the cell's share), so
  where the proxy's surface is behind the cell's it shows the cell, and the core shows the proxy. The two have nearly
  the same shape and colour: expect the difference on the ball and at edges, small and scattered in the dither's pattern.
- **No hole:** ground or sky seen through the core's cell in a dither pattern is a fault of the core's: both sides left
  out the same pixels. Check it in the core's depth.
- `shadows`: the fading cell's casters dither by the same rule on the core. A proxy casts only into cascades whose texel
  is at least its own, so look for a cascade that has half of the cell and nothing of the proxy: that is a finding.

`canvas.png` is not taken on a chosen frame, so its dither pattern may be either of the two.

## What its tests check

`lodfade3d.test.mjs`: the files are the script's; everything is in the frame at `scene` and `yaw15`; the project is on its
own tier, which the entry names; the model bakes to two mesh levels; the partition builds into three cells and three
proxies, and the source's range reaches them as the script needs. `src/engine/render/core/frame/harnessFixtures.test.ts`
runs the script and draws the scene on the null device: on an even frame both sides of each fade are listed with opposite
shares (−0.375 and 0.375; −0.5 and 0.5), and still are hundreds of frames later; on the harness's own tier nothing fades.

## Not verified without a GPU

The picture itself; that both arms' passes read the shares alike; and that Babylon's frame, whose fade clock no test here
runs, holds the model at the same 0.375. The hold takes one frame's real seconds as the script reads them and as the
surface reads them: a frame the surface did not draw between two of the script's (none is expected on the page; a core
in a worker skips one when its worker is behind) would hold the model further on than 0.375.
