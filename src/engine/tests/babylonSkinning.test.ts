// ADR 0370 "Rendering" (T16): the Animation plugin's skinning render feature on Babylon (NullEngine, so the kernel's
// CPU executor): a SkinnedMeshRenderer becomes a Babylon mesh that casts shadows, is reported drawn (picking, outlines),
// and goes on release. Through the feature's registration, as the renderer loads it.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import type { World } from "../core/World";
import { _registeredRenderFeatures } from "../render/renderFeatures";
import type { BabylonFeature, BabylonFeatureHost } from "../render/babylon/feature";
import { SkinnedMeshRenderer } from "../../plugins/animation/runtime";
import { _startWorldService } from "../core/worldServices";
import { Camera, LODGroup } from "../render/components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../render/visibility/service";
import { lodMemberTypes } from "../render/visibility/lodMember";
import { makeView } from "../render/visibility/views";
import type { VisibilityView } from "../render/visibility/types";
import { loadMeshes, type ModelMesh } from "../scene/models";
import { memoryLodCache, setLodHost } from "../models/lod/cache";
import { generateLods } from "../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../scene/lod/types";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Matrix, Vector3 as BVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { PipelineWarmer, WARM_PREFIX, type WarmCustom } from "../render/babylon/warmUp";
import type { WarmContent, WarmSkinnedMesh } from "../scene/warmUp";
import { meshesInto, meshesOfIds } from "../render/babylon/featureIds.testSupport";
import { drawableOf } from "../render/babylon/drawableIds";
import { BabylonRenderHost, buildFeature } from "../render/babylon/featureHost";
import { loadBuiltins } from "../render/babylon/hostBuiltins";
import type { RenderFeatureFactory } from "../render/feature";

/**
 * The skinning feature's factory, through its registration as the renderer loads it (its built-in drawer loaded first),
 * and a builder of the feature over a core host, as the renderer's feature set builds it (ADR 0827 A8: through the render
 * interface's adapter).
 */
async function skinningFactory(): Promise<(host: BabylonFeatureHost) => BabylonFeature> {
  const reg = _registeredRenderFeatures().find((f) => f.spec.name === "skinning")!;
  const [factory] = await Promise.all([reg.load(), loadBuiltins(reg.builtins)]);
  return (host) => buildFeature(factory as RenderFeatureFactory, new BabylonRenderHost(host), reg);
}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

