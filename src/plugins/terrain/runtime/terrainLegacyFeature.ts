// TEMPORARY (ADR 0827 stage (a), task A6): the terrain feature on the Babylon host, until `hostBuiltins.ts` lists the
// `terrain` drawer. It runs the same drawer (`render/babylon/builtinTerrain.ts`) the host's `makeBuiltin("terrain", …)`
// builds, over the Babylon host as the feature was built before, so what is drawn is the same either way. `index.ts`
// registers this while `TERRAIN_ON_BUILTIN` is false; once the coordinator adds the loader line, it flips the switch and
// deletes this file (and its exemption in `pluginRenderFeatureImports.test.ts`). The only file of the plugin that names a backend.
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { babylonBuiltinOf, type BuiltinHost } from "../../../engine/render/babylon/builtinFacade";
import { make } from "../../../engine/render/babylon/builtinTerrain";
import { terrainOptions } from "./terrainFeature";

/** @internal Builds the feature from the renderer's shared services. */
export const createTerrainFeature: BabylonFeatureFactory = (host) => babylonBuiltinOf(make({ babylon: host } as BuiltinHost, terrainOptions()))!; // the maker reads no drawable table
