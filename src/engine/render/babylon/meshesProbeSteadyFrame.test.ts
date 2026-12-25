// W2-A (CPU pass 3's open list): a steady frame of the mesh feature allocates nothing in the mesh feature or the material
// library when renderers draw classic (listed again every frame), refuse decals, reflect a probe, or animate their own
// copy (an animated sign's emission, as the night city's holograms do). Before, over these 240 frames: about 1.7 MB in
// `resync` and 1.6 MB in the library's `ownMaterials` (a renderer with property overrides was worked out anew every sync),
// 1.5 MB in `allDrawables` and 0.3 MB in `prepareViews` (generators, iterators and records for each renderer listed
// again), 0.2 MB in `probeCopies.copy` (a string key and a closure context a call), 0.2 MB in `assetMaterials.get` (a
// closure context a call), strings in `_sharedIfAny` and `isStampCurrent`, and about 0.15 MB in the model lookups each
// sync makes (`loadModel`'s paths and closure context, `sidecarValue`, built-in meshes' names). Measured with V8's sampling heap profiler
// on Babylon's NullEngine; the same frames still draw what they drew, and an animated sign's probe copy follows it.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { cameraView, makeView } from "../visibility/views";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import { Refill } from "./refill";
import { meshesInto } from "./featureIds.testSupport";

/** A small sphere as an OBJ (latitude-longitude grid), so the import makes LOD levels. */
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
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(i, i + columns + 1, i + 1));
      if (r < rows - 1) lines.push(f(i + 1, i + columns + 1, i + columns + 2));
    }
  }
  return `${lines.join("\n")}\n`;
}

const ROCK = "asset:models/rock.obj";
const THIN = "asset:materials/thin.material.json";
const OFF = "asset:materials/off.material.json";
const HOLO = "asset:materials/holo.material.json";
/** The mesh feature, the material library with the parts a sync asks (`materialLibrary.ts`'s helpers), and the model lookups. */
const FILES = /render\/(babylon\/(meshes|meshBatches|viewChoices|refill|materialLibrary|assetMaterials|probeCopies|rendererCopies|copyTextures|materialCopies|scriptMaterials|modelMaterials)|materialResolution|Material|meshRenderer)\.ts|scene\/(assetPath|shaderGraph|shaderAsset|material|models|Assets|importSettings)\.ts/;

/** Sampled bytes a frame the animated slot overrides' residue may come to (12 copies): about 600 measured, 5.4 KB before. */
const SLOT_RESIDUE_BYTES = 1024;

