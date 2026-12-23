// ADR 0782 §4 "Babylon-path casters" (wave 5, T26) on a NullEngine: once a frame, the placed pages' slot table uploaded
// and each draw's slot viewport and page matrix set before Babylon's shadow-depth effect draws the caster; nothing made
// until a Babylon-path caster appears; a light of its own the scene doesn't list. The GPU side (the atlas pass and the
// merge) needs a browser: its WGSL is validated with naga, its placement planned and tested in `vsm/pageDraws.test.ts`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import type { VirtualShadows, VsmLocalFace, VsmMapsState, VsmSunLevel } from "../vsm/index";
import { PAGE_DRAWS } from "../vsm/pageDraws";
import { LOCAL_NEAR, localTexel, spotClip, SUN_ENTRIES } from "../vsm/pageMath";
import type { VsmPageCaster } from "./virtualShadowCasters";
import { VirtualShadowPageDraws } from "./virtualShadowPageDraws";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

function setup() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const writes: number[][] = [];
  let buffers = 0;
  const device = {
    createBuffer: ({ label }: { label: string }) => (buffers++, { label, destroy: () => {} }) as unknown as GpuBuffer,
    queue: { writeBuffer: (_b: unknown, _o: number, data: ArrayBuffer, offset: number, size: number) => void writes.push(Array.from(new Uint32Array(data, offset, size / 4))) },
  } as unknown as GpuDevice;
  const shadows = {
    lodBias: 0,
    // World space is light space: x, y across, z along; levels 2…15 around the origin, depth 0…100.
    sunLevel: (i: number, out: VsmSunLevel) => {
      if (i > 13) return false;
      Object.assign(out, { map: i, table: i * SUN_ENTRIES, level: 2 + i, originX: 0, originY: 0, depthNear: 0, depthFar: 100 });
      out.toLight.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      return true;
    },
    // Light 7: a spot at the origin along +x (60°, 40 m), map row 20.
    localFace: (light: number, face: number, out: VsmLocalFace) => {
      if (light !== 7 || face !== 0) return false;
      Object.assign(out, { map: 20, table: 500000, texel: localTexel(Math.PI / 3) });
      spotClip([0, 0, 0, 1, 0, 0, Math.PI / 3, 40], LOCAL_NEAR, out.toClip, 0);
      return true;
    },
  } as unknown as VirtualShadows;
  const pages: unknown[] = [];
  const feed = { pageCasters: [] as VsmPageCaster[], pageBoxes: new Float32Array(0), pageOwners: new Int32Array(1), pageBoxCount: 0 };
  const mapsState = { locals: [] as { id: number }[] as unknown as VsmMapsState["locals"], localCount: 0 };
  const owner = { shadows, raster: { setPageDraws: (p: unknown) => void pages.push(p) }, tier: VIRTUAL_SHADOW_TIERS.high, feed, mapsState };
  const draws = new VirtualShadowPageDraws(scene, device, owner);
  // What the draws set on the engine and the scene (public calls), logged.
  const log: string[] = [];
  const setViewport = engine.setViewport.bind(engine);
  engine.setViewport = (v: IViewportLike, w?: number, h?: number) => (log.push(`viewport ${v.x * 1536} ${v.y * 1536} ${v.width * 1536}`), setViewport(v, w, h));
  const setTransform = scene.setTransformMatrix.bind(scene);
  scene.setTransformMatrix = (view: Matrix, projection: Matrix) => (log.push(`page ${view.m[12]!.toFixed(3)} ${view.m[13]!.toFixed(3)}`), setTransform(view, projection));
  disposers.push(() => (draws.dispose(), scene.dispose(), engine.dispose()));
  return { engine, scene, draws, feed, writes, pages, log, mapsState, buffers: () => buffers };
}

const view = { eye: [0, 0.5, 0.5], footprint: 0.001, footprintBase: 0 };

