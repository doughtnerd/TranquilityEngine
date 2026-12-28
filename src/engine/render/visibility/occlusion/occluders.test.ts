// Occluder geometry for the occlusion core (ADR 0543 §3): edge neighbours, world triangles in the core's winding with
// neighbours reordered and errors in world units doubled, opacity rules, and the core's loader.
import { describe, expect, it, vi } from "vitest";
import { Assets } from "../../../scene/Assets";
import type { ModelMesh } from "../../../scene/models";
import { createOcclusionCoreLoader, loadOcclusionCore } from "./core";
import { edgeNeighbors, NO_NEIGHBOR } from "./neighbors";
import { opaqueMaterial, rendererOccluder, worldOccluder, type OccluderGeometry } from "./occluders";
import { makeView } from "../views";

const N = NO_NEIGHBOR;

describe("edge neighbours", () => {
  it("joins two triangles across their shared edge and leaves the rest as boundaries", () => {
    // A quad: (0, 1, 2) and (0, 2, 3) share 0–2: edge c→a of the first, a→b of the second.
    expect([...edgeNeighbors([0, 1, 2, 0, 2, 3])]).toEqual([N, N, 1, 0, N, N]);
  });

  it("treats an edge three triangles share as a boundary on every side", () => {
    expect([...edgeNeighbors([0, 1, 2, 1, 0, 3, 0, 1, 4])]).toEqual([N, N, N, N, N, N, N, N, N]);
  });
});

describe("world occluders", () => {
  const quad: OccluderGeometry = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    errors: new Float32Array([0.001, 0.002]),
    neighbors: edgeNeighbors([0, 1, 2, 0, 2, 3]),
    diagonal: 2,
  };
  // Scale 3, then move by (10, 0, 0): column-major.
  const m = new Float32Array([3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 10, 0, 0, 1]);

  it("writes triangles in world space in the engine's winding, with their neighbours, and doubles errors in world units", () => {
    const w = worldOccluder([quad], m, 0);
    expect(w.count).toBe(2);
    expect([...w.triangles.subarray(0, 9)]).toEqual([10, 0, 0, 13, 0, 0, 13, 3, 0]); // a=(0,0) b=(1,0) c=(1,1), ×3 +10
    expect([...w.neighbors]).toEqual([N, N, 1, 0, N, N]);
    expect(w.errors[0]).toBeCloseTo(0.001 * 2 * 2 * 3, 6);
    expect(w.errors[1]).toBeCloseTo(0.002 * 2 * 2 * 3, 6);
  });

  it("rebases neighbours when meshes are concatenated", () => {
    const w = worldOccluder([quad, quad], m, 0);
    expect([...w.neighbors.subarray(6)]).toEqual([N, N, 3, 2, N, N]);
  });

  it("is rasterised by the core as engine meshes wind it, and hides what it covers", async () => {
    const load = await loadOcclusionCore(256, 128);
    if (load.status !== "ready") throw new Error("the occlusion core didn't load");
    const view = makeView({ key: "t", kind: "camera", position: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 256, heightPx: 128, persistent: false, occlusion: true });
    // A quad facing the camera as a model mesh winds it (right-hand normal inward, away from the camera): 40 × 40 at z = 4.
    const wall: OccluderGeometry = { ...quad, positions: new Float32Array([-20, -20, 4, 20, -20, 4, 20, 20, 4, -20, 20, 4]), errors: new Float32Array(2), diagonal: 0 };
    const w = worldOccluder([wall], new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), 0);
    const hidden = new Uint8Array(1);
    const run = load.core.occlude(view, { near: view.near, far: view.far, sx: view.sx, sy: view.sy, eye: view.position }, w.triangles, w.errors, w.neighbors, new Float32Array([-1, -1, 9, 1, 1, 11]), hidden);
    expect(run.rasterised).toBeGreaterThan(0);
    expect(hidden[0]).toBe(1);
  });
});

