/**
 * @internal The core frame's parts, registered (ADR 0834; `hooks.ts`): one line a task, added by the coordinator at
 * the task's merge. Each line fills a slot of `hooks.ts` with a source that imports the task's own module on demand,
 * so a part's code loads when a core frame's surface starts and never while `Graphics.renderCore.frame` is off.
 *
 * **Imported by `render/createRenderSurface.ts`, the one place a World's surface is chosen**, and by nothing else:
 * the surface (`CoreSurface.ts`) is the mechanism that calls whatever the slots hold, and this file is the engine's
 * choice of what they hold. A unit test of the surface or of one part fills the slots itself.
 *
 * Imports only `hooks.ts`.
 */
import { registerBuiltinDrawer, registerDraws, registerFrameStats, registerPresenter, registerRowWriter, registerWarmWait } from "./hooks";

registerRowWriter(() => import("./worldRows").then((m) => m.worldRows)); // F3
/**
 * The material resolvers (`materialResolvers.ts`), registered once, not once a surface, before the material rows first
 * ask: the first registered that claims a material draws it, so a task's line goes where its claim belongs.
 */
let resolvers: Promise<void> | undefined;
const materialResolvers = (): Promise<void> =>
  (resolvers ??= Promise.all([import("./materialResolvers"), import("./hairSkinEye")]).then(([port, hairSkinEye]) => {
    port.registerMaterialResolver(hairSkinEye.hairSkinEyeResolver); // D18′
  }));
// C15: fills the World's rows' material runs; after them, though no order is needed (`runMade` is synchronous)
registerRowWriter(() => materialResolvers().then(() => import("./materialRows")).then((m) => m.materialRows));
registerRowWriter(() => import("./graphShaders").then((m) => m.graphShaders)); // D6: brings the shader graphs' resolver while a surface draws; writes no row
registerRowWriter(() => import("./lightRows").then((m) => m.lightRows)); // F4
registerRowWriter(() => import("./virtualShadowRows").then((m) => m.virtualShadowRows)); // D8b2, D8b3
registerRowWriter(() => import("./decalRows").then((m) => m.decalRows)); // D15a
registerRowWriter(() => import("./environmentRows").then((m) => m.environmentRows)); // D13a
registerRowWriter(() => import("./probeRows").then((m) => m.probeRows)); // D13b: after the views' and the environment's
registerRowWriter(() => import("./planarRows").then((m) => m.planarRows)); // D13c: after the views', the environment's and the probes' (whose rows it adds its own to)
registerRowWriter(() => import("./fogRows").then((m) => m.fogRows)); // D12a
registerRowWriter(() => import("./occlusionRows").then((m) => m.occlusionRows)); // D11c
registerPresenter(() => import("./present").then((m) => m.presenter)); // D23
registerFrameStats(() => import("./frameStats").then((m) => m.frameStats)); // C9
registerWarmWait(() => import("./warmWait").then((m) => m.warmWait)); // C4b
registerDraws(() => import("./draws").then((m) => m.draws)); // F10
/**
 * The built-in drawers' core halves (`hooks.ts`, `registerBuiltinDrawer`; seam S0i), one line a drawer, added at its
 * task's merge: `registerBuiltinDrawer("skinning", () => import("./skinDrawer").then((m) => m.skinDrawer)); // D14`,
 * `registerBuiltinDrawer("terrain", () => import("./terrainRows").then((m) => m.terrainDrawer)); // D17a`. A drawer with
 * no line here is routed to the "cannot draw yet" table (`CoreRenderHost.ts`).
 *
 * The terrain's half is two lines (task D17a part 1): a drawer's feature only runs in the render features' sync, and
 * the terrain's capacities, patch count and patch list need a row writer's steps around `frame_begin`. Its details
 * (grass, scattered meshes) are the same drawer's (`terrainDetails.ts`, part 2), with no line of their own.
 */
registerBuiltinDrawer("terrain", () => import("./terrainRows").then((m) => m.terrainDrawer)); // D17a
registerBuiltinDrawer("skinning", () => import("./skinDrawer").then((m) => m.skinDrawer)); // D14
registerRowWriter(() => import("./terrainRows").then((m) => m.terrainRows)); // D17a
registerRowWriter(() => import("./distanceFieldRows").then((m) => m.distanceFieldRows)); // D8c1: after the terrains', which tell it of theirs; its rays' first reader is the line below
registerRowWriter(() => import("./manyLightRows").then((m) => m.manyLightRows)); // D8c2
registerRowWriter(() => import("./globalIlluminationRows").then((m) => m.globalIlluminationRows)); // D8c3: the lights' rows are written after every `prepare`, and read its flag
// The sky's half is two lines, as the terrain's: its records go behind the frame's settings, which a row writer writes.
registerBuiltinDrawer("sky", () => import("./skyRows").then((m) => m.skyDrawer)); // D12b
registerRowWriter(() => import("./skyRows").then((m) => m.skyRows)); // D12b
