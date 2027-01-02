// The World's rows on the core frame's path (ADR 0834, task F3), through the surface over the core's null-device build:
// a World with mesh renderers, two cameras and no LOD group plans with the rows this test's oracle expects, a steady
// frame writes nothing, a moved node writes its rows' matrices alone, a destroyed renderer's rows are released, and a
// World claimed again starts clean. The oracle is written here from the engine's components, not from the writer.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { fnv1aUtf16 } from "../../../core/hash";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel, meshesIfLoaded } from "../../../scene/models";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import {
  BATCH_FLAGS,
  DRAWABLE,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  DRAWABLE_FLAGS,
  GEOMETRY_TARGETS,
  PASS,
  PASS_KIND_GEOMETRY,
  TABLE_BATCH,
  TABLE_DRAWABLE,
  TABLE_MATERIAL,
  TABLE_MESH,
  TABLE_SUBMESH,
  VIEW,
  VIEW_FLAGS,
  BATCH,
  MESH,
} from "../abi";
import { meshBounds } from "../../visibility/bounds";
import type { CoreHost, PlanResult } from "../CoreHost";
import { NO_VIS_SLOT } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { coreVisibility } from "./visibilityAnswer";
import "./parts";

/** Just enough DOM for a surface in Node (as `coreFrameWorld.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let host: CoreHost | null = null;
let summary: PlanResult | null = null;
let unregister: (() => void)[] = [];
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "red.material.json": { format: "myco.material@1", shader: "lit", color: "#ff0000", metalness: 0.25 } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // The F3 writer is the engine's registration (`parts.ts`, imported above as the engine imports it); this one keeps
  // its context's host, and the one after it the summary.
  unregister = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
    registerRowWriter(() => (): RowWriter => ({ sync() {}, apply: (s) => void (summary = s) })),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  summary = null;
  for (const off of unregister) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/** Live rows of a table, as the core counts them. */
const live = (table: number): number => host!.diagnostics().rowsLive[table]!;

/** The drawable row index of a renderer's first row: found by its owner column (the writer's handles are its own). */
function rowOf(r: MeshRenderer): number {
  const t = host!.table(DRAWABLE);
  for (let row = 1; row < t.owner.length; row++) if (t.owner[row] === r.node.entity && t.flags[row]! & DRAWABLE_FLAGS.LIVE) return row;
  return 0;
}

/**
 * The scene: camera "wide" (perspective, depth 1, at z −10 looking +Z, every layer but 3) and camera "map"
 * (orthographic, depth 0, the left half of the canvas, every layer); cubes "a" and "b" (one material, shared), a
 * sphere "c" on layer 3 with a material of its own, and cube "behind" behind both cameras.
 */
function scene(): { wide: Camera; map: Camera; a: MeshRenderer; b: MeshRenderer; c: MeshRenderer; behind: MeshRenderer } {
  const camera = (name: string, values: Record<string, unknown>, z: number): Camera => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    return node.addBehavior(Camera, values as never) as Camera;
  };
  const wide = camera("wide", { projection: "perspective", fieldOfView: 60, depth: 1, cullingMask: ~(1 << 3), near: 0.1, far: 100 }, -10);
  const map = camera("map", { projection: "orthographic", orthographicSize: 20, depth: 0, viewportSize: { x: 0.5, y: 1 }, near: 0.1, far: 100 }, -10);
  const renderer = (name: string, mesh: string, x: number, z: number, values: Record<string, unknown> = {}): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, z);
    return node.addBehavior(MeshRenderer, { mesh, ...values } as never) as MeshRenderer;
  };
  const a = renderer("a", "builtin:cube", -2, 0);
  const b = renderer("b", "builtin:cube", 2, 0);
  const c = renderer("c", "builtin:sphere", 0, 0, { material: "red.material.json" });
  c.node.layer = 3;
  const behind = renderer("behind", "builtin:cube", 0, -30);
  return { wide, map, a, b, c, behind };
}