describe("a steady frame of classic, decal-refusing, probe-reflecting and animated renderers (W2-A, zero allocation)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(sphereObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" },
        "materials/off.material.json": { format: "myco.material@1", color: "#0000ff", instancing: "off" },
        // The night city's hologram signs (`holo_*.material.json`), animated through `emission` (its `NeonSign`).
        "materials/holo.material.json": { format: "myco.material@1", color: "#ffffff", alphaMode: "blend", reactive: 0.5, doubleSided: true, roughness: 1, emission: "#a24bff", emissionIntensity: 4 },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    // One probe's capture over the whole street (x < 100): what `BabylonProbes.lookup` gives, a new hit each time.
    const capture = new Texture("probe.png", scene);
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: true, version: 0, lookup: (x) => (x < 100 ? { texture: capture, intensity: 0.75, blend: null } : null) } });
  });
  afterEach(() => {
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  it("allocates nothing in the mesh feature or the material library, draws the same, and a sign's probe copy follows it", async () => {
    const camera = GameObject.create("eye").addComponent(Camera);
    camera.projection = "perspective";
    camera.fieldOfView = 90;
    for (let i = 0; i < 30; i++) {
      // Thin-batched and auto renderers at several levels (thin per pass, listed again only when a view chooses anew).
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 10) - 5, 0, 2 + (i % 7) * 1.5);
      const g = node.addComponent(LODGroup);
      g.levels = [0.5, 0.2, 0.05];
      g.size = 1;
      g.fade = "none";
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: ROCK, ...(i % 3 === 0 ? { material: THIN } : {}) });
    }
    const signs: MeshRenderer[] = [];
    for (let i = 0; i < 10; i++) {
      // Classic renderers (a mesh each, listed again every frame), decal refusers, and animated signs.
      GameObject.create(`classic${i}`).addBehavior(MeshRenderer, { mesh: ROCK, material: OFF }).node.transform!.position.set(i - 5, 1, 3);
      const refuser = GameObject.create(`refuser${i}`).addBehavior(MeshRenderer, { mesh: ROCK, receiveDecals: false });
      refuser.node.transform!.position.set(i - 5, 1.5, 4);
      const sign = GameObject.create(`sign${i}`).addBehavior(MeshRenderer, { mesh: "builtin:cube", material: HOLO, castShadows: false });
      sign.node.transform!.position.set(i - 5, 2, 3);
      sign.setMaterialProperty("emission", new Color(1, 0, 1, 1));
      signs.push(sign);
    }
    const s = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const main = cameraView(camera, 1080, 1080);
    const side = makeView({ key: "side/camera", kind: "camera", position: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 540, heightPx: 540, persistent: true, occlusion: false });
    const views: { view: null; visibility: typeof main; result: FeatureView["result"] }[] = [
      { view: null, visibility: main, result: null },
      { view: null, visibility: side, result: null },
    ];
    const casterFill = new Refill<AbstractMesh>();
    const fills = [new Refill<AbstractMesh>(), new Refill<AbstractMesh>()];
    const lists = fills.map((f) => f.items);
    const casters = casterFill.items;
    /** One frame as the renderer runs it: the World, the sync, each view's visibility, the lists, the casters. */
    const frame = (): void => {
      engine.step(1 / 60);
      feature.sync(engine.world);
      views[0]!.result = s.select(main);
      views[1]!.result = s.select(side);
      const drawing = feature.prepareViews(views, s.main)!;
      for (let k = 0; k < 2; k++) {
        fills[k]!.begin();
        drawing.meshes(k, meshesInto(fills[k]!));
        fills[k]!.end();
      }
      casterFill.begin();
      feature.casters(meshesInto(casterFill));
      casterFill.end();
    };
    const drawn = () => lists.map((l) => l.map((m) => `${m.name}:${(m as Mesh).thinInstanceCount ?? 0}`).sort().join(",")).join(" | ") + ` | casters ${casters.length}`;
    // Each sign's probe copy: a copy of its own copy (`…:signN`), reflecting the capture.
    const probeCopyOf = (i: number) => scene.materials.filter((m) => m.name.endsWith(`:sign${i}:probe`)) as PBRMaterial[];
    const ownCopyOf = (i: number) => scene.materials.find((m) => m.name.endsWith(`:sign${i}`)) as PBRMaterial;

    // Signs flicker during the warm-up, as the night city's do (a step every few frames), then hold.
    const flicker = new Color(0, 0, 0, 1);
    for (let i = 0; i < 20000; i++) {
      if (i % 5 === 0 && i < 10000) {
        flicker.r = (i % 3) / 2;
        signs[i % signs.length]!.setMaterialProperty("emission", flicker);
      }
      frame(); // once-a-frame code reaches V8's optimising tier (earlier tiers box values and iterators)
    }
    const before = drawn();
    expect(lists[0]!.length).toBeGreaterThan(0);
    expect(casters.length).toBeGreaterThan(0);
    expect(before).toMatch(/mesh:classic\d/); // the classic ones draw meshes of their own
    expect(probeCopyOf(3)).toHaveLength(1);
    const materials = scene.materials.length;

    const files = FILES;
    const measure = () => allocationsIn(files, () => {
      for (let i = 0; i < 240; i++) frame();
    });
    // Measured again while a run shows something: V8 optimising mid-run allocates once, a per-frame allocation every time.
    let found = await measure();
    for (let i = 0; i < 4 && found.length; i++) {
      await new Promise((r) => setTimeout(r, 50)); // a busy machine optimises later
      for (let j = 0; j < 2000; j++) frame();
      found = await measure();
    }
    expect(found).toEqual([]);
    expect(drawn()).toBe(before);
    expect(scene.materials.length).toBe(materials); // nothing made or remade

    // A sign's next step: its own copy takes the value in place, and its probe copy follows it in the same sync.
    const copy = probeCopyOf(3)[0]!;
    const was = copy.emissiveColor.clone();
    signs[3]!.setMaterialProperty("emission", new Color(0, 1, 0, 1));
    frame();
    expect(probeCopyOf(3)).toEqual([copy]);
    expect(copy.emissiveColor.equals(was)).toBe(false);
    expect(copy.emissiveColor.equals(ownCopyOf(3).emissiveColor)).toBe(true);
    expect(copy.environmentIntensity).toBe(0.75);
    expect(scene.materials.length).toBe(materials);
    expect(drawn()).toBe(before);
  }, 120_000);
  // W2-A's open list: a slot override an animation sets every frame (`materials[0].roughness`, ADR 0371) takes its copy
  // again each sync (`applySlotOverrides`), and the copy's probe copy follows it. Before, over these 240 frames: the
  // overrides' Map iterator and its entries, a closure, a record of the numbers, and the renderer copies' list of the
  // override names (the texture-transform warning's test) each time: about 5.4 KB a frame. Left: Babylon's own accessors
  // putting the copy back to its base (a decorated property's getter is one closure shared by every property, so its
  // keyed load is megamorphic and boxes each number it reads), about 600 bytes a frame for the 12 copies; bounded here.
  it("allocates next to nothing taking an animated slot override again each frame, its probe copy following", async () => {
    const camera = GameObject.create("eye").addComponent(Camera);
    camera.projection = "perspective";
    const rocks: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const r = GameObject.create(`rock${i}`).addBehavior(MeshRenderer, { mesh: ROCK });
      r.node.transform!.position.set(i - 3, 0, 3);
      r.setMaterialProperty("roughness", 0.5, 0);
      rocks.push(r);
    }
    const s = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const main = cameraView(camera, 1080, 1080);
    const views: { view: null; visibility: typeof main; result: FeatureView["result"] }[] = [{ view: null, visibility: main, result: null }];
    const fill = new Refill<AbstractMesh>();
    let t = 0;
    const frame = (): void => {
      // An animation's track: a new value every frame, on each rock's slot 0.
      const v = 0.3 + 0.1 * (t++ & 3);
      for (let i = 0; i < rocks.length; i++) rocks[i]!.setMaterialProperty("roughness", v, 0);
      engine.step(1 / 60);
      feature.sync(engine.world);
      views[0]!.result = s.select(main);
      const drawing = feature.prepareViews(views, s.main)!;
      fill.begin();
      drawing.meshes(0, meshesInto(fill));
      fill.end();
    };
    for (let i = 0; i < 20000; i++) frame();
    const copyOf = (i: number) => scene.materials.find((m) => m.name.endsWith(`:rock${i}:0`)) as PBRMaterial;
    const probeOf = (i: number) => scene.materials.find((m) => m.name.endsWith(`:rock${i}:0:probe`)) as PBRMaterial | undefined;
    expect(copyOf(2)).toBeDefined();
    expect(probeOf(2)).toBeDefined();
    const materials = scene.materials.length;
    const measure = () => allocationsIn(/render\/babylon\/(materialOverrides|rendererCopies|probeCopies)\.ts/, () => {
      for (let i = 0; i < 240; i++) frame();
    });
    // Babylon's boxing, seen in the functions that put a copy back to its base (`applyParallaxOverrides` when V8 doesn't
    // inline it into `overrideBuiltin`: `parallaxScaleBias`'s getter and setter); everything else: nothing.
    const residue = (e: [string, number]) => /^materialOverrides\.ts:(overrideBuiltin|applySlotOverrides|applyParallaxOverrides):/.test(e[0]);
    const residueBytes = (all: [string, number][]) => all.filter(residue).reduce((n, e) => n + e[1], 0);
    const excess = (all: [string, number][]) => all.some((e) => !residue(e)) || residueBytes(all) > 240 * SLOT_RESIDUE_BYTES;
    let found = await measure();
    for (let i = 0; i < 4 && excess(found); i++) {
      await new Promise((r) => setTimeout(r, 50)); // a busy machine optimises later
      for (let j = 0; j < 2000; j++) frame();
      found = await measure();
    }
    expect(found.filter((e) => !residue(e))).toEqual([]);
    expect(residueBytes(found)).toBeLessThanOrEqual(240 * SLOT_RESIDUE_BYTES);
    expect(scene.materials.length).toBe(materials); // taken again in place, nothing made
    frame();
    expect(copyOf(2).roughness).toBeCloseTo(0.3 + 0.1 * ((t - 1) & 3));
    expect(probeOf(2)!.roughness).toBeCloseTo(copyOf(2).roughness ?? Number.NaN);
  }, 120_000);
});
