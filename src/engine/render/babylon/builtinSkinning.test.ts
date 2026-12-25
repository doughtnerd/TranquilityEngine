// ADR 0827 stage (a), task A8: the skinning drawer's port (`SkinHost`, `render/feature/host.ts`) on the Babylon backend
// (`builtinSkinning.ts`), on NullEngine (the kernel's CPU executor). A palette is a handle whose joints are written
// through the drawer straight into the backend's palette (they skin the draw's vertices); the Animation plugin's feature,
// built by the renderer's feature set through the adapter, casts its skinned meshes and has them drawn for picking and
// described by their drawable ids; and a steady frame of it allocates nothing in the feature or the port.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import type { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes, type ModelMesh } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { SkinnedMeshRenderer } from "../../../plugins/animation/runtime";
import { Camera, LODGroup } from "../components";
import type { PaletteId, RenderFeature, RenderFeatureFactory, SkinHost } from "../feature/host";
import { _registeredRenderFeatures } from "../renderFeatures";
import type { SkinGeometry } from "../skinning/skinData";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import type { VisibilityView } from "../visibility/types";
import { drawableOf, meshOfDrawable } from "./drawableIds";
import type { BabylonFeature, BabylonFeatureHost, FeatureSyncContext } from "./feature";
import { meshesInto } from "./featureIds.testSupport";
import { BabylonRenderHost, buildFeature } from "./featureHost";
import { RenderFeatureSet } from "./featureSet";
import { loadBuiltin, loadBuiltins } from "./hostBuiltins";
import { Refill } from "./refill";

/** Two vertices, the first on joint 0 and the second on joint 1. */
const GEOMETRY: SkinGeometry = {
  positions: new Float32Array([1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1]),
  tangents: null,
  skin: { influences: 4, joints: [0, 0, 0, 0, 1, 0, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0] },
  morphTargets: [],
};
const MODEL = { name: "body", materials: [], surfaces: [], data: { positions: GEOMETRY.positions, normals: GEOMETRY.normals, uvs: null, indices: new Uint32Array([0, 1, 0]), groups: [] } } as unknown as ModelMesh;

