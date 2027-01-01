// Task K55: the other ways a World draws a mesh (static blocks, HLOD proxies whole and fading, crowds by tier,
// lightmapped renderers, cluster meshes), each built again in the rows its first build held, draw what they drew the
// first time; made in another order, the same but for where a draw's instances and bytes are. How a row is taken
// again and what is compared: `coreReuse.testSupport.ts`; how each kind is put in a World: `coreReachKinds.test.ts`
// and `coreReachClusters.test.ts`.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { LodSource } from "../../../models/lod/generate";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { CrowdFrame, crowdFramesOf } from "../../crowds/frames";
import { AGENT_FLAGS, writeAgentRow } from "../../crowds/layout";
import { hlodProxiesOf } from "../../hlod/proxies";
import { STATIC_ROW, STATIC_ROW_FLAGS, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { BATCH, BATCH_FLAGS, TABLE_BATCH, TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE, TABLE_CROWD_ARCHETYPE, TABLE_DRAWABLE, TABLE_LIGHTMAP, TABLE_MATERIAL, TABLE_MESH, TABLE_STATIC_BLOCK } from "../abi";
import { image, material, quad, renderer, waves } from "./coreReach.testSupport";
import { builtAgain, CoreReuse, expectSame, inOrder, type Builds } from "./coreReuse.testSupport";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

// (a tier's kernels are made one or two a frame, and every case waits for all of them, several times)
vi.setConfig({ testTimeout: 30_000 });

const reuse = { now: null as CoreReuse | null };
afterEach(() => {
  reuse.now?.end();
  reuse.now = null;
  injected.clear();
});

async function files(): Promise<Record<string, unknown>> {
  const png = await image();
  return {
    "a.png": png,
    "leaf.gltf": quad(["tangents", "uv2", "colours"], png),
    "opaque.gltf": quad(),
    "leaf.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", alphaMode: "cutout", doubleSided: true }),
    "clipped.shadergraph.json": waves(true),
    "graph.material.json": material({ shader: "clipped.shadergraph.json" }),
  };
}

const EVERY = ["geometry", "colour", "shadow0", "shadow1", "shadow2"];

/** The case's own ground: rows of each of `tables` were held, every pass drew, and the three builds drew the same. */
function expectDrawnSame(built: Builds, tables: readonly number[]): void {
  for (const table of tables) expect(built.held.get(table)?.length ?? 0, `rows held of table ${table}`).toBeGreaterThan(0);
  for (const pass of EVERY) expect(built.first.draws[pass]?.length ?? 0, pass).toBeGreaterThan(0);
  expectSame(built);
}

