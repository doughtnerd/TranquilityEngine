// A worker of the browser editor's lightmap bake pool (ADR 0790, `bakePool.ts`): a module Worker that loads the wasm
// bake core and traces the tiles the page hands it. The wasm module is fetched beside its glue on first use.
import { loadLightbakeGlue } from "./bakeCore";
import { serveBakeTiles, type BakePort } from "./bakePool";

serveBakeTiles(self as unknown as BakePort, loadLightbakeGlue);
