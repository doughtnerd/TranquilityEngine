// ADR 0737: a played-back draw whose material's values alone changed (an animated sign's colour) keeps its commands, as
// Unity's SRP Batcher uploads only the values that changed: its material is bound again for the values to reach its
// buffers, and its bundle is played back without the rest of Babylon's draw. Anything more (the material's shape, or a
// bind that leaves the draw other buffers) goes through Babylon. And a pass draws only the part of Babylon's list that
// is in use, without copying it anew each time.
//
// No WebGPU in Node: the null engine stands in, marked WebGPU, with the members the pass reads. What a draw's own state
// is (kept values, readiness, view: `steadyMaterials.ts`, `steadyDraws.ts`, `viewValues.ts`, each tested on its own) is
// mocked steady; its stamps (`drawStamps.ts`, tested on its own) are the test's to change.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MycoMaterialPlugin } from "../render/babylon/mycoMaterialPlugin";

/** Each draw context's kept record. */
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
/** The versions every draw's stamps read now. */
const versions = { material: 1, shape: 1, mesh: 1, scene: 1, world: 1 };
vi.mock("../render/babylon/drawStamps", () => ({
  activePlugins: (material: { pluginManager?: { _activePlugins: unknown[] } }) => material.pluginManager?._activePlugins,
  stampsOf: () => ({}),
  restamp: (out: typeof versions) => {
    Object.assign(out, versions);
    return true;
  },
}));

await import("../render/babylon/replayedDraws");

type RenderSorted = (subMeshes: { data: SubMesh[]; length: number }, compare: null, camera: FreeCamera, transparent: boolean, disableDepthPrePass: boolean) => void;
const renderSorted = (RenderingGroup as unknown as { _RenderSorted: RenderSorted })._RenderSorted;

let engine: NullEngine;
let scene: Scene;
let camera: FreeCamera;
let bundles: object[];
let drawCalls: { current: number };

beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  camera = new FreeCamera("c", new Vector3(0, 0, -10), scene);
  bundles = [];
  drawCalls = { current: 0 };
  Object.assign(versions, { material: 1, shape: 1, mesh: 1, scene: 1, world: 1 });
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

/** An opaque box drawn as Babylon's WebGPU engine would: each draw Babylon makes is one bundle. */
function box(name: string) {
  const mesh = CreateBox(name, {}, scene);
  const material = new PBRMaterial(`${name} material`, scene);
  mesh.material = material;
  const subMesh = mesh.subMeshes[0]!;
  const effect = { name, dispose: () => undefined, getPipelineContext: () => null } as unknown as Effect;
  subMesh.setEffect(effect, { isDirty: false } as unknown as MaterialDefines);
  /** Whether the draw's buffers are other than its bundle's. */
  const state = { dirty: false, binds: 0, bindDirties: false, issued: 0 };
  const context = { fastBundle: undefined as object | undefined, isDirty: () => state.dirty, setBuffer: () => undefined, dispose: () => undefined };
  const wrapper = subMesh._drawWrapper as unknown as { drawContext: object; materialContext: object };
  wrapper.drawContext = context;
  wrapper.materialContext = { isDirty: false, forceBindGroupCreation: false, updateId: 0 };
  kept.set(context, { effect, material, view: { version: 0 }, stamp: versions, moved: false, uniforms: undefined, slot: -1 });
  const own = mesh as unknown as { _processRendering(...a: unknown[]): void };
  own._processRendering = () => {
    const e = engine as unknown as { _currentDrawContext: object | undefined; _currentEffect: object };
    e._currentDrawContext = context;
    e._currentEffect = { _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: [] } } };
    state.dirty = false;
    context.fastBundle = {};
    state.issued++;
    drawCalls.current++;
  };
  const m = mesh as unknown as Record<string, unknown>;
  m._bind = () => m;
  material.bindForSubMesh = () => {
    state.binds++;
    if (state.bindDirties) state.dirty = true;
  };
  material.isReadyForSubMesh = () => true;
  m._getEffectiveMaterial = () => material;
  return { subMesh, state };
}

