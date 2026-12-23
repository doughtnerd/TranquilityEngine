// ADR 0785 §7's guard: a back-then-front draw (Babylon's `separateCullingPass`) issues both halves every frame, also
// where last frame's draws are played back without Babylon (`render/babylon/replayedDraws.ts`, ADR 0737). Babylon's
// mesh draws such a material twice (back faces, then front faces: `mesh.pure.js` 2254-2260); a recorded draw replays one
// bundle, so a draw that issued two must never be recorded.
//
// No WebGPU in Node: the null engine stands in, marked WebGPU, with the members the pass reads. What a draw's own state
// is (its kept values, readiness, view and stamp: `steadyMaterials.ts`, `steadyDraws.ts`, `viewValues.ts`,
// `drawStamps.ts`, each tested on its own) is mocked steady, so the only thing that decides a replay here is what the
// draw issued. The control, a one-sided transparent draw, is replayed from its third frame (a draw is recorded once its
// instances were last frame's too).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Each draw context's kept record: the same effect and material it was bound with, with a view. */
const kept = new Map<object, object>();
vi.mock("../render/babylon/steadyMaterials", () => ({
  keptDraw: (context: object) => kept.get(context),
  follow: () => undefined,
  useOwnValues: () => true,
}));
vi.mock("../render/babylon/steadyDraws", () => ({
  readyWith: () => 1,
  stillReady: () => true,
  feedInstances: () => true,
  thinVersion: () => 0,
}));
vi.mock("../render/babylon/viewValues", () => ({ viewHolds: () => true }));
vi.mock("../render/babylon/drawStamps", () => ({
  activePlugins: (material: { pluginManager?: { _activePlugins: unknown[] } }) => material.pluginManager?._activePlugins,
  stampsOf: () => ({}),
  restamp: (out: { material: number; shape: number; mesh: number; scene: number; world: number }) => {
    out.material = out.shape = out.mesh = out.scene = out.world = 1;
    return true;
  },
}));

// Imported after the mocks: it wraps Babylon's sorted draw when loaded.
await import("../render/babylon/replayedDraws");

type RenderSorted = (subMeshes: { data: SubMesh[]; length: number }, compare: null, camera: FreeCamera, transparent: boolean, disableDepthPrePass: boolean) => void;
const renderSorted = (RenderingGroup as unknown as { _RenderSorted: RenderSorted })._RenderSorted;

let engine: NullEngine;
let scene: Scene;
let camera: FreeCamera;
/** The bundles the pass played back, and the draws it issued. */
let bundles: object[];
let drawCalls: { current: number };

beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  camera = new FreeCamera("c", new Vector3(0, 0, -10), scene);
  bundles = [];
  drawCalls = { current: 0 };
  for (const [name, value] of [["isWebGPU", true], ["compatibilityMode", false], ["snapshotRendering", false]] as const) Object.defineProperty(engine, name, { get: () => value });
  Object.assign(engine, {
    _drawCalls: drawCalls,
    _currentDrawContext: undefined,
    _currentRenderTarget: null,
    _bundleList: { addBundle: (b: object) => bundles.push(b) },
    _reportDrawCall: () => drawCalls.current++,
    _cacheRenderPipeline: { indexBuffer: null, _vertexBuffers: {}, _overrideVertexBuffers: null, _mrtEnabledMask: 0, _writeMask: 15 },
  });
});

afterEach(() => {
  kept.clear();
  scene.dispose();
  engine.dispose();
});

/** A blended box drawn as Babylon's WebGPU engine would: each `_processRendering` one draw with its own bundle. */
function blended(name: string, backThenFront: boolean) {
  const mesh = CreateBox(name, {}, scene);
  const material = new PBRMaterial(`${name} material`, scene);
  material.alpha = 0.5;
  if (backThenFront) {
    // As `stampSurface` stamps it (`queues.ts`).
    material.separateCullingPass = true;
    material.backFaceCulling = false;
  }
  mesh.material = material;
  const subMesh = mesh.subMeshes[0]!;
  const effect = { name, dispose: () => undefined } as unknown as Effect;
  subMesh.setEffect(effect, { isDirty: false } as unknown as MaterialDefines);
  const context = { fastBundle: undefined as object | undefined, isDirty: () => false, dispose: () => undefined };
  const wrapper = subMesh._drawWrapper as unknown as { drawContext: object; materialContext: object };
  wrapper.drawContext = context;
  wrapper.materialContext = { isDirty: false, forceBindGroupCreation: false, updateId: 0 };
  kept.set(context, { effect, material, view: { version: 0 }, stamp: { material: 1, shape: 1, mesh: 1, scene: 1, world: 1 }, moved: false, uniforms: undefined, slot: -1 });
  /** Faces each draw culled (Babylon's `setState` before each half): back faces first, then front. */
  const halves: string[] = [];
  const own = mesh as unknown as { _processRendering(...a: unknown[]): void };
  own._processRendering = () => {
    const e = engine as unknown as { _currentDrawContext: object | undefined; _currentEffect: object };
    e._currentDrawContext = context;
    e._currentEffect = { _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: [] } } };
    context.fastBundle = {}; // a new bundle each draw Babylon makes
    halves.push(material.separateCullingPass && !material.backFaceCulling ? (halves.length % 2 === 0 ? "back" : "front") : "one");
    drawCalls.current++;
  };
  // Babylon's own `Mesh.render` runs up to the draws; binding and readiness aren't this test's (the null engine has no
  // compiled effect), so they are passed through.
  const m = mesh as unknown as Record<string, unknown>;
  m._bind = () => m;
  material.bindForSubMesh = () => undefined;
  material.isReadyForSubMesh = () => true;
  m._getEffectiveMaterial = () => material;
  return { mesh: mesh as Mesh, subMesh, halves };
}

/** One frame's transparent queue over `draws`: the draws Babylon issued, and the bundles played back. */
function frame(...draws: { subMesh: SubMesh }[]) {
  scene.incrementRenderId();
  const before = drawCalls.current;
  const played = bundles.length;
  renderSorted({ data: draws.map((d) => d.subMesh), length: draws.length }, null, camera, true, true);
  return { issued: drawCalls.current - before, replayed: bundles.length - played };
}

describe("back-then-front draws through replayed draws (ADR 0785 §7)", () => {
  it("a one-sided draw is played back from its third frame (the control)", () => {
    const one = blended("one", false);
    expect(frame(one)).toEqual({ issued: 1, replayed: 0 });
    expect(frame(one)).toEqual({ issued: 1, replayed: 0 });
    expect(frame(one)).toEqual({ issued: 1, replayed: 1 }); // the bundle, reported as a draw
    expect(one.halves).toEqual(["one", "one"]); // Babylon ran twice
  });

  it("a back-then-front draw issues both halves, back first, every frame: it is never played back as one", () => {
    const two = blended("two", true);
    for (let f = 0; f < 5; f++) {
      expect(frame(two)).toEqual({ issued: 2, replayed: 0 });
      expect(two.halves.slice(-2)).toEqual(["back", "front"]);
    }
  });

  it("beside a replayed draw, it still issues both halves", () => {
    const one = blended("one", false);
    const two = blended("two", true);
    frame(one, two);
    frame(one, two);
    expect(frame(one, two)).toEqual({ issued: 3, replayed: 1 });
    expect(two.halves).toEqual(["back", "front", "back", "front", "back", "front"]);
  });
});