/** Row-major 3×4 joints: joint 0 moved by `dx` on x, joint 1 in place. */
const joints = (dx: number) => new Float32Array([1, 0, 0, dx, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs), so the import makes LOD levels. */
function sphereObj(rows = 12, columns = 16): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * 0.5).toFixed(5)} ${(y * 0.5).toFixed(5)} ${(z * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

const ROCK = "asset:models/rock.obj";
const SYNC: FeatureSyncContext = { view: null, viewCamera: null, ready: true, probeMeshes: () => [] };

describe("the skinning drawer's port on Babylon (ADR 0827 A8)", () => {
  let engine: Engine;
  let world: World;
  let nullEngine: NullEngine;
  let scene: Scene;
  /** The core host a renderer would hand its features (what the skinning drawer reads of it: the scene and materials). */
  let babylon: BabylonFeatureHost;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(sphereObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = engine.world as unknown as World;
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new Scene(nullEngine);
    babylon = { scene, materials: { slotMaterials: () => () => null } } as unknown as BabylonFeatureHost;
  });
  afterEach(() => {
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  /** The drawer's port, as a plugin's feature gets it from `makeBuiltin("skinning")`, and that feature. */
  async function port(): Promise<{ skin: SkinHost; feature: RenderFeature; host: BabylonRenderHost }> {
    await loadBuiltin("skinning");
    const host = new BabylonRenderHost(babylon);
    let skin: SkinHost | null = null;
    const feature = host.makeBuiltin("skinning", { feature: (s) => ((skin = s), { sync: () => {}, dispose: () => {} }) });
    return { skin: skin!, feature, host };
  }

  /** The skinned position of vertex `i` of a draw's mesh (the CPU executor's output, 12 floats a vertex). */
  const position = (mesh: Mesh, i: number): number[] => Array.from(mesh.getVertexBuffer("position")!.getData() as Float32Array).slice(i * 12, i * 12 + 3);

  it("writes a palette's joints through the drawer, and a draw named by that palette's handle is skinned by them", async () => {
    const { skin, feature, host } = await port();
    const palette = skin.palette("skeleton Hero");
    const draw = skin.create({ model: MODEL, geometry: GEOMETRY }, "hero:body");
    const mesh = host.drawables.mesh(draw.drawable) as Mesh;
    expect(meshOfDrawable(draw.drawable)).toBe(mesh); // one id whichever side asks (seam T11)
    skin.writePalette(palette, joints(5));
    draw.setPalette(palette);
    draw.dispatch();
    expect(position(mesh, 0)).toEqual([6, 0, 0]); // joint 0 moved it
    expect(position(mesh, 1)).toEqual([0, 1, 0]);
    skin.writePalette(palette, joints(-1)); // a new pose: skinned again at the next dispatch
    draw.dispatch();
    expect(position(mesh, 0)).toEqual([0, 0, 0]);

    // A freed palette's handle names nothing: writes and draws naming it are ignored, a new palette takes a new handle.
    skin.freePalette(palette);
    skin.writePalette(palette, joints(9));
    draw.setPalette(palette);
    draw.dispatch();
    expect(position(mesh, 0)).toEqual([0, 0, 0]);
    const next: PaletteId = skin.palette("skeleton Next");
    expect(next).not.toBe(palette);

    expect(skin.drawableOf(mesh)).toBe(draw.drawable);
    expect(skin.drawableOf({})).toBeNull();
    feature.dispose(); // the draws and the palettes still held go with the feature
    expect(mesh.isDisposed()).toBe(true);
    expect(host.drawables.mesh(draw.drawable)).toBeNull();
  });

  it("names each LOD level's mesh by a drawable of its own, freed with the draw", async () => {
    const [rock] = await loadMeshes(ROCK);
    const { skin, feature, host } = await port();
    const draw = skin.create({ model: rock!, geometry: { positions: rock!.data.positions, normals: rock!.data.normals, tangents: null, skin: null, morphTargets: [] } as unknown as SkinGeometry }, "rock");
    expect(draw.levelCount).toBe(rock!.lods!.levels.length);
    const coarse = draw.level(draw.levelCount - 1);
    expect(coarse).not.toBe(draw.drawable);
    expect(draw.level(99)).toBe(coarse); // clamped to the last level, one id
    const coarseMesh = meshOfDrawable(coarse) as Mesh;
    expect(coarseMesh.getVertexBuffer("position")).toBe((meshOfDrawable(draw.drawable) as Mesh).getVertexBuffer("position")); // shares the skinned vertices
    draw.showLevels(1 << (draw.levelCount - 1));
    expect([(meshOfDrawable(draw.drawable) as Mesh).isEnabled(false), coarseMesh.isEnabled(false)]).toEqual([false, true]);
    draw.dispose();
    expect(coarseMesh.isDisposed()).toBe(true);
    expect(host.drawables.mesh(coarse)).toBeNull();
    feature.dispose();
  });

  /** The Animation plugin's feature as the renderer's feature set builds it (its drawer loaded first, through the adapter). */
  async function featureSet(): Promise<RenderFeatureSet> {
    const reg = _registeredRenderFeatures().find((f) => f.spec.name === "skinning")!;
    const [factory] = await Promise.all([reg.load(), loadBuiltins(reg.builtins)]);
    return new RenderFeatureSet([], [{ registration: { ...reg, spec: { ...reg.spec, lazy: false } }, factory: factory as RenderFeatureFactory }], babylon);
  }

  it("casts a SkinnedMeshRenderer's mesh, has it drawn for picking and described, through the renderer's feature set", async () => {
    const set = await featureSet();
    const r = GameObject.create("Hero").addComponent(SkinnedMeshRenderer, { mesh: "builtin:cube" });
    set.syncPhase("content", world, SYNC);
    const casters: AbstractMesh[] = [];
    set.casters(casters);
    expect(casters).toHaveLength(1);
    const mesh = casters[0]!;
    expect(scene.meshes).toContain(mesh); // the draw's own Babylon mesh, resolved from the feature's drawable id
    const drawn = [...set.drawn(() => null)];
    expect(drawn.map((d) => [d.component, d.shape])).toEqual([[r, { kind: "meshes", meshes: [mesh] }]]); // what the editor picks
    expect(set.describe(mesh)?.what).toBe('"Hero" (skinned)'); // the variant report's name for it
    r.castShadows = false;
    set.syncPhase("content", world, SYNC);
    const none: AbstractMesh[] = [];
    set.casters(none);
    expect(none).toEqual([]);
    set.release(r);
    expect(mesh.isDisposed()).toBe(true);
    set.dispose();
  });

  it("a steady frame allocates nothing in the skinning feature, its sync or the drawer's port", async () => {
    const reg = _registeredRenderFeatures().find((f) => f.spec.name === "skinning")!;
    const [factory] = await Promise.all([reg.load(), loadBuiltins(reg.builtins)]);
    const feature: BabylonFeature = buildFeature(factory as RenderFeatureFactory, new BabylonRenderHost(babylon), reg);
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    eye.fieldOfView = 90;
    const service = (await _startWorldService(world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    for (let i = 0; i < 12; i++) {
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 4) - 2, 0, 2 + i);
      const g = node.addComponent(LODGroup);
      g.levels = [0.5, 0.2, 0.05];
      g.size = 1;
      g.fade = "none";
      GameObject.create(`r${i}`, { parent: node }).addComponent(SkinnedMeshRenderer, { mesh: ROCK });
    }
    const viewAt = (key: string, z: number): VisibilityView =>
      makeView({ key, kind: "camera", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
    const views = [viewAt("a/camera", 0), viewAt("b/camera", -3)].map((visibility) => ({ view: null, visibility, result: service.select(visibility) }));
    const fills = [new Refill<AbstractMesh>(), new Refill<AbstractMesh>()];
    const casterFill = new Refill<AbstractMesh>();
    const lists = fills.map((f) => meshesInto(f));
    const casterSink = meshesInto(casterFill);
    /** One frame as the renderer runs it: the World, the sync, each view's visibility, the lists, the casters. */
    const frame = (): void => {
      engine.step(1 / 60);
      feature.sync(world, SYNC);
      views[0]!.result = service.select(views[0]!.visibility);
      views[1]!.result = service.select(views[1]!.visibility);
      const drawing = feature.prepareViews!(views, service.main)!;
      for (let k = 0; k < 2; k++) {
        fills[k]!.begin();
        drawing.meshes(k, lists[k]!);
        fills[k]!.end();
      }
      casterFill.begin();
      feature.casters!(casterSink);
      casterFill.end();
    };
    const drawn = () => `${fills.map((f) => f.items.map((m) => drawableOf(m)).join(",")).join(" | ")} | casters ${casterFill.items.length}`;
    for (let i = 0; i < 3000; i++) frame(); // levels apply, lists grow; once-a-frame code reaches V8's optimising tier
    const before = drawn();
    expect(fills[0]!.items.length).toBeGreaterThan(0);
    expect(casterFill.items.length).toBeGreaterThan(0);
    // `SkinningSync.prepare` is left out: it allocated as much at this task's base (b5a24d993, the same frames sampled
    // about 258 KB there and 254 KB here), about half of it in `BabylonSkinnedDraw.setMaterials` (`skinnedMeshes.ts`
    // `sameRequest`'s `?? []`), so it is not this port's; with the port's calls taken out of it, it allocates the same.
    const allocated = await allocationsIn(
      /(features\/skinning\/(sync|renderFeature)|render\/babylon\/builtinSkinning)\.ts/,
      () => {
        for (let i = 0; i < 240; i++) frame();
      },
      { tries: 40, ignore: /^sync\.ts:prepare:/ },
    );
    expect(allocated).toEqual([]);
    expect(drawn()).toBe(before);
    feature.dispose();
  });

  it("a frame that writes every palette and skins every draw allocates nothing in the port", async () => {
    const { skin, feature } = await port();
    const palettes = [skin.palette("a"), skin.palette("b")];
    const draws = Array.from({ length: 8 }, (_, i) => skin.create({ model: MODEL, geometry: GEOMETRY }, `d${i}`));
    const poses = [joints(1), joints(2)];
    const frame = (n: number): void => {
      poses[n & 1]![3] = n & 7; // the animation moved joint 0
      for (let p = 0; p < palettes.length; p++) skin.writePalette(palettes[p]!, poses[p]!);
      for (let d = 0; d < draws.length; d++) {
        draws[d]!.setPalette(palettes[d & 1]!);
        draws[d]!.dispatch();
      }
      skin.endDispatches();
    };
    for (let i = 0; i < 3000; i++) frame(i);
    let n = 0;
    const allocated = await allocationsIn(/render\/babylon\/builtinSkinning\.ts/, () => {
      for (let i = 0; i < 240; i++) frame(n++);
    }, { tries: 40 });
    expect(allocated).toEqual([]);
    feature.dispose();
  }, 60_000);
});