describe("Babylon-path casters' page draws on Babylon (ADR 0782 §4, T26)", () => {
  it("makes nothing, and draws nothing, until a Babylon-path caster appears", () => {
    const { scene, draws, writes, log } = setup();
    const lights = scene.lights.length;
    draws.encode(view, 1);
    expect([writes.length, log.length, scene.lights.length]).toEqual([0, 0, lights]);
  });

  it("uploads the slot table and draws each caster into its pages' slots, a viewport and page matrix a slot, once a frame", () => {
    const { scene, draws, feed, writes, log } = setup();
    const mesh = CreateBox("tree", { size: 0.6 }, scene);
    mesh.position.set(10.5, 0.5, 0.5);
    feed.pageCasters.push({ mesh, subMeshes: mesh.subMeshes, box: new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]) });
    feed.pageBoxes = new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]);
    feed.pageBoxCount = 1;
    const lights = scene.lights.length;
    draws.encode(view, 1);
    // Two slots: level 6's page (10, 0), level 7's (5, 0).
    expect(writes).toHaveLength(1);
    expect(writes[0]!.slice(0, PAGE_DRAWS.HEADER + 4)).toEqual([2, 12, 0, 0, 4, 4 * SUN_ENTRIES + 10, 5, 5 * SUN_ENTRIES + 5]);
    // Slot 0 at texel (0, 0), slot 1 at (128, 0); each page's corner at the clip square's corner.
    expect(log.filter((l) => l.startsWith("viewport ") && !l.endsWith(" 1536"))).toEqual(["viewport 0 0 128", "viewport 128 0 128"]);
    const m = draws.plan.matrices;
    expect(log.filter((l) => l.startsWith("page"))).toContain(`page ${m[12]!.toFixed(3)} ${m[13]!.toFixed(3)}`);
    expect(log.filter((l) => l.startsWith("page"))).toContain(`page ${m[28]!.toFixed(3)} ${m[29]!.toFixed(3)}`);
    // Its light isn't the scene's: no material lights by it.
    expect(scene.lights.length).toBe(lights);
    const before = log.length;
    draws.encode(view, 1); // another view of the same frame: the same slots
    expect([writes.length, log.length]).toEqual([1, before]);
    draws.encode(view, 2);
    expect(writes).toHaveLength(2);
  });

  it("draws the casters into the frame's local lights' pages too, after the sun's, with perspective page matrices", () => {
    const { scene, draws, feed, writes, log, mapsState } = setup();
    const mesh = CreateBox("tree", { size: 0.6 }, scene);
    feed.pageCasters.push({ mesh, subMeshes: mesh.subMeshes, box: new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]) });
    feed.pageBoxes = new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]);
    feed.pageBoxCount = 1;
    mapsState.locals = [{ id: 7 }] as unknown as VsmMapsState["locals"];
    mapsState.localCount = 1;
    draws.encode(view, 1);
    const words = writes[0]!;
    const count = words[PAGE_DRAWS.COUNT]!;
    const maps = Array.from({ length: count }, (_, s) => words[PAGE_DRAWS.HEADER + s * 2]!);
    expect(maps.slice(0, 2)).toEqual([4, 5]);
    expect(maps.length).toBeGreaterThan(2);
    expect(new Set(maps.slice(2))).toEqual(new Set([20]));
    // A local slot's matrix projects: its w row isn't (0, 0, 0, 1).
    const m = draws.plan.matrices, s = 2;
    expect([m[s * 16 + 3], m[s * 16 + 15]]).not.toEqual([0, 1]);
    expect(log.filter((l) => l.startsWith("viewport ") && !l.endsWith(" 1536"))).toHaveLength(count);
  });

  it("uploads an empty table once its casters are gone, so the merge draws nothing", () => {
    const { scene, draws, feed, writes } = setup();
    const mesh = CreateBox("tree", { size: 0.6 }, scene);
    feed.pageCasters.push({ mesh, subMeshes: mesh.subMeshes, box: new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]) });
    feed.pageBoxes = new Float32Array([10.2, 0.2, 0.2, 10.8, 0.8, 0.8]);
    feed.pageBoxCount = 1;
    draws.encode(view, 1);
    feed.pageCasters.length = 0;
    feed.pageBoxCount = 0;
    draws.encode(view, 2);
    expect(writes.at(-1)!.slice(0, PAGE_DRAWS.HEADER)).toEqual([0, 12, 0, 0]);
  });
});