describe("the World's rows on the core frame (task F3)", () => {
  it("plans a World with mesh renderers, two cameras and no LOD group with the rows the oracle expects", async () => {
    const world = World.require();
    const { wide, map, a, b, c, behind } = scene();
    const s = await start(world);
    await frames(s, world, 2);
    expect(host).not.toBeNull();

    // Rows: a drawable a renderer; one mesh row each for the cube and the sphere, with a submesh a geometry group;
    // batches: the cubes share one (same mesh, same material run, same switches), the sphere its own; material runs:
    // the default slot as the cubes resolve it, and the sphere's "red" (a mesh with no surfaces has one slot).
    const cube = meshesIfLoaded("builtin:cube")![0]!, sphere = meshesIfLoaded("builtin:sphere")![0]!;
    expect(live(TABLE_DRAWABLE)).toBe(4);
    expect(live(TABLE_MESH)).toBe(2);
    expect(live(TABLE_SUBMESH)).toBe(Math.max(1, cube.data.groups.length) + Math.max(1, sphere.data.groups.length));
    expect(live(TABLE_BATCH)).toBe(2);
    expect(live(TABLE_MATERIAL)).toBe(2);

    // Each drawable: live, visible, occludable, casting and receiving; its layer's bit; no visibility slot; no LOD
    // group; every level naming its one batch; one material row; placed at its node.
    const d = host!.table(DRAWABLE), batches = host!.table(BATCH);
    const expectedFlags = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.OCCLUDABLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.RECEIVE_SHADOW;
    for (const [r, layer, x, z] of [[a, 0, -2, 0], [b, 0, 2, 0], [c, 3, 0, 0], [behind, 0, 0, -30]] as const) {
      const row = rowOf(r);
      expect(row).toBeGreaterThan(0);
      expect(d.flags[row]).toBe(expectedFlags);
      expect(d.layerMask[row]).toBe((1 << layer) >>> 0);
      expect(d.visSlot[row]).toBe(NO_VIS_SLOT);
      expect(d.lodGroup[row]).toBe(0);
      const levels = Array.from(d.levelBatch.subarray(row * 8, row * 8 + 8));
      expect(new Set(levels).size).toBe(1);
      expect(levels[0]).toBeGreaterThan(0);
      expect(batches.flags[levels[0]!]! & (BATCH_FLAGS.LIVE | BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW | BATCH_FLAGS.GPU_CULLED)).toBe(BATCH_FLAGS.LIVE | BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW | BATCH_FLAGS.GPU_CULLED);
      expect(d.matCount[row]).toBe(1);
      expect([d.world[row * 16 + 12], d.world[row * 16 + 13], d.world[row * 16 + 14]]).toEqual([x, 0, z]);
    }
    // The material rows a drawable names hold their material's surface (the material writer, C15, fills the rows the
    // World's rows make): the sphere's "red" file, and the cubes' default surface (white, dielectric).
    const mat = host!.table(MATERIAL);
    const red = d.matFirst[rowOf(c)]!, plain = d.matFirst[rowOf(a)]!;
    expect(Array.from(mat.baseColor.subarray(red * 4, red * 4 + 4))).toEqual([1, 0, 0, 1]);
    expect(mat.metallic[red]).toBeCloseTo(0.25, 6);
    expect(Array.from(mat.baseColor.subarray(plain * 4, plain * 4 + 4))).toEqual([1, 1, 1, 1]);
    expect(mat.metallic[plain]).toBe(0);
    expect(d.levelBatch[rowOf(a) * 8]).toBe(d.levelBatch[rowOf(b) * 8]);
    expect(d.levelBatch[rowOf(a) * 8]).not.toBe(d.levelBatch[rowOf(c) * 8]);

    // Views: the two canvas cameras in camera order (depth 0 first), revision 8's columns, a geometry pass each.
    // The lists of the two geometry passes (the list builder under the core frame): a range a batch a pass.
    // "map" sees every layer: the cubes' batch (a, b, behind) and the sphere's (c): 2 ranges, 4 instances.
    // "wide" leaves layer 3 out: the cubes' batch alone: 1 range, 3 instances.
    // `behind` is listed in both though neither camera sees it: the lists follow a view's layers and its `hidden`
    // inputs, and nothing feeds the cull's answer into those yet (wave 3, with the geometry pass).
    expect([summary!.rangeCount, summary!.instanceCount]).toEqual([3, 7]);
    expect([summary!.viewCount, summary!.passCount]).toEqual([2, 2]);
    const v = host!.table(VIEW), p = host!.table(PASS);
    // Nodes made at run time have no id: a camera's key is its entity's, so the two never share one.
    expect([map.gameObject.id, wide.gameObject.id]).toEqual(["", ""]);
    expect([v.keyHash[0], v.keyHash[1]]).toEqual([fnv1aUtf16(`#${map.gameObject.entity}/camera`), fnv1aUtf16(`#${wide.gameObject.entity}/camera`)]);
    expect(v.flags[0]! & VIEW_FLAGS.MAIN).toBe(VIEW_FLAGS.MAIN);
    expect(v.flags[0]! & VIEW_FLAGS.ORTHOGRAPHIC).toBe(VIEW_FLAGS.ORTHOGRAPHIC);
    expect([v.width[0], v.height[0], v.width[1], v.height[1]]).toEqual([400, 450, 800, 450]);
    const targets = GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.NORMAL | GEOMETRY_TARGETS.VELOCITY | GEOMETRY_TARGETS.REFLECTIVITY | GEOMETRY_TARGETS.ALBEDO;
    expect([v.geometryTargets[0], v.geometryTargets[1]]).toEqual([targets, targets]);
    // The view writer names no surface (0); the presenter (D23, registered with the engine's parts) stamps the
    // surface's present handle into each canvas camera's row after the plan.
    expect(v.presentSurface[0]).toBeGreaterThan(0);
    expect(v.presentSurface[1]).toBe(v.presentSurface[0]);
    expect(Array.from(v.viewport.subarray(0, 4))).toEqual([0, 0, 1, 1]);
    // A still camera has no motion: its previous view-projection is this frame's, but for where each frame moves the
    // picture within its pixels (the tier's TAA; an orthographic camera's is not moved).
    const still = (clip: Float32Array, jitter: Float32Array, row: number): number[] =>
      Array.from(clip.subarray(row * 16, row * 16 + 16), (value, i) => (i % 4 < 2 ? value - jitter[row * 2 + (i % 4)]! * clip[row * 16 + (i - (i % 4)) + 3]! : value));
    still(v.prevViewProjection, v.prevJitter, 1).forEach((value, i) => expect(value).toBeCloseTo(still(v.viewProjection, v.jitter, 1)[i]!, 5));
    expect(Array.from(v.prevViewProjection.subarray(0, 16))).toEqual(Array.from(v.viewProjection.subarray(0, 16)));
    for (const [row, camera] of [[0, map], [1, wide]] as const) {
      const mask = camera.cullingMask >>> 0;
      expect([p.kind[row], p.view[row], p.layerMaskLo[row], p.layerMaskHi[row], p.keyHash[row], p.loadMask[row]]).toEqual([PASS_KIND_GEOMETRY, row, mask & 0xffff, mask >>> 16, v.keyHash[row], 0]);
    }
  });

  it("draws each of two cameras on one node as its own view, whose key stays its own (H4)", async () => {
    const world = World.require();
    const node = GameObject.create("eyes"), plain = GameObject.create("eye");
    const first = node.addBehavior(Camera, { cullingMask: 1, depth: 0 } as never) as Camera;
    node.addBehavior(Camera, { cullingMask: 2, depth: 1 } as never);
    plain.addBehavior(Camera, { cullingMask: 4, depth: 2 } as never);
    GameObject.create("cube").addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    const s = await start(world);
    await frames(s, world, 2);
    const viewKeys = (n: number): number[] => Array.from(host!.table(VIEW).keyHash.subarray(0, n));
    const masks = (n: number): number[] => Array.from(host!.table(PASS).layerMaskLo.subarray(0, n));
    const keys = viewKeys(3);
    expect(new Set(keys).size).toBe(3);
    expect(masks(3)).toEqual([1, 2, 4]); // rows by depth
    expect(Array.from(host!.table(PASS).keyHash.subarray(0, 3))).toEqual(keys);
    // the first one off: the second keeps the key its history is under
    first.enabled = false;
    await frames(s, world, 2);
    expect(viewKeys(2)).toEqual([keys[1], keys[2]]);
    expect(masks(2)).toEqual([2, 4]);
  });

  it("answers what the core's cull kept, for scripts (the visibility answer)", async () => {
    const world = World.require();
    const { a, c, behind } = scene();
    const s = await start(world);
    await frames(s, world, 2);
    const answer = coreVisibility(world);
    expect(answer).not.toBeNull();
    // Row 0 is the map (every layer, orthographic, 40 units tall); row 1 the wide camera (not layer 3).
    expect(answer!.rendererVisible(a)).toBe(true); // the main view: the map
    expect(answer!.rendererVisible(a, 1)).toBe(true);
    expect(answer!.rendererVisible(c, 0)).toBe(true);
    expect(answer!.rendererVisible(c, 1)).toBe(false); // layer 3 is not the wide camera's
    expect(answer!.rendererVisible(behind, 1)).toBe(false); // behind it
    expect(answer!.rendererVisible(a, 5)).toBeNull(); // no such view
  });

  it("writes nothing on a steady frame, and only the matrices of a moved node", async () => {
    const world = World.require();
    const { a } = scene();
    const s = await start(world);
    await frames(s, world, 3);
    const h = host!;
    const spies: MockInstance[] = [];
    for (const o of [h.drawables, h.meshes, h.transforms] as unknown as Record<string, unknown>[]) {
      for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(o))) {
        if (name === "constructor" || typeof o[name] !== "function" || name === "rowOf" || name === "takeStale" || name === "bind" || name === "close" || name === "setOrigin") continue; // the host's own calls each frame
        spies.push((vi.spyOn(o as never, name as never) as unknown as MockInstance).mockName(name));
      }
    }
    const alloc = vi.spyOn(h, "alloc"), free = vi.spyOn(h, "free"), meshAlloc = vi.spyOn(h, "meshAlloc");
    const calls = (): number => spies.reduce((n, spy) => n + spy.mock.calls.length, 0) + alloc.mock.calls.length + free.mock.calls.length + meshAlloc.mock.calls.length;
    await frames(s, world, 5);
    expect(calls()).toBe(0);

    a.node.transform!.position.set(-3, 1, 0);
    const writeWorld = vi.mocked(h.transforms.writeWorld);
    writeWorld.mockClear();
    const before = calls();
    await frames(s, world, 1);
    expect(writeWorld.mock.calls.length).toBe(1); // a's one model mesh
    // Nothing else: what was called is the matrix write and what it calls of the writers to store it.
    const called = spies.filter((spy) => spy.mock.calls.length > 0).map((spy) => spy.getMockName());
    // (`Transforms.writeWorld` puts the matrix origin-relative and stores it with `MeshWriter.setWorld`.)
    expect(called.sort()).toEqual(["put", "setWorld", "writeWorld"]);
    expect(calls() - before).toBe(3);
    expect(alloc.mock.calls.length + free.mock.calls.length + meshAlloc.mock.calls.length).toBe(0);
    const row = rowOf(a), d = h.table(DRAWABLE);
    expect([d.world[row * 16 + 12], d.world[row * 16 + 13], d.world[row * 16 + 14]]).toEqual([-3, 1, 0]);
  });

  it("releases a destroyed renderer's rows, and the shared rows only with their last user", async () => {
    const world = World.require();
    const { a, b, c } = scene();
    const s = await start(world);
    await frames(s, world, 2);
    expect(live(TABLE_DRAWABLE)).toBe(4);

    s.release(a); // one of the two cubes: its drawable goes, the cubes' batch and mesh stay
    GameObject.destroy(a.node);
    await frames(s, world, 2);
    expect(live(TABLE_DRAWABLE)).toBe(3);
    expect(rowOf(a)).toBe(0);
    expect([live(TABLE_MESH), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual([2, 2, 2]);

    s.release(c); // the sphere, the last user of its mesh, batch and material run
    GameObject.destroy(c.node);
    await frames(s, world, 2);
    expect([live(TABLE_DRAWABLE), live(TABLE_MESH), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual([2, 1, 1, 1]);
    expect(rowOf(b)).toBeGreaterThan(0);
  });

  it("bounds a renderer whose mesh took a freed mesh row by its mesh's box, not as a point (K50)", async () => {
    const world = World.require();
    const { c } = scene();
    const s = await start(world);
    await frames(s, world, 2);
    // The sphere's renderer draws one mesh after another: each time the mesh it drew, whose last user it was, gives its
    // row back. The host hands out the handles it pooled before the rows the core gives back (`Handles.ts`: 256 a
    // table), so past those a mesh takes a row another had, a generation on.
    c.node.transform!.position.set(4, 1, 2);
    const names = ["builtin:cylinder", "builtin:capsule", "builtin:plane", "builtin:quad"];
    let reused = 0;
    for (let i = 0; i < 270; i++) {
      const name = names[i % names.length]!;
      c.mesh = name;
      await frames(s, world, 2);
      const row = rowOf(c);
      expect(row).toBeGreaterThan(0);
      expect(live(TABLE_MESH)).toBe(2);
      const meshRow = host!.table(DRAWABLE).mesh[row]! & 0x3fffff, generation = host!.table(MESH).gen[meshRow]!;
      if (generation > 0) reused++;
      const local = meshBounds(meshesIfLoaded(name)![0]!);
      const box = Array.from(host!.table(DRAWABLE).worldBounds.subarray(row * 8, row * 8 + 8)).filter((_, k) => k % 4 !== 3);
      const want = [local[0]! + 4, local[1]! + 1, local[2]! + 2, local[3]! + 4, local[4]! + 1, local[5]! + 2];
      expect(local[3]! - local[0]!).toBeGreaterThan(0.5);
      for (let k = 0; k < 6; k++) expect(box[k], `${name} (generation ${generation}) bound ${k}`).toBeCloseTo(want[k]!, 4);
      // and the batch that draws it names the mesh the core holds the bytes of: the handle, its generation included
      const batch = host!.table(DRAWABLE).levelBatch[row * 8]!;
      expect(host!.table(BATCH).mesh[batch]! >>> 22, `${name} batch`).toBe(generation);
    }
    // (the case this test is for: a mesh in a row that was another mesh's)
    expect(reused).toBeGreaterThan(0);
  });

  it("gives a renderer that refuses decals a batch of its own over the same material row, at once when it is switched (K76)", async () => {
    const world = World.require();
    const { a, b } = scene();
    b.receiveDecals = false;
    const s = await start(world);
    await frames(s, world, 2);
    const batch = (r: MeshRenderer): number => host!.table(DRAWABLE).levelBatch[rowOf(r) * 8]!;
    const refuses = (r: MeshRenderer): boolean => (host!.table(BATCH).flags[batch(r)]! & BATCH_FLAGS.REFUSES_DECALS) !== 0;
    expect([refuses(a), refuses(b)]).toEqual([false, true]);
    expect(batch(a)).not.toBe(batch(b));
    const d = host!.table(DRAWABLE);
    expect(d.matFirst[rowOf(b)]).toBe(d.matFirst[rowOf(a)]);
    b.receiveDecals = true;
    a.receiveDecals = false;
    await frames(s, world, 2);
    expect([refuses(a), refuses(b)]).toEqual([true, false]);
    a.receiveDecals = true;
    await frames(s, world, 3);
    expect(batch(a)).toBe(batch(b));
  });

  it("gives a renderer's overridden slot a material row of its own, keyed by the material port's slot key", async () => {
    const world = World.require();
    const { a, b } = scene();
    a.material = b.material = "red.material.json";
    const s = await start(world);
    await frames(s, world, 2);
    let d = host!.table(DRAWABLE);
    expect(d.matFirst[rowOf(a)]).toBeGreaterThan(0);
    expect(d.matFirst[rowOf(a)]).toBe(d.matFirst[rowOf(b)]); // one asset, unchanged: one shared row

    b.setMaterialProperty("color", [0, 0, 1, 1]);
    await frames(s, world, 2);
    d = host!.table(DRAWABLE); // views taken after the frames (a table may have grown)
    const mat = host!.table(MATERIAL);
    const ra = d.matFirst[rowOf(a)]!, rb = d.matFirst[rowOf(b)]!;
    expect(rb).not.toBe(ra);
    expect(Array.from(mat.baseColor.subarray(ra * 4, ra * 4 + 3))).toEqual([1, 0, 0]);
    expect(Array.from(mat.baseColor.subarray(rb * 4, rb * 4 + 3))).toEqual([0, 0, 1]);
  });

  describe("a material asset's surface, where a path overrides the model's", () => {
    /** An embedded glTF of one triangle drawn with `material` (glTF's own material object), as a data URL. */
    const triangle = (material: Record<string, unknown>): string => {
      const bin = new Uint8Array(36 + 8);
      bin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), 0);
      bin.set(new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), 36);
      const json = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: "Tri", mesh: 0 }],
        meshes: [{ name: "Tri", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
        materials: [material],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 6 },
        ],
        buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`, byteLength: bin.length }],
      };
      return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
    };

    let files: Record<string, unknown>;
    beforeEach(() => {
      files = {
        "fade.material.json": { format: "myco.material@1", color: "#ffffff80" }, // "auto", alpha 0.5: blends
        "solid.material.json": { format: "myco.material@1", color: "#00ff00" },
        "cut.material.json": { format: "myco.material@1", alphaMode: "cutout", alphaCutoff: 0.3, doubleSided: true },
        "glass.gltf": triangle({ name: "Glass", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.5] }, alphaMode: "BLEND" }),
      };
      Assets.addSource(Assets.fromObject(files));
    });

    /** What renderer `r`'s first row draws with: its material row's draw columns and alpha, and its batch's flags. */
    function drawn(r: MeshRenderer): { kind: number; flags: number; cutoff: number; alpha: number; batchFlags: number } {
      const d = host!.table(DRAWABLE), mat = host!.table(MATERIAL), row = rowOf(r);
      expect(row).toBeGreaterThan(0);
      const m = d.matFirst[row]!;
      return { kind: mat.surface[m]!, flags: mat.flags[m]!, cutoff: mat.alphaCutoff[m]!, alpha: mat.baseColor[m * 4 + 3]!, batchFlags: host!.table(BATCH).flags[d.levelBatch[row * 8]!]! };
    }

    const renderer = (mesh: string, material = ""): MeshRenderer => GameObject.create(mesh).addBehavior(MeshRenderer, { mesh, material } as never) as MeshRenderer;

    async function startWith(world: World): Promise<CoreSurface> {
      GameObject.create("cam").addBehavior(Camera, { projection: "perspective" } as never);
      const s = await start(world);
      await loadModel("glass.gltf");
      await frames(s, world, 4);
      return s;
    }

    it("a blending asset on an opaque surface is a blended row, at the asset's alpha, in a blended batch", async () => {
      const world = World.require();
      const r = renderer("builtin:cube", "fade.material.json");
      await startWith(world);
      const got = drawn(r);
      expect(got.kind).toBe(MATERIAL_SURFACE_TRANSPARENT);
      expect(got.flags & MATERIAL_FLAGS.CASTS).toBe(0); // a blended surface without a depth prepass casts nothing
      expect(got.alpha).toBeCloseTo(0x80 / 255, 6);
      expect(got.batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(0);
    });

    it("an opaque asset on a blending surface is an opaque casting row in a GPU-culled batch", async () => {
      const world = World.require();
      const own = renderer("glass.gltf");
      const r = renderer("glass.gltf", "solid.material.json");
      await startWith(world);
      // The glTF's own surface blends (the oracle that the model surface is blending).
      expect(drawn(own).kind).toBe(MATERIAL_SURFACE_TRANSPARENT);
      const got = drawn(r);
      expect(got.kind).toBe(MATERIAL_SURFACE_OPAQUE);
      expect(got.flags & MATERIAL_FLAGS.CASTS).toBe(MATERIAL_FLAGS.CASTS);
      expect(got.alpha).toBe(1);
      expect(got.batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(BATCH_FLAGS.GPU_CULLED);
    });

    it("a cutout asset gives its cutoff and double-sidedness", async () => {
      const world = World.require();
      const r = renderer("builtin:cube", "cut.material.json");
      await startWith(world);
      const got = drawn(r);
      expect(got.kind).toBe(MATERIAL_SURFACE_CUTOUT);
      expect(got.cutoff).toBeCloseTo(0.3, 6);
      expect(got.flags & (MATERIAL_FLAGS.CASTS | MATERIAL_FLAGS.DOUBLE_SIDED)).toBe(MATERIAL_FLAGS.CASTS | MATERIAL_FLAGS.DOUBLE_SIDED);
      expect(got.batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(BATCH_FLAGS.GPU_CULLED);
    });

    it("a hot reload that changes the asset's kind changes the row's and the batch's, and leaks no row", async () => {
      const world = World.require();
      const r = renderer("builtin:cube", "solid.material.json");
      const s = await startWith(world);
      expect(drawn(r).kind).toBe(MATERIAL_SURFACE_OPAQUE);
      const rows = [live(TABLE_MATERIAL), live(TABLE_BATCH)];

      files["solid.material.json"] = { format: "myco.material@1", color: "#00ff0080" };
      Assets.notifyChanged("solid.material.json");
      await frames(s, world, 3);
      let got = drawn(r);
      expect(got.kind).toBe(MATERIAL_SURFACE_TRANSPARENT);
      expect(got.alpha).toBeCloseTo(0x80 / 255, 6);
      expect(got.batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(0);
      expect([live(TABLE_MATERIAL), live(TABLE_BATCH)]).toEqual(rows);

      files["solid.material.json"] = { format: "myco.material@1", color: "#00ff00" };
      Assets.notifyChanged("solid.material.json");
      await frames(s, world, 3);
      got = drawn(r);
      expect(got.kind).toBe(MATERIAL_SURFACE_OPAQUE);
      expect(got.batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(BATCH_FLAGS.GPU_CULLED);
      expect([live(TABLE_MATERIAL), live(TABLE_BATCH)]).toEqual(rows);
    });

    it("a model whose file changes is loaded again and drawn, though nothing else asks for it (Q10)", async () => {
      const world = World.require();
      const whole = renderer("glass.gltf"), part = renderer("glass.gltf#Tri"), late = renderer("later.gltf");
      const s = await startWith(world);
      expect([drawn(whole).kind, drawn(part).kind, rowOf(late)]).toEqual([MATERIAL_SURFACE_TRANSPARENT, MATERIAL_SURFACE_TRANSPARENT, 0]);
      const rows = [live(TABLE_DRAWABLE), live(TABLE_MATERIAL), live(TABLE_BATCH), live(TABLE_MESH)];
      const solid = triangle({ name: "Glass", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } });
      files["glass.gltf"] = solid;
      Assets.notifyChanged("glass.gltf");
      for (let i = 0; i < 100 && (rowOf(whole) === 0 || drawn(whole).kind !== MATERIAL_SURFACE_OPAQUE); i++) await frames(s, world);
      await frames(s, world, 2);
      expect([drawn(whole).kind, drawn(part).kind]).toEqual([MATERIAL_SURFACE_OPAQUE, MATERIAL_SURFACE_OPAQUE]);
      expect([live(TABLE_DRAWABLE), live(TABLE_MATERIAL), live(TABLE_BATCH), live(TABLE_MESH)]).toEqual(rows);
      // a file that was not there likewise
      files["later.gltf"] = solid;
      Assets.notifyChanged("later.gltf");
      for (let i = 0; i < 100 && rowOf(late) === 0; i++) await frames(s, world);
      expect(rowOf(late)).not.toBe(0);
    });

    it("writes no renderer again while other models load: of a model, of one mesh of it, of one that failed (Q14)", async () => {
      files["bad.gltf"] = "data:model/gltf+json;base64,e30=x";
      const world = World.require();
      for (const mesh of ["glass.gltf", "glass.gltf#Tri", "glass.gltf#Tri#model", "glass.gltf#Gone", "bad.gltf", "none.gltf"]) renderer(mesh);
      const s = await startWith(world);
      await expect(loadModel("bad.gltf")).rejects.toThrow();
      await frames(s, world, 4);
      const spies = [vi.spyOn(host!.drawables, "setLevels"), vi.spyOn(host!.drawables, "setMaterials"), vi.spyOn(host!, "alloc"), vi.spyOn(host!, "free")];
      for (const name of ["one.gltf", "two.gltf"]) {
        files[name] = files["glass.gltf"];
        Assets.notifyChanged(name);
        await loadModel(name);
        await frames(s, world, 2);
      }
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
    });

    it("an asset that arrives late gives its kind once it is there (the default material's until then)", async () => {
      const world = World.require();
      const r = renderer("builtin:cube", "late.material.json");
      const s = await startWith(world);
      expect(drawn(r).kind).toBe(MATERIAL_SURFACE_OPAQUE);
      files["late.material.json"] = { format: "myco.material@1", color: "#ffffff80" };
      Assets.notifyChanged("late.material.json");
      await frames(s, world, 3);
      expect(drawn(r).kind).toBe(MATERIAL_SURFACE_TRANSPARENT);
      expect(drawn(r).batchFlags & BATCH_FLAGS.GPU_CULLED).toBe(0);
    });
  });

  it("starts clean for a World claimed again", async () => {
    const first = World.require();
    scene();
    const s = await start(first);
    await frames(s, first, 2);
    expect(live(TABLE_DRAWABLE)).toBe(4);

    s.releaseWorld();
    const second = new World("runtime", {}, { name: "second" });
    World._runIn(second, () => {
      GameObject.create("cam").addBehavior(Camera, { projection: "perspective" } as never);
      GameObject.create("one").addBehavior(MeshRenderer, { mesh: "builtin:capsule" } as never);
    });
    await frames(s, second, 2);
    expect([live(TABLE_DRAWABLE), live(TABLE_MESH), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual([1, 1, 1, 1]);
    expect(summary!.viewCount).toBe(1);
    expect(coreVisibility(first)).toBeNull();
    expect(coreVisibility(second)).not.toBeNull();
  });
});
