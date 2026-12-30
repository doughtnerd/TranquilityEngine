# environmentexr3d: environment3d with its map in an .exr

The scene of [`environment3d`](../environment3d/README.md), whose README says what is in it, what its tests prove and
which differences from Babylon are by ruling (R158). Only the map's file differs: `env/room.exr` holds the texels of
`environment3d/env/room.hdr` as half floats, exactly. Every file here but this README is made by `node
tools/render-core-frame/fixtures/environment3d.mjs`.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/environmentexr3d --out test-results/environmentexr3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project environmentexr3d   # --sets colour, on the harness tier: its entry in fixtures/index.mjs
```

**What its report must show:** environment3d's rows again: each renderer's `canvas` equal to its own there.

The file is uncompressed scan lines. A zipped one is left out: Babylon's reader loads its unzip library from unpkg.com
when it meets one (`ExrLoaderGlobalConfiguration.FFLATEUrl`), and a harness run may not depend on the network.

**Not verified without a GPU:** as environment3d.