describe("a World built again in the rows it held draws as it did (K55): the other kinds", () => {
  for (const tier of ["High", "Plain", "Direct"]) {
    it(`static blocks, of a model's own surface and of a shader graph's material (${tier})`, async () => {
      const r = (reuse.now = await new CoreReuse().start(tier, await files()));
      const keys = [7, 8];
      const built = await builtAgain(
        r,
        async (order) => {
          await Promise.all([loadModel("opaque.gltf"), loadModel("leaf.gltf")]);
          const route = staticBlockRoute(World.require());
          route.bind(["opaque.gltf", "leaf.gltf", "graph.material.json"]);
          await r.frames(1); // the core's writer takes the World's blocks
          const show = (k: number) => (): void => {
            const words = new Uint32Array(2 * STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
            for (let i = 0; i < 2; i++) {
              words[i * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = k === 0 ? NO_INDEX : 2;
              words[i * STATIC_ROW.WORDS + STATIC_ROW.FLAGS] = STATIC_ROW_FLAGS.CASTS | STATIC_ROW_FLAGS.RECEIVES;
              floats.set([1, 0, 0, i * 0.2 + k, 0, 1, 0, 0.5, 0, 0, 1, 0], i * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
            }
            const cell: StaticBlockCell = {
              key: keys[k]!,
              header: { origin: [0, 0, 0], assets: k === 0 ? [0] : [1, 2], layerRuns: [{ layer: 0, draws: 2 }] },
              json: { statics: { entries: [], materialSets: [] } },
              draws: { words, floats, rows: 2 },
            };
            route.blocks.show(cell, 1);
          };
          await inOrder(order, [show(0), show(1)]);
        },
        () => {
          for (const key of keys) staticBlockRoute(World.require()).blocks.release(key);
        },
      );
      expectDrawnSame(built, [TABLE_STATIC_BLOCK, TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_MATERIAL]);
    });
  }

  for (const tier of ["High", "Direct"]) {
    it(`HLOD proxies, whole and fading each way (${tier})`, async () => {
      const r = (reuse.now = await new CoreReuse().start(tier, await files()));
      const show = (opacity: number, target: number): void => {
        const proxies = hlodProxiesOf(World.require());
        proxies.opacity = Float32Array.of(opacity, opacity);
        proxies.target = Uint8Array.of(target, target);
      };
      const fading: unknown[][] = [];
      const built = await builtAgain(
        r,
        async (order) => {
          await Promise.all([loadModel("opaque.gltf"), loadModel("leaf.gltf")]);
          const proxies = hlodProxiesOf(World.require());
          const push = (i: number, mesh: string) => (): void => {
            const header = { cell: `${i},0,0`, layer: "hlod", origin: [i * 1.5 - 0.75, 0.5, 0], bounds: [-0.5, 0, -0.5, 0.5, 1, 0.5], triangles: 2, sourceTriangles: 8, materials: [""], casterTexel: 0, ...(i === 1 ? { baked: { normalSpace: "object" } } : {}) };
            proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded(mesh)! });
          };
          await inOrder(order, [push(0, "opaque.gltf"), push(1, "leaf.gltf")]);
          proxies.version++;
          show(1, 1);
        },
        () => {
          const proxies = hlodProxiesOf(World.require());
          proxies.decoded.length = 0;
          proxies.version++;
        },
        async () => {
          const states: unknown[] = [];
          for (const target of [1, 0]) {
            show(0.5, target);
            states.push(await r.record());
          }
          fading.push(states);
        },
      );
      expectDrawnSame(built, [TABLE_STATIC_BLOCK, TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_MATERIAL]);
      expect(fading[1]).toEqual(fading[0]);
    });
  }

  describe("a crowd", () => {
    const FIXTURE = new URL("../../../../../tools/render-core-frame/fixtures/crowds3d/", import.meta.url);
    const WALKER = "models/walker.glb";
    const crowdFiles = Object.fromEntries(["", ".crowdclips", ".crowdvat", ".crowdimpostor"].map((kind) => [`${WALKER}${kind}`, `data:application/octet-stream;base64,${readFileSync(new URL(`${WALKER}${kind}`, FIXTURE)).toString("base64")}`]));
    for (const tier of ["High", "Plain"]) {
      it(`two crowds, agents of every tier: skinned, its coarser level, vertex-animated, cards (${tier})`, async () => {
        const r = (reuse.now = await new CoreReuse().start(tier, crowdFiles));
        let crowds: CrowdFrame[] = [];
        const built = await builtAgain(
          r,
          async (order) => {
            crowds = [];
            const add = (c: number) => (): void => {
              const archetype = { model: WALKER, tints: Float32Array.of(1, 1 - 0.5 * c, 1), variants: 1, slots: 1, clips: [`asset:${WALKER}#Walk`], palettes: `${WALKER}.crowdclips`, vat: `${WALKER}.crowdvat`, impostor: `${WALKER}.crowdimpostor`, radius: 0.4 };
              const crowd = new CrowdFrame(4 + c, [archetype]);
              for (let i = 0; i < 4 + c; i++) writeAgentRow(crowd.f32, crowd.u32, i, i * 0.5 - 1.75, 0, c, 0.25, 0, 0, 0.5, 0, 0, 0, 1 + ((i + c) % 4), 1, 0, AGENT_FLAGS.CASTS);
              crowd.count = 4 + c;
              crowd.version++;
              crowds.push(crowd);
              crowdFramesOf(World.require()).add(crowd);
            };
            await inOrder(order, [add(0), add(1)]);
          },
          () => {
            for (const crowd of crowds) crowdFramesOf(World.require()).remove(crowd);
          },
        );
        expectDrawnSame(built, [TABLE_CROWD_ARCHETYPE, TABLE_MATERIAL]);
      });
    }
  });

  for (const [name, mesh, own] of [["opaque", "opaque.gltf", ""], ["a cutout with a normal map and a second UV set", "leaf.gltf", "leaf.material.json"], ["a shader graph that cuts out", "leaf.gltf", "graph.material.json"]] as const) {
    it(`lightmapped renderers, one with light alone and one with light and direction: ${name}`, async () => {
      const png = await image();
      const at = (x: number): Record<string, unknown> => ({ type: "engine.Transform", data: { position: [x, 0.5, 0] } });
      const drawn = { type: "engine.MeshRenderer", data: { mesh, material: own, contributeGI: true } };
      const project = {
        ...(await files()),
        "s.scene.json": { format: "myco.scene@5", nodes: [{ id: "a", name: "a", components: [at(-0.6), drawn] }, { id: "b", name: "b", components: [at(0.6), drawn] }] },
        "s.lightmaps/lightmaps.json": {
          format: "myco.lightmaps@1",
          settings: { filtering: "bilinear" },
          inputHash: "0",
          atlases: [{ width: 4, height: 4, light: "light-0.png", direction: "dir-0.png", scale: 16 }, { width: 4, height: 4, light: "light-1.png" }],
          renderers: { a: { atlas: 0, scaleOffset: [1, 1, 0, 0] }, b: { atlas: 1, scaleOffset: [0.5, 0.5, 0.25, 0.25] } },
        },
        "s.lightmaps/light-0.png": png,
        "s.lightmaps/dir-0.png": png,
        "s.lightmaps/light-1.png": png,
      };
      const r = (reuse.now = await new CoreReuse().start("High", project));
      const lightmapped: number[] = [];
      const built = await builtAgain(r, () => {}, () => {}, async () => {
        lightmapped.push(r.host.table(BATCH).flags.filter((flags) => (flags & (BATCH_FLAGS.LIVE | BATCH_FLAGS.LIGHTMAP)) === (BATCH_FLAGS.LIVE | BATCH_FLAGS.LIGHTMAP)).length);
      });
      expect(lightmapped[0], "lightmapped batches").toBeGreaterThan(0);
      expect(lightmapped).toEqual([lightmapped[0], lightmapped[0], lightmapped[0]]);
      expectDrawnSame(built, [TABLE_LIGHTMAP, TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_MATERIAL]);
    });
  }

  describe("cluster meshes", () => {
    /** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error (`coreReachClusters.test.ts`). */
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

    /** `name`: the grid of `n` quads a side as one model mesh, with the cluster mesh the builder makes of it. */
    async function injectGrid(name: string, n: number): Promise<void> {
      const source = bumpy(n);
      const mesh = (await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 }))!;
      expect(mesh).not.toBeNull();
      const actual = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
      const sphere = actual.meshesIfLoaded("builtin:sphere")![0]!;
      const { positions, normals, uvs } = source.streams;
      const grid = { ...sphere, name, data: { ...sphere.data, positions, normals, uvs, colors: null, indices: source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
      grid.lods = { levels: [{ mesh: grid, error: 0, drawError: 0, triangles: source.indices.length / 3 }], occluder: null, bounds: [-1, -0.05, -1, 1, 0.05, 1], pixelError: 1, clusters: { key: name, mesh } };
      injected.set(name, [grid]);
    }

    for (const tier of ["High", "Plain"]) {
      it(`two models, one opaque and one a cutout (${tier})`, async () => {
        const project = { "a.png": await image(), "cutout.material.json": material({ texture: "asset:a.png", alphaMode: "cutout" }) };
        const r = (reuse.now = await new CoreReuse().start(tier, project));
        const built = await builtAgain(r, async (order) => {
          await injectGrid("grid.glb", 32);
          await injectGrid("small.glb", 20);
          await inOrder(order, [() => void renderer("grid.glb", {}, -1.2), () => void renderer("small.glb", { material: "cutout.material.json" }, 1.2)]);
        });
        expectDrawnSame(built, [TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE, TABLE_DRAWABLE, TABLE_MESH, TABLE_MATERIAL]);
      });
    }
  });
});
