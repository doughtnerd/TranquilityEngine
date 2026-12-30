# vertexcolour3d: the reference harness's vertex streams fixture

A project for the reference harness (`tools/render-core-frame/`, task D3′) of models whose meshes carry what a model
file can beside positions, normals and one UV set: vertex colours, tangents, a second UV set; and a cutout. They are
drawn with the models' own materials (the renderers name none), under one cascaded sun that casts, on a plain ground.
Every file here but this README is made by `node tools/render-core-frame/fixtures/vertexcolour3d.mjs`; change the
script and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the
script's, that the layout holds, and that the tangents are glTF's.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/vertexcolour3d --out test-results/vertexcolour3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project vertexcolour3d   # the rest from its entry in fixtures/index.mjs
```

## The scene

The camera, the sun, the ambient light and the empty environment are instances3d's. Every model is a ball 1 m across,
so it looks the same whichever way the import turns it, coloured round its middle (red, green, blue, yellow at its
quarters, blended) and white at its poles.

| Model | Streams beside position, normal, UV | Material | What it tests |
|---|---|---|---|
| `coloured` | COLOR_0, TEXCOORD_1 | white, rough 0.6 | the colours multiply the base colour |
| `tangents` | COLOR_0, TEXCOORD_1, TANGENT | a normal map of domes, repeated 4 × 2 | the domes stand out, lit from the sun's side, on the mirrored ball too |
| `cutout` | COLOR_0, TEXCOORD_1 | alphaMode MASK at 0.5, two-sided | round holes in the ball and in its shadow, its inside seen through them |

In front, `row-0` to `row-7` are eight renderers of `coloured`: one instanced draw, `row-6` of it mirrored. Behind,
each model stands alone (`<model>-plain`) and, further back, stretched on each axis and tipped (`<model>-stretched`)
and mirrored (`<model>-mirrored`).

## What a report should show

- **The colours.** A core frame that drops them draws every ball white or grey: the colour set differs by tens of
  levels over the balls, never by a few at their edges.
- **The cutout**, the same silhouettes and shadows as Babylon's: the geometry and the colour pass keep the same
  texels, or the colour pass leaves holes that show the background.
- **The `tangents` balls may differ slightly.** Babylon reads a static model's normal map in a frame made from the
  UVs' screen derivatives and ignores the file's tangents; the core reads it in the mesh's own frame once its rows send
  the tangents (`frame/worldRows.ts`). On this ball the two frames agree but for a facet's interpolation: differences
  belong at the domes' rims, a dome lit from the wrong side does not.

The second UV set is read by nothing of these materials: it is sent and bound (`Mesh.streams`), and a picture that
shows it (a stripe of the first set's repeats missing, a texture four times too large) is wrong.

## What is left out, and why

No hashed cutout (nothing outside temporal anti-aliasing asks for one before CM6), no object-space normal map (an HLOD
proxy's: static3d), no transparency, no post effects, no local lights.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