describe("occluder opacity", () => {
  const mesh = (surfaces: Partial<ModelMesh["surfaces"][number]>[]) => ({ surfaces: surfaces.map((s) => ({ name: "s", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 0.5, doubleSided: false, map: null, ...s })) }) as unknown as ModelMesh;

  it("follows a material asset's alpha mode and colour", () => {
    Assets.addSource(
      Assets.fromObject({
        "opaque.material.json": { format: "myco.material@1", alphaMode: "opaque" },
        "auto.material.json": { format: "myco.material@1", color: "#ffffff" },
        "faded.material.json": { format: "myco.material@1", color: "#ffffff80" },
        "mask.material.json": { format: "myco.material@1", alphaMode: "mask" },
        "blend.material.json": { format: "myco.material@1", alphaMode: "blend" },
      }),
    );
    expect(opaqueMaterial("opaque.material.json", [])).toBe(true);
    expect(opaqueMaterial("auto.material.json", [])).toBe(true);
    expect(opaqueMaterial("faded.material.json", [])).toBe(false);
    expect(opaqueMaterial("mask.material.json", [])).toBe(false);
    expect(opaqueMaterial("blend.material.json", [])).toBe(false);
    expect(opaqueMaterial("missing.material.json", [])).toBe(false);
  });

  it("never lets glass or hair occlude: a shop window hid the gallery behind it", () => {
    Assets.addSource(
      Assets.fromObject({
        "window.material.json": { format: "myco.material@1", shader: "physical", color: "#ffffff", transmission: 1, thickness: 0.006 },
        "solid.material.json": { format: "myco.material@1", shader: "physical", color: "#ffffff", transmission: 0, clearcoat: 1 },
        "hair.material.json": { format: "myco.material@1", shader: "hair", color: "#402010" },
      }),
    );
    expect(opaqueMaterial("window.material.json", [])).toBe(false);
    expect(opaqueMaterial("solid.material.json", [])).toBe(true);
    expect(opaqueMaterial("hair.material.json", [])).toBe(false);
  });

  it("without an asset, needs every model surface opaque", () => {
    expect(opaqueMaterial("", [mesh([{}, {}])])).toBe(true);
    expect(opaqueMaterial("", [mesh([{}, { transparent: true }])])).toBe(false);
    expect(opaqueMaterial("", [mesh([{ alphaMode: "cutout" }])])).toBe(false);
    expect(opaqueMaterial("", [mesh([{ opacity: 0.5, alphaMode: "opaque" }])])).toBe(false);
    const layers = { clearcoat: 0, clearcoatRoughness: 0, sheen: 0, sheenColor: [0, 0, 0], sheenRoughness: 0, thickness: 0, ior: 1.5 };
    expect(opaqueMaterial("", [mesh([{ physical: { ...layers, transmission: 1 } } as never])])).toBe(false);
    expect(opaqueMaterial("", [mesh([{ physical: { ...layers, transmission: 0 } } as never])])).toBe(true);
  });
});