describe("the skinning render feature on Babylon", () => {
  it("draws a SkinnedMeshRenderer on Babylon (NullEngine), casts its shadow, reports it drawn and releases it", async () => {
    const engine = await Engine.create({ headless: true, assets: Assets.fromObject({ "s.scene.json": { format: "myco.scene@1", nodes: [] } }) });
    engines.push(engine);
    await SceneManager.load("s.scene.json");
    const w = engine.world as unknown as World;
    const factory = await skinningFactory();
    const scene = new Scene(new NullEngine());
    const feature = factory({ scene, materials: { slotMaterials: () => () => null } } as unknown as BabylonFeatureHost);
    const r = GameObject.create("Crate").addComponent(SkinnedMeshRenderer);
    r.mesh = "builtin:cube"; // no skin: its rest pose, skinned by the kernel all the same
    feature.sync(w, { view: null, viewCamera: null, ready: true, probeMeshes: () => [] });
    const casters: AbstractMesh[] = [];
    feature.casters!(meshesInto(casters));
    expect(casters).toHaveLength(1);
    expect(scene.meshes).toContain(casters[0]);
    const drawn = [...feature.drawn!()];
    expect(drawn.map((d) => [d.component, d.shape?.kind])).toEqual([[r, "meshes"]]);
    expect(feature.describe!(casters[0])?.node).toBe(r.node);
    expect(feature.loaded!()).toBe(true);
    r.castShadows = false;
    const none: AbstractMesh[] = [];
    feature.casters!(meshesInto(none));
    expect(none).toHaveLength(0);
    feature.release!(r);
    expect(scene.meshes).not.toContain(casters[0]);
    feature.dispose();
  });
});

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs). */
function bumpyObj(rows = 16, columns = 24): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k * 0.5).toFixed(5)} ${(y * k * 0.5).toFixed(5)} ${(z * k * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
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

describe("skinned LOD levels per view (ADR 0542 §6)", () => {
  const ROCK = "asset:models/rock.obj";
  let engine: Engine;
  let world: World;
  let rock: ModelMesh;
  let nullEngine: NullEngine;
  let scene: Scene;
  let feature: BabylonFeature;
  let service: VisibilityService;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
      }),
    );
    engine = await Engine.create({ headless: true });
    engines.push(engine);
    await SceneManager.load("s.json");
    world = engine.world as unknown as World;
    [rock] = await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new Scene(nullEngine);
    const factory = await skinningFactory();
    feature = factory({ scene, materials: { slotMaterials: () => () => null } } as unknown as BabylonFeatureHost);
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    eye.fieldOfView = 90;
    service = (await _startWorldService(world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  });
  afterEach(() => {
    feature.dispose();
    scene.dispose();
    nullEngine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  /** A group of size 1 with heights 0.5 / 0.2 / 0.05 (h = 1 / (2 z) for the 90 degree camera: level 1 at z = 2, 2 at z = 4, culled past 10). */
  const skinned = (name: string, z: number): SkinnedMeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    return GameObject.create(`${name}-mesh`, { parent: node }).addComponent(SkinnedMeshRenderer, { mesh: ROCK });
  };
  const viewAt = (key: string, z: number): VisibilityView =>
    makeView({ key, kind: "camera", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
  const frame = () => {
    engine.step(1 / 60);
    feature.sync(world, { view: null, viewCamera: null, ready: true, probeMeshes: () => [] });
  };
  const listOf = (drawing: ReturnType<NonNullable<BabylonFeature["prepareViews"]>>, i: number) => {
    const out: AbstractMesh[] = [];
    drawing!.meshes(i, meshesInto(out));
    return out;
  };
  const triangles = (list: readonly AbstractMesh[]) => list.map((m) => (m as Mesh).getTotalIndices() / 3);
  const tris = (level: number) => rock.lods!.levels[level].triangles;

  it("registers SkinnedMeshRenderer as an LOD member of the visibility stage", () => {
    expect(lodMemberTypes()).toContain(SkinnedMeshRenderer);
    const r = skinned("who", 3);
    expect(r.lodMeshes()).toEqual([rock]);
    expect([r.occlusion, r.castShadows]).toEqual(["auto", true]);
  });

  it("draws the level each view's result gives, as meshes sharing the skinned vertex buffers", () => {
    const r = skinned("hero", 6);
    frame();
    const near = viewAt("a/camera", 0), far = viewAt("b/camera", -4); // z 6: h 0.083 (level 2) from the first, 0.05 (2) from the second
    const closer = viewAt("c/camera", 5.5); // half a unit away: h 1 (level 0)
    const views = [near, far, closer].map((v) => ({ view: null, visibility: v, result: service.select(v) }));
    const drawing = feature.prepareViews!(views, service.main)!;
    expect(drawing).not.toBeNull();
    expect(triangles(listOf(drawing, 2))).toEqual([tris(0)]);
    expect(triangles(listOf(drawing, 0))).toEqual([tris(2)]);
    const lod0 = listOf(drawing, 2)[0] as Mesh, lod2 = listOf(drawing, 0)[0] as Mesh;
    expect(lod0).not.toBe(lod2);
    for (const kind of ["position", "normal", "uv"]) expect(lod2.getVertexBuffer(kind)).toBe(lod0.getVertexBuffer(kind));
    expect(lod2.getTotalVertices()).toBe(lod0.getTotalVertices());
    // Every mesh the views draw is enabled and owned; the level nobody draws is disabled.
    expect([lod0, lod2].map((m) => m.isEnabled(false))).toEqual([true, true]);
    expect(drawing.owns(drawableOf(lod0)) && drawing.owns(drawableOf(lod2))).toBe(true);
    expect([...feature.drawn!()].map((d) => d.component)).toEqual([r]);
    expect(feature.describe!(lod2)?.node).toBe(r.node);
  });

  it("leaves LOD-culled renderers out of the view and casts at the main view's caster level", () => {
    const r = skinned("speck", 30); // h 0.017: culled below 0.05
    frame();
    const view = viewAt("a/camera", 0);
    const result = service.select(view);
    const drawing = feature.prepareViews!([{ view: null, visibility: view, result }], service.main)!;
    expect(listOf(drawing, 0)).toEqual([]);
    expect([...feature.drawn!()]).toEqual([]);
    const casters: AbstractMesh[] = [];
    feature.casters!(meshesInto(casters));
    // A culled group still casts, at its coarsest level, within the shadow distance.
    expect(triangles(casters)).toEqual([tris(2)]);
    r.castShadows = false;
    frame();
    const again = feature.prepareViews!([{ view: null, visibility: view, result: service.select(view) }], service.main)!;
    expect(again).not.toBeNull();
    const none: AbstractMesh[] = [];
    feature.casters!(meshesInto(none));
    expect(none).toEqual([]);
  });

  it("draws level 0 alone, as always, without a visibility stage's result", () => {
    skinned("plain", 6);
    frame();
    const view = viewAt("a/camera", 0);
    expect(feature.prepareViews!([{ view: null, visibility: view, result: null }], null)).toBeNull();
    const meshes = [...feature.drawn!()].flatMap((d) => (d.shape?.kind === "meshes" ? meshesOfIds(d.shape.drawables) : []));
    expect(triangles(meshes as AbstractMesh[])).toEqual([tris(0)]);
  });
});

describe("warming skinned meshes (ADR 0816 §4)", () => {
  const ROCK = "asset:models/warmrock.obj";
  const RED = "asset:materials/red.material.json";
  const content = (...skinned: WarmSkinnedMesh[]): WarmContent => ({ meshes: [], effects: [], worldUI: false, skinned });
  let engine: Engine;
  let world: World;
  let nullEngine: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  let feature: BabylonFeature;
  let factory: (host: BabylonFeatureHost) => BabylonFeature;
  /** The slot requests the feature's draws asked the material library for. */
  let requests: { mesh: string; material: string; materials?: readonly string[] }[];

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/warmrock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(6, 8)).toString("base64")}`,
        "models/late.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(4, 6)).toString("base64")}`,
      }),
    );
    engine = await Engine.create({ headless: true });
    engines.push(engine);
    await SceneManager.load("s.json");
    world = engine.world as unknown as World;
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new Scene(nullEngine);
    camera = new TargetCamera("view", new BVector3(0, 0, -5), scene);
    requests = [];
    factory = await skinningFactory();
    const slotMaterials = (request: { mesh: string; material: string; materials?: readonly string[] }) => {
      requests.push({ mesh: request.mesh, material: request.material, ...(request.materials?.length ? { materials: [...request.materials] } : {}) });
      return () => null;
    };
    feature = factory({ scene, materials: { slotMaterials } } as unknown as BabylonFeatureHost);
  });
  afterEach(() => {
    feature.dispose();
    scene.dispose();
    nullEngine.dispose();
    Assets.clearSources();
  });

  const at = () => Matrix.Compose(new BVector3(1e-5, 1e-5, 1e-5), camera.absoluteRotation, new BVector3(0, 0, -4));
  const build = (item: unknown) => (item as WarmCustom).build(at(), new BVector3(0, 0, -4), camera);
  /** A mesh's vertex layout: each attribute's kind, floats, stride and offset in its buffer. */
  const layout = (m: AbstractMesh) =>
    (m as Mesh)
      .getVerticesDataKinds()
      .sort()
      .map((kind) => {
        const b = (m as Mesh).getVertexBuffer(kind)!;
        return [kind, b.getSize(), b.byteStride, b.byteOffset];
      });

  it("has one item per distinct skinned draw of the content, and none for content without skinned meshes", () => {
    const body = { mesh: ROCK, material: RED, castShadows: true, receiveShadows: true };
    expect(feature.warm!(content())).toEqual([]);
    expect(feature.warm!({ meshes: [], effects: [], worldUI: false })).toEqual([]);
    const items = feature.warm!(content(body, { ...body }, { ...body, castShadows: false }, { ...body, materials: ["", RED] })) as WarmCustom[];
    expect(items).toHaveLength(3);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
    // The same draw again (another load, an activation) has the same key: the warmer draws it once.
    expect((feature.warm!(content(body)) as WarmCustom[])[0]!.key).toBe(items[0]!.key);
  });

  it("draws a skinned mesh as play draws it: the same vertex layout, materials and shadow flags, where the warm-up puts it", () => {
    // What play draws for a renderer with this data.
    const live = GameObject.create("Hero").addComponent(SkinnedMeshRenderer, { mesh: ROCK, material: RED, materials: ["", RED], receiveShadows: false });
    feature.sync(world, { view: null, viewCamera: null, ready: true, probeMeshes: () => [] });
    const played: AbstractMesh[] = [];
    feature.casters!(meshesInto(played));
    expect(played).toHaveLength(1);
    const asked = requests.splice(0);

    const [item] = feature.warm!(content({ mesh: ROCK, material: RED, materials: ["", RED], castShadows: true, receiveShadows: false }));
    const parts = build(item)!;
    expect(parts.meshes).toHaveLength(1);
    const warm = parts.meshes[0]!;
    expect(warm).not.toBe(played[0]);
    expect(scene.meshes).toContain(warm);
    expect(warm.name.startsWith(WARM_PREFIX)).toBe(true); // the variant report and the editor's overlays skip it
    expect(layout(warm)).toEqual(layout(played[0]!));
    expect(warm.getTotalIndices()).toBe((played[0] as Mesh).getTotalIndices());
    expect(requests).toEqual(asked); // the material library was asked for the same slots
    expect([warm.receiveShadows, warm.layerMask, warm.isEnabled()]).toEqual([false, played[0]!.layerMask, true]);
    expect(parts.casters).toEqual([warm]); // drawn into the shadow maps too
    expect(Array.from(warm.getWorldMatrix().m)).toEqual(Array.from(at().m));
    expect(typeof parts.ready()).toBe("boolean");

    // It isn't content: not a caster of the feature's own, not drawn for a node, not described.
    const casters: AbstractMesh[] = [];
    feature.casters!(meshesInto(casters));
    expect(casters).toEqual(played);
    expect([...feature.drawn!()].map((d) => d.component)).toEqual([live]);
    expect(feature.describe!(warm)).toBeNull();

    parts.dispose();
    expect(scene.meshes).not.toContain(warm);
    expect(scene.meshes).toContain(played[0]);
  });

  it("leaves a mesh that doesn't cast out of the shadow maps", () => {
    const [item] = feature.warm!(content({ mesh: ROCK, material: "", castShadows: false, receiveShadows: true }));
    const parts = build(item)!;
    expect(parts.meshes).toHaveLength(1);
    expect(parts.casters ?? []).toEqual([]);
    expect(parts.meshes[0]!.receiveShadows).toBe(true);
    parts.dispose();
  });

  it("is asked again while its model loads", async () => {
    const LATE = "asset:models/late.obj";
    const [item] = feature.warm!(content({ mesh: LATE, material: "", castShadows: true, receiveShadows: true }));
    expect(build(item)).toBeNull();
    await loadMeshes(LATE);
    const parts = build(item)!;
    expect(parts.meshes).toHaveLength(1);
    parts.dispose();
  });

  it("is drawn by the renderer's warm-up in front of the camera and into the shadow maps, then removed", async () => {
    const material = new PBRMaterial("material:red", scene);
    const withMaterial = factory({ scene, materials: { slotMaterials: () => () => material } } as unknown as BabylonFeatureHost);
    const warmer = new PipelineWarmer({
      scene,
      materials: { material: () => material, slotMaterials: () => () => material, isGraph: () => false, fogless: () => false, loading: () => false, instancing: () => "off", warmVariants: () => [] },
    });
    const warmMeshes = () => scene.meshes.filter((m) => m.name.startsWith(WARM_PREFIX));
    let resolved = false;
    const done = warmer.add(withMaterial.warm!(content({ mesh: ROCK, material: RED, castShadows: true, receiveShadows: true }))).then(() => (resolved = true));
    expect(warmer.units).toEqual({ done: 0, total: 1 });
    const casters: AbstractMesh[] = [];
    warmer.beforeRender(camera, casters);
    expect(warmMeshes()).toHaveLength(1);
    expect(casters).toEqual(warmMeshes());
    expect(warmMeshes()[0]!.material).toBe(material);
    const placed = warmMeshes()[0]!.getWorldMatrix();
    expect(BVector3.Distance(placed.getTranslation(), camera.position)).toBeLessThan(camera.minZ * 5);
    expect(placed.m[0]).toBeLessThan(1e-4); // too small to cover a pixel
    scene.activeCamera = camera;
    let frames = 0;
    while (!resolved && frames < 300) {
      scene.render();
      warmer.afterRender();
      frames++;
      await new Promise((r) => setTimeout(r, 2)); // Babylon finishes a compile on a timer
    }
    expect(frames).toBeLessThan(100); // done once drawn ready, not given up on
    await done;
    expect(warmMeshes()).toHaveLength(0);
    expect(warmer.units).toEqual({ done: 1, total: 1 });
    warmer.dispose();
    withMaterial.dispose();
  });

  it("describes a drawn skinned mesh with the warm item that would have warmed it, so play records a miss", () => {
    const r = GameObject.create("Hero").addComponent(SkinnedMeshRenderer, { mesh: ROCK, material: RED, castShadows: true, receiveShadows: false });
    feature.sync(world, { view: null, viewCamera: null, ready: true, probeMeshes: () => [] });
    const casters: AbstractMesh[] = [];
    feature.casters!(meshesInto(casters));
    expect(feature.describe!(casters[0]!)).toMatchObject({ node: r.node, warm: { skinned: { mesh: ROCK, material: RED, castShadows: true, receiveShadows: false } } });
  });
});