/** One frame's opaque queue over the first `length` of `draws`: the bundles played back. */
function frame(draws: { subMesh: SubMesh }[], length = draws.length) {
  scene.incrementRenderId();
  const played = bundles.length;
  renderSorted({ data: draws.map((d) => d.subMesh), length }, null, camera, false, true);
  return bundles.length - played;
}

/** Draws until `draws` are played back. */
function settle(...draws: { subMesh: SubMesh }[]) {
  for (let i = 0; i < 3; i++) frame(draws);
}

describe("played-back draws whose material's values changed (ADR 0737)", () => {
  it("keep their bundle: the material alone is bound again, without Babylon's draw", () => {
    const sign = box("sign");
    settle(sign);
    const { issued, binds } = sign.state;
    expect(frame([sign])).toBe(1);
    expect(sign.state.binds).toBe(binds); // steady: nothing bound

    versions.material++; // a new colour
    expect(frame([sign])).toBe(1);
    expect(sign.state.binds).toBe(binds + 1);
    expect(sign.state.issued).toBe(issued);

    expect(frame([sign])).toBe(1); // steady again: nothing bound
    expect(sign.state.binds).toBe(binds + 1);
  });

  it("go through Babylon when the material's shape changed", () => {
    const sign = box("sign");
    settle(sign);
    const issued = sign.state.issued;
    versions.material++;
    versions.shape++;
    expect(frame([sign])).toBe(0);
    expect(sign.state.issued).toBe(issued + 1);
  });

  it("go through Babylon when the bind gave the draw other buffers", () => {
    const sign = box("sign");
    settle(sign);
    const issued = sign.state.issued;
    sign.state.bindDirties = true;
    versions.material++;
    expect(frame([sign])).toBe(0);
    expect(sign.state.issued).toBe(issued + 1);
  });
});

/** A plugin whose draws do more than write values: it counts the draws it is told of and says which kind each is. */
class Noting extends MycoMaterialPlugin {
  kind = 0;
  told: boolean[] = [];
  constructor(material: PBRMaterial) {
    super(material, "Noting", 300, {});
    this.register();
  }
  override getClassName(): string {
    return "Noting";
  }
  override keptDraw(_subMesh: SubMesh, _scene: Scene, _engine: unknown, playedBack: boolean): number {
    this.told.push(playedBack);
    return this.kind;
  }
}

describe("a material's plugins that note their draws (ADR 0821, gap 27)", () => {
  it("are told of each played-back draw, which is played back only as the kind it was recorded as", () => {
    const hair = box("hair");
    const plugin = new Noting(hair.subMesh.getMaterial() as PBRMaterial);
    settle(hair);
    const issued = hair.state.issued;
    plugin.told.length = 0;
    expect(frame([hair])).toBe(1);
    expect(plugin.told).toEqual([true]); // told, as a draw whose commands are recorded ones
    expect(hair.state.issued).toBe(issued);

    plugin.kind = 1; // the prepass didn't run this frame: the draw writes depth again
    expect(frame([hair])).toBe(0);
    expect(hair.state.issued).toBe(issued + 1); // Babylon draws it, with the state it needs now
    expect(frame([hair])).toBe(1); // and that draw is the one played back from then on
    expect(hair.state.issued).toBe(issued + 1);
  });

  it("leaves a material without such a plugin as it was", () => {
    const wall = box("wall");
    settle(wall);
    expect(frame([wall])).toBe(1);
  });
});

describe("a pass's list", () => {
  it("draws only the part of Babylon's array in use", () => {
    const a = box("a"), b = box("b"), c = box("c");
    for (let i = 0; i < 3; i++) frame([a, b, c], 2);
    expect([a.state.issued, b.state.issued, c.state.issued]).toEqual([2, 2, 0]);
    expect(frame([a, b, c], 2)).toBe(2);
    expect(frame([c, a, b], 1)).toBe(0);
    expect(c.state.issued).toBe(1);
  });
});
