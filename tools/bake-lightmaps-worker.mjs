// A worker thread of `tools/bake-lightmaps.mjs`'s bake pool (ADR 0790): loads the engine's TypeScript through the same
// hooks as the command, then serves `bakePool.ts`'s tile protocol on its parent port with the committed wasm core.
import * as nodeModule from "node:module";
import { parentPort } from "node:worker_threads";

const hooks = new URL("../src/server/tsLoader.mjs", import.meta.url);
if (typeof nodeModule.registerHooks === "function") nodeModule.registerHooks(await import(hooks.href));
else nodeModule.register(hooks.href);

const src = (path) => import(new URL(`../src/${path}`, import.meta.url).href);
const { serveBakeTiles } = await src("plugins/lightmaps/editor/bakePool.ts");
const { loadLightbakeGlue } = await src("plugins/lightmaps/editor/bakeCore.ts");

// The port as `BakePort` reads it: Node's ports hand listeners the data, a Web port an event holding it.
serveBakeTiles(
  {
    postMessage: (message, transfer) => parentPort.postMessage(message, transfer),
    addEventListener: (type, listener) => {
      if (type === "message") parentPort.on("message", (data) => listener({ data }));
    },
  },
  loadLightbakeGlue,
);
