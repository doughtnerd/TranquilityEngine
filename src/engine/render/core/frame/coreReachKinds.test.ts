// Task FX14: every other way a World draws a mesh on the core frame (static blocks, HLOD proxies whole and fading, a
// level change's crossfade, crowds by tier, lightmapped renderers), in every pass that draws it, from a real World on
// the null device (what it checks and what not: `coreReach.testSupport.ts`). Each case makes its pipelines and layouts,
// draws, and is refused nothing. What the rows and draws should be is the kinds' own files'.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { GameObject } from "../../../index";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { CrowdFrame, crowdFramesOf } from "../../crowds/frames";
import { AGENT_FLAGS, writeAgentRow } from "../../crowds/layout";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup } from "../../meshRenderer";
import { STATIC_ROW, STATIC_ROW_FLAGS, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { BATCH, BATCH_FLAGS, CROWD_ARCHETYPE, CROWD_ARCHETYPE_FLAGS, MATERIAL, SURFACE_FLAGS } from "../abi";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { BOTH_WAYS, CASTER, castersOf, CoreReach, everyOf, image, material, quad, renderer, SCENE, VIEWS, waves } from "./coreReach.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const reach = { now: null as CoreReach | null };
afterEach(() => {
  reach.now?.end();
  reach.now = null;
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

describe("a static block's rows, in every pass that draws them, refused nothing", () => {
  for (const tier of ["High", "Plain", "Paged"]) {
    for (const [mesh, own] of [["opaque.gltf", ""], ["leaf.gltf", ""], ["leaf.gltf", "graph.material.json"]] as const) {
      it(`${mesh}${own === "" ? "" : ` with ${own}`} (${tier})`, async () => {
        const r = (reach.now = new CoreReach());
        await r.start(tier, await files(), async () => {
          await loadModel(mesh);
          const route = staticBlockRoute(World.require());
          route.bind(own === "" ? [mesh] : [mesh, own]);
          await r.frames(1); // the core's writer takes the World's blocks
          const words = new Uint32Array(2 * STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
          for (let i = 0; i < 2; i++) {
            words[i * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = own === "" ? NO_INDEX : 1;
            words[i * STATIC_ROW.WORDS + STATIC_ROW.FLAGS] = STATIC_ROW_FLAGS.CASTS | STATIC_ROW_FLAGS.RECEIVES;
            floats.set([1, 0, 0, i * 0.2, 0, 1, 0, 0.5, 0, 0, 1, 0], i * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
          }
          const cell: StaticBlockCell = {
            key: 7,
            header: { origin: [0, 0, 0], assets: own === "" ? [0] : [0, 1], layerRuns: [{ layer: 0, draws: 2 }] },
            json: { statics: { entries: [], materialSets: [] } },
            draws: { words, floats, rows: 2 },
          };
          route.blocks.show(cell, 1);
        });
        expect(r.refused()).toEqual([]);
        expect(r.reached()).toEqual(everyOf(tier));
      });
    }
  }
});

describe("an HLOD proxy, whole and fading each way, in every pass that draws it, refused nothing", () => {
  for (const tier of BOTH_WAYS) for (const mesh of ["opaque.gltf", "leaf.gltf"]) {
    for (const normalSpace of ["tangent", "object"] as const) {
      it(`${mesh}, its normals in ${normalSpace} space (${tier})`, async () => {
        const r = (reach.now = new CoreReach());
        const show = (opacity: number, target: number): void => {
          const proxies = hlodProxiesOf(World.require());
          proxies.opacity = Float32Array.of(opacity);
          proxies.target = Uint8Array.of(target);
        };
        await r.start(tier, await files(), async () => {
          await loadModel(mesh);
          const header = {
            cell: "0,0,0", layer: "hlod", origin: [0, 0.5, 0], bounds: [-0.5, 0, -0.5, 0.5, 1, 0.5], triangles: 2, sourceTriangles: 8, materials: [""], casterTexel: 0,
            ...(normalSpace === "object" ? { baked: { normalSpace } } : {}),
          };
          const proxies = hlodProxiesOf(World.require());
          proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded(mesh)! });
          proxies.version++;
          show(1, 1);
        });
        expect(r.refused()).toEqual([]);
        expect(r.reached()).toEqual(everyOf(tier));
        for (const target of [1, 0]) {
          show(0.5, target);
          await r.redraw();
          expect(r.refused()).toEqual([]);
          expect(r.reached(), `fading ${target === 1 ? "in" : "out"}`).toEqual(everyOf(tier));
          for (const pass of castersOf(tier)) expect(r.drewWith(pass, CASTER.FADE), pass).toBe(true);
        }
      });
    }
  }
});

describe("a level change's crossfade, in every pass that draws it, refused nothing", () => {
  for (const tier of BOTH_WAYS) for (const [mesh, own] of [["opaque.gltf", ""], ["leaf.gltf", ""], ["leaf.gltf", "graph.material.json"]] as const) {
    it(`${mesh}${own === "" ? "" : ` with ${own}`}: both levels while it fades (${tier})`, async () => {
      const r = (reach.now = new CoreReach());
      let group: LODGroup | null = null;
      await r.start(tier, await files(), async () => {
        await loadModel(mesh);
        const whole = meshesIfLoaded(mesh)![0]!;
        const fine = { ...whole } as ModelMesh & { lods?: unknown };
        const coarse = { ...whole, name: "coarse", data: { ...whole.data, indices: whole.data.indices.slice(0, 3), groups: [] } };
        fine.lods = {
          levels: [{ mesh: fine, error: 0, drawError: 0, triangles: 2 }, { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 1 }],
          occluder: null,
          bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
          pixelError: 1,
        };
        injected.set("levels.glb", [fine]);
        const node = GameObject.create("group");
        group = node.addBehavior(LODGroup, { levels: [0.5, 0.01], size: 1, fade: "crossfade", fadeDuration: 0.5 } as never) as LODGroup;
        group.forceLevel = 0;
        renderer("levels.glb", { material: own }, 0, node);
      });
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
      const before = Object.fromEntries(everyOf(tier).map((pass) => [pass, r.pipelines(pass)]));
      r.forget();
      group!.forceLevel = 1;
      await r.frames(45);
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
      for (const pass of VIEWS) expect(r.pipelines(pass).filter((key) => !before[pass]!.includes(key)).length, pass).toBeGreaterThan(0);
      for (const pass of castersOf(tier)) expect(r.drewWith(pass, CASTER.FADE), pass).toBe(true);
    });
  }
});

for (const tier of BOTH_WAYS) it(`a cutout whose UV set turns (a model's animated texture transform), in every pass that draws it, refused nothing (${tier})`, async () => {
  const r = (reach.now = new CoreReach());
  await r.start(tier, await files(), async () => {
    await loadModel("leaf.gltf");
    const whole = meshesIfLoaded("leaf.gltf")![0]!;
    const turned = whole.surfaces.map((surface) => ({ ...surface, animatedTextureTransform: { offset: [0, 0], scale: [1, 1], rotation: 0.5 } }));
    injected.set("turned.glb", [{ ...whole, surfaces: turned }]);
    renderer("turned.glb");
  });
  expect(r.refused()).toEqual([]);
  expect(r.reached()).toEqual(everyOf(tier));
  for (const pass of castersOf(tier)) expect(r.drewWith(pass, CASTER.CUTOUT | CASTER.TURN), pass).toBe(true);
});

describe("a crowd by its tiers, in every pass that draws it, refused nothing", () => {
  const FIXTURE = new URL("../../../../../tools/render-core-frame/fixtures/crowds3d/", import.meta.url);
  const WALKER = "models/walker.glb";
  const crowdFiles = Object.fromEntries(["", ".crowdclips", ".crowdvat", ".crowdimpostor"].map((kind) => [`${WALKER}${kind}`, `data:application/octet-stream;base64,${readFileSync(new URL(`${WALKER}${kind}`, FIXTURE)).toString("base64")}`]));
  // (hair's cutout is hashed on a tier with TAA, High, and not on Medium)
  const cases = [["High", ""], ["Plain", ""], ["High", "a normal map in object space"], ["High", "hair, a hashed cutout"], ["Paged", ""], ["Paged", "hair, a hashed cutout"], ["Medium", "hair, a plain cutout"]] as const;
  for (const [tier, under] of cases) {
    for (const [name, agents] of [["skinned", 1], ["skinned, its coarser level", 2], ["vertex-animated", 3], ["cards", 4]] as const) {
      const mapped = under === "a normal map in object space", hair = under.startsWith("hair");
      if (under !== "" && agents === 4) continue; // (a card has its bake's own normals and coverage)
      it(`${name}${under === "" ? "" : `, under ${under}`} (${tier})`, async () => {
        const r = (reach.now = new CoreReach());
        const haired = { "hair.material.json": material({ shader: "hair", texture: "a.png" }), [`${WALKER}.meta.json`]: { format: "myco.import@1", materials: { Walker: "hair.material.json" } } };
        await r.start(tier, under === "" ? crowdFiles : { ...crowdFiles, ...(await files()), ...(hair ? haired : {}) }, async () => {
          if (mapped) {
            await Promise.all([loadModel(WALKER), loadModel("leaf.gltf")]);
            const surface = { normalMap: meshesIfLoaded("leaf.gltf")![0]!.surfaces[0]!.normalMap, normalMapSpace: "object" };
            expect(surface.normalMap).toBeTruthy();
            injected.set(WALKER, meshesIfLoaded(WALKER)!.map((m) => ({ ...m, surfaces: m.surfaces.map((s) => ({ ...s, ...surface })) })));
          }
          const archetype = { model: WALKER, tints: Float32Array.of(1, 1, 1), variants: 1, slots: 1, clips: [`asset:${WALKER}#Walk`], palettes: `${WALKER}.crowdclips`, vat: `${WALKER}.crowdvat`, impostor: `${WALKER}.crowdimpostor`, radius: 0.4 };
          const crowd = new CrowdFrame(2, [archetype]);
          for (let i = 0; i < 2; i++) writeAgentRow(crowd.f32, crowd.u32, i, i - 0.5, 0, 0, 0.25, 0, 0, 0.5, 0, 0, 0, agents, 1, 0, AGENT_FLAGS.CASTS);
          crowd.count = 2;
          crowd.version++;
          crowdFramesOf(World.require()).add(crowd);
        });
        expect(r.refused()).toEqual([]);
        expect(r.reached()).toEqual(everyOf(tier));
        if (hair) {
          const hashed = tier !== "Medium", archetypes = r.host.table(CROWD_ARCHETYPE), row = archetypes.flags.findIndex((flags) => (flags & CROWD_ARCHETYPE_FLAGS.LIVE) !== 0);
          for (const pass of VIEWS) expect(r.drewWith(pass, SCENE.CUTOUT), pass).toBe(true);
          for (const pass of castersOf(tier)) expect(r.drewWith(pass, CASTER.CUTOUT), pass).toBe(true);
          expect(r.host.table(MATERIAL).surfaceFlags.some((flags) => (flags & SURFACE_FLAGS.HASHED_ALPHA) !== 0)).toBe(hashed);
          // The hashed bit too is past those ten, so each pass is asked by its keys: with that one bit gone from the
          // material's row every pass draws with other pipelines, whose ten bits are the same, and where it was not
          // there every pass draws with those it had. (`crowds_code.rs` says what the bit makes of each draw.)
          const was = Object.fromEntries(everyOf(tier).map((pass) => [pass, r.pipelines(pass)]));
          // (the crowds' draws are made from the column anew each frame: no mark is needed)
          r.host.table(MATERIAL).surfaceFlags[archetypes.material[row]! & HANDLE_INDEX_MASK]! &= ~SURFACE_FLAGS.HASHED_ALPHA;
          await r.redraw();
          const echo = (keys: readonly number[]): number[] => keys.map((key) => key & 0x3ff).sort();
          for (const pass of everyOf(tier)) {
            const now = r.pipelines(pass);
            expect(now.some((key) => was[pass]!.includes(key)), `${pass}: as it was`).toBe(!hashed);
            expect(echo(now), pass).toEqual(echo(was[pass]!));
          }
          expect([r.refused(), r.reached()]).toEqual([[], everyOf(tier)]);
        }
        if (!mapped) return;
        // (the pipeline's object-space bit is past the ten a draw's key repeats: the material row says the space)
        for (const pass of VIEWS) expect(r.drewWith(pass, SCENE.NORMAL_MAP), pass).toBe(true);
        expect(r.host.table(MATERIAL).surfaceFlags.some((flags) => (flags & SURFACE_FLAGS.NORMAL_MAP_OBJECT_SPACE) !== 0)).toBe(true);
      });
    }
  }
});

describe("a lightmapped renderer, in every pass that draws it, refused nothing", () => {
  for (const tier of BOTH_WAYS) for (const [name, mesh, direction, own] of [
    ["opaque, light alone", "opaque.gltf", false, ""],
    ["opaque, light and direction", "opaque.gltf", true, ""],
    ["a cutout with a normal map and a second UV set", "leaf.gltf", true, "leaf.material.json"],
    ["a shader graph that cuts out", "leaf.gltf", true, "graph.material.json"],
  ] as const) {
    it(`${name} (${tier})`, async () => {
      const r = (reach.now = new CoreReach());
      const png = await image();
      const place = { type: "engine.Transform", data: { position: [0, 0.5, 0] } };
      const project = {
        ...(await files()),
        "s.scene.json": { format: "myco.scene@5", nodes: [{ id: "a", name: "a", components: [place, { type: "engine.MeshRenderer", data: { mesh, material: own, contributeGI: true } }] }] },
        "s.lightmaps/lightmaps.json": {
          format: "myco.lightmaps@1",
          settings: { filtering: "bilinear" },
          inputHash: "0",
          atlases: [{ width: 4, height: 4, light: "light-0.png", ...(direction ? { direction: "dir-0.png", scale: 16 } : {}) }],
          renderers: { a: { atlas: 0, scaleOffset: [1, 1, 0, 0] } },
        },
        "s.lightmaps/light-0.png": png,
        "s.lightmaps/dir-0.png": png,
      };
      await r.start(tier, project, () => {});
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
      expect(r.host.table(BATCH).flags.some((flags) => (flags & BATCH_FLAGS.LIGHTMAP) !== 0), "drawn from a lightmapped batch").toBe(true);
      if (own !== "") expect(r.drewWith("geometry", SCENE.CUTOUT)).toBe(true);
    });
  }
});