describe("what a renderer of several materials occludes with (C1)", () => {
  const surface = (name: string, over: object = {}) => ({ name, color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 0.5, doubleSided: false, map: null, ...over });
  /** A wall (triangles 0 and 1) with a window beside it (triangles 2 and 3), a surface each. */
  const walled = (over: object = {}, surfaces = [surface("wall"), surface("window")]): ModelMesh =>
    ({
      surfaces,
      data: {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 3, 1, 0, 2, 1, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
        groups: [
          { start: 0, count: 6, materialIndex: 0 },
          { start: 6, count: 6, materialIndex: 1 },
        ],
      },
      ...over,
    }) as unknown as ModelMesh;
  const WALL = "wall.material.json", WINDOW = "pane.material.json";
  const sources = () =>
    Assets.addSource(
      Assets.fromObject({
        [WALL]: { format: "myco.material@1", alphaMode: "opaque" },
        [WINDOW]: { format: "myco.material@1", shader: "physical", color: "#ffffff", transmission: 1 },
      }),
    );
  /** The corners a renderer's occluder draws, by vertex. */
  const drawn = (o: ReturnType<typeof rendererOccluder>) => (o.opaque ? o.geometries.flatMap((g) => [...g.indices]) : []);

  it("occludes with its opaque slots' triangles only, whichever slot the window is", () => {
    sources();
    const mesh = walled();
    expect(drawn(rendererOccluder([WALL, WALL], "", [mesh]))).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    const front = rendererOccluder([WALL, WINDOW], "", [mesh]);
    expect(drawn(front)).toEqual([0, 1, 2, 0, 2, 3]);
    expect([...front.geometries[0]!.neighbors]).toEqual([N, N, 1, 0, N, N]);
    expect([...front.geometries[0]!.errors]).toEqual([0, 0]);
    expect([...front.local], "the box is every mesh's, drawn opaque or not").toEqual([0, 0, 0, 3, 1, 0]);
    expect(drawn(rendererOccluder([WINDOW, WALL], "", [mesh]))).toEqual([4, 5, 6, 4, 6, 7]);
    expect(drawn(rendererOccluder([WINDOW, WINDOW], "", [mesh]))).toEqual([]);
    expect(rendererOccluder([WALL, WINDOW], "", [mesh]).geometries[0], "one object a mesh and choice: the core holds it once").toBe(front.geometries[0]);
  });

  it("resolves each slot as the renderer draws it: its own material, the renderer's, the import settings', the model's", () => {
    sources();
    Assets.addSource(Assets.fromObject({ "shop.glb": "", "shop.glb.meta.json": { format: "myco.import@1", materials: { window: WINDOW } } }));
    expect(drawn(rendererOccluder([WALL], "", [walled()], "shop.glb")), "the import settings map the window").toEqual([0, 1, 2, 0, 2, 3]);
    expect(drawn(rendererOccluder([WALL], WALL, [walled()], "shop.glb")), "the renderer's own comes first").toHaveLength(12);
    expect(drawn(rendererOccluder(["", WINDOW], WALL, [walled()]))).toEqual([0, 1, 2, 0, 2, 3]);
    expect(drawn(rendererOccluder([WALL], WINDOW, [walled()])), "slot 1 has none of its own: the renderer's glass").toEqual([0, 1, 2, 0, 2, 3]);
    expect(drawn(rendererOccluder([WALL], "", [walled({}, [surface("wall"), surface("window", { opacity: 0.4, transparent: true })])])), "the model's own").toEqual([0, 1, 2, 0, 2, 3]);
    // slots count each distinct surface over the meshes, in order of first use
    const a = walled(), b = walled({}, [a.surfaces[1]!, surface("door")] as never);
    expect(rendererOccluder([WALL, WINDOW, WALL], "", [a, b]).geometries.map((g) => [...g.indices])).toEqual([
      [0, 1, 2, 0, 2, 3],
      [4, 5, 6, 4, 6, 7],
    ]);
  });

  it("occludes with the 512 largest opaque triangles of a mixed mesh of more, when they are most of it (C1's limit)", () => {
    sources();
    // `count` triangles of the wall's surface, their sizes given, then one of the window's
    const wallOf = (count: number, size: (i: number) => number): ModelMesh => {
      const positions = new Float32Array((count + 1) * 9);
      for (let i = 0; i <= count; i++) positions.set([i, 0, 0, i + size(i), 0, 0, i, size(i), 0], i * 9);
      const indices = new Uint32Array((count + 1) * 3).map((_, i) => i);
      const groups = [{ start: 0, count: count * 3, materialIndex: 0 }, { start: count * 3, count: 3, materialIndex: 1 }];
      return walled({ data: { positions, indices, groups } });
    };
    // 1,000 triangles, every third large: 334 large ones and the first 178 of the small, in the mesh's order
    const large = (i: number): boolean => i % 3 === 0;
    const mesh = wallOf(1000, (i) => (large(i) ? 1 : 0.01));
    const front = rendererOccluder([WALL, WINDOW], "", [mesh]), taken = drawn(front).filter((_, i) => i % 3 === 0).map((v) => v / 3);
    expect(taken).toHaveLength(512);
    expect(taken.filter(large)).toHaveLength(334);
    expect(taken).toEqual([...taken].sort((a, b) => a - b));
    expect(taken.every((t) => t < 1000), "none of the window's").toBe(true);
    expect(front.geometries[0]!.errors).toHaveLength(512);
    expect(front.geometries[0]!.neighbors).toHaveLength(512 * 3);
    // 2,000 alike: the best 512 are a quarter of the wall, a sieve that hides next to nothing for its cost
    expect(drawn(rendererOccluder([WALL, WINDOW], "", [wallOf(2000, () => 1)]))).toEqual([]);
  });

  it("never cuts an import stand-in up (it may span the window), nor takes more than 512 of the mesh's own triangles", () => {
    sources();
    const indices = new Uint32Array([0, 1, 2]);
    const lods = { levels: [], occluder: { indices, triangleErrors: new Float32Array(1), neighbors: new Uint32Array([N, N, N]) }, bounds: [0, 0, 0, 3, 1, 0] };
    const stood = walled({ lods });
    expect(drawn(rendererOccluder([WALL, WALL], "", [stood]))).toEqual([0, 1, 2]);
    expect(drawn(rendererOccluder([WALL, WINDOW], "", [stood]))).toEqual([0, 1, 2, 0, 2, 3]);
    const many = new Uint32Array(513 * 3 + 3).map((_, i) => i % 3);
    const data = { ...walled().data, indices: many, groups: [{ start: 0, count: 513 * 3, materialIndex: 0 }, { start: 513 * 3, count: 3, materialIndex: 1 }] };
    // (513 alike: 512 of them, where the rule used to give none; C1's limit)
    expect(drawn(rendererOccluder([WALL, WINDOW], "", [walled({ data })]))).toHaveLength(512 * 3);
  });
});

describe("the occlusion core's loader", () => {
  it("warns once and stays off without SIMD, never instantiating the module", async () => {
    const warn = vi.fn(), instantiate = vi.fn();
    const load = createOcclusionCoreLoader({ supportsSimd: () => false, instantiate, warn });
    expect((await load(256, 128)).status).toBe("unsupported");
    expect((await load(256, 128)).status).toBe("unsupported");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(instantiate).not.toHaveBeenCalled();
  });

  it("warns and stays off when the module fails to load", async () => {
    const warn = vi.fn();
    const load = createOcclusionCoreLoader({ supportsSimd: () => true, instantiate: () => Promise.reject(new Error("404")), warn });
    expect((await load(256, 128)).status).toBe("unsupported");
    expect(warn.mock.calls[0][0]).toContain("404");
  });
});
