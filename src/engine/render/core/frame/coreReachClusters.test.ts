// Task FX14: a cluster mesh on the core frame, in every pass that draws it (its bins' indirect draws in the geometry and
// colour passes and into the sun's maps, a spot light's and a point light's), from a real World on the null device
// (what it checks and what not: `coreReach.testSupport.ts`). Each case makes its pipelines and layouts, draws, and is
// refused nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { LodSource } from "../../../models/lod/generate";
import { DEFAULT_SLOT, type ModelMesh } from "../../../scene/models";
import { CoreReach, everyOf, image, material, renderer, SCENE, VIEWS, waves } from "./coreReach.testSupport";
import { registerMaterialFeatures } from "./materialResolvers";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const reach = { now: null as CoreReach | null };
const removers: (() => void)[] = [];
afterEach(() => {
  reach.now?.end();
  reach.now = null;
  for (const remove of removers.splice(0)) remove();
  injected.clear();
});

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let v = 0; v < side * side; v++) {
    const x = v % side, z = Math.floor(v / side);
    positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
    normals.set([0, 1, 0], v * 3);
    uvs.set([x / n, z / n], v * 2);
  }
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side;
      indices.push(a, c, b, b, c, c + 1);
    }
  }
  return { streams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: Uint32Array.from(indices), groups: [] };
}

/**
 * `grid.glb`: the grid as one model mesh, with the cluster mesh the builder makes of it; `coloured`: with a colour a
 * vertex, which its own surface multiplies by. Answers its index count.
 */
async function injectGrid(coloured = false): Promise<number> {
  const plain = bumpy(32);
  const colors = coloured ? Float32Array.from({ length: (plain.streams.positions.length / 3) * 4 }, (_, i) => (i % 4 === 3 ? 1 : (i % 7) / 7)) : null;
  const source = { ...plain, streams: { ...plain.streams, colors } };
  const mesh = (await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 }))!;
  expect(mesh).not.toBeNull();
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const { positions, normals, uvs } = source.streams;
  const surfaces = coloured ? [{ ...DEFAULT_SLOT, vertexColors: true }] : sphere.surfaces;
  const grid = { ...sphere, name: "grid", surfaces, data: { ...sphere.data, positions, normals, uvs, colors, indices: source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
  grid.lods = {
    levels: [{ mesh: grid, error: 0, drawError: 0, triangles: source.indices.length / 3 }],
    occluder: null,
    bounds: [-1, -0.05, -1, 1, 0.05, 1],
    pixelError: 1,
    clusters: { key: "test", mesh },
  };
  injected.set("grid.glb", [grid]);
  return source.indices.length;
}

const SURFACES = {
  opaque: "",
  "opaque with every map": "maps.material.json",
  cutout: "cutout.material.json",
  "a two-sided cutout with a normal map": "leaf.material.json",
  "a shader graph": "waves.material.json",
  "a shader graph that cuts out": "clipped.material.json",
} as const;

describe("a cluster mesh, in every pass that draws it, refused nothing", () => {
  const plugin = (owner: string, slot: "vertex.position" | "albedoBlock", wgsl: string): void => {
    removers.push(registerMaterialFeatures({ name: owner, plugin: { owner, slots: [{ slot, wgsl }] }, claims: (source) => source.kind === "surface" }));
  };
  for (const [tier, coded] of [["High", false], ["Plain", false], ["Paged", false], ["High", true], ["Paged", true]] as const) {
    for (const [name, own] of Object.entries(SURFACES)) {
      if (coded && own !== "") continue; // (the features below are a model's own surface's)
      it(`${name}${coded ? ", with a plugin's code in its surface and its vertices" : ""} (${tier})`, async () => {
        if (coded) {
          plugin("tinted", "albedoBlock", "surface.albedo *= 0.5;");
          plugin("swaying", "vertex.position", "vertex.pos_local.x += 0.125;");
        }
        const r = (reach.now = new CoreReach());
        const files = {
          "a.png": await image(),
          "waves.shadergraph.json": waves(false),
          "clipped.shadergraph.json": waves(true),
          "waves.material.json": material({ shader: "waves.shadergraph.json" }),
          "clipped.material.json": material({ shader: "clipped.shadergraph.json" }),
          "maps.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", metalRoughMap: "asset:a.png", emissionMap: "asset:a.png", emission: "#ffffff" }),
          "cutout.material.json": material({ texture: "asset:a.png", alphaMode: "cutout" }),
          "leaf.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", alphaMode: "cutout", doubleSided: true }),
        };
        let indices = 0;
        await r.start(tier, files, async () => {
          indices = await injectGrid();
          renderer("grid.glb", { material: own });
        });
        expect(r.refused()).toEqual([]);
        expect(r.reached()).toEqual(everyOf(tier));
        // by its clusters at the end: indirect draws, and no plain draw of the grid
        r.forget();
        await r.frames(2);
        const last = r.drawn("geometry");
        expect(last.some((d) => !d.indexed && d.count === 0)).toBe(true);
        expect(last.filter((d) => d.indexed && d.count === indices)).toEqual([]);
      });
    }
  }
  for (const tier of ["High", "Plain", "Paged"]) {
    it(`vertex colours its surface multiplies by (${tier})`, async () => {
      const r = (reach.now = new CoreReach());
      await r.start(tier, {}, async () => {
        await injectGrid(true);
        renderer("grid.glb");
      });
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
      // by its clusters, and with the colours in both passes
      r.forget();
      await r.frames(2);
      for (const pass of VIEWS) {
        const clustered = r.drawn(pass).filter((d) => !d.indexed && d.count === 0);
        expect(clustered.length, pass).toBeGreaterThan(0);
        for (const d of clustered) expect(d.pipelineKey & SCENE.VERTEX_COLOR, pass).not.toBe(0);
      }
    });
  }
});
