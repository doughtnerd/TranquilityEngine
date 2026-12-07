// ADR 0695: layers as in Unity. The project's layer table (`render.layers`), `GameObject.layer`, `LayerMask`'s helpers,
// scene and prefab files (a node's `layer`, an instance's override, `cullingMask` fields), and what the Babylon backend
// makes of them: every mesh a node draws carries its layer's bit, a light's culling mask decides what it lights, and a
// mesh no feature owns is on Default. Run headless, the Babylon part on NullEngine through a thumbnail renderer's sync.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { RUNTIME_SETTINGS } from "../core/settings";
import { Assets, Camera, Engine, GameObject, LayerMask, Light, SceneManager } from "../index";
import { MeshRenderer, SpriteRenderer } from "../render/components";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { EDITOR_LAYER_MASK } from "../render/babylon/editorContext";
import { cameraLayerMask } from "../render/babylon/layerMasks";
import { loadPluginFeatures } from "../render/babylon/featureSet";

const LAYERS = ["Default", "TransparentFX", "", "", "Water", "UI", "", "", "Arcade"];

describe("the layer table (ADR 0695)", () => {
  const parse = (layers: unknown) => RUNTIME_SETTINGS.render.parse(layers === undefined ? {} : { layers });

  it("defaults to Default alone and keeps slots by number", () => {
    expect(parse(undefined).value.layers).toEqual(["Default"]);
    const { value, problems } = parse(LAYERS);
    expect(problems).toEqual([]);
    expect(value.layers).toEqual(LAYERS);
  });

  it("reports a renamed Default, a repeated name, a slot that isn't a name and more than 31 slots", () => {
    expect(parse(["Ground"]).problems.map((p) => p.field)).toEqual(["render.layers.0"]);
    expect(parse(["Ground"]).value.layers[0]).toBe("Default");
    expect(parse(["Default", "A", "A"]).problems.map((p) => p.field)).toEqual(["render.layers.2"]);
    const odd = parse(["Default", 3]);
    expect(odd.problems.map((p) => p.field)).toEqual(["render.layers.1"]);
    expect(odd.value.layers).toEqual(["Default", ""]);
    const long = parse(["Default", ...Array.from({ length: 31 }, (_, i) => `L${i}`)]);
    expect(long.problems.map((p) => p.field)).toEqual(["render.layers"]);
    expect(long.value.layers).toHaveLength(31);
    expect(parse("Water").value.layers).toEqual(["Default"]);
  });
});

describe("layers in a World (ADR 0695)", () => {
  let engine: Engine;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "empty.scene.json": { format: "myco.scene@1", nodes: [] },
        "prefabs/screen.prefab.json": {
          format: "myco.scene@1",
          nodes: [
            { id: "root", name: "Screen", layer: 8, components: [{ type: "engine.Transform" }] },
            { id: "cam", name: "Cam", parent: "root", layer: 8, components: [{ type: "engine.Transform" }, { type: "engine.Camera", data: { cullingMask: 256 } }] },
          ],
        },
        "s.scene.json": {
          format: "myco.scene@1",
          nodes: [
            { id: "plain", name: "Plain", components: [{ type: "engine.Transform" }, { type: "engine.Camera" }, { type: "engine.Light" }] },
            { id: "water", name: "Water", layer: 4, components: [{ type: "engine.Transform" }] },
            { id: "bad", name: "Bad", layer: 40, components: [{ type: "engine.Transform" }] },
            { id: "kept", prefab: "prefabs/screen.prefab.json" },
            { id: "moved", prefab: "prefabs/screen.prefab.json", layer: 5, overrides: [{ target: ["cam"], layer: 0 }, { target: ["cam"], component: "engine.Camera", field: "cullingMask", value: -2 }] },
          ],
        },
      }),
    );
    engine = await Engine.create({ headless: true, project: { render: { layers: LAYERS } } });
    await SceneManager.load("empty.scene.json");
  });
  afterEach(() => engine.dispose());

  it("LayerMask names layers from the project's table, as Unity's", () => {
    expect(LayerMask.nameToLayer("Water")).toBe(4);
    expect(LayerMask.nameToLayer("Nope")).toBe(-1);
    expect(LayerMask.nameToLayer("")).toBe(-1);
    expect(LayerMask.layerToName(8)).toBe("Arcade");
    expect(LayerMask.layerToName(2)).toBe("");
    expect(LayerMask.layerToName(31)).toBe("");
    expect(LayerMask.getMask("Water", "UI", "Nope")).toBe((1 << 4) | (1 << 5));
    expect(LayerMask.getMask()).toBe(LayerMask.nothing);
    expect(LayerMask.contains(LayerMask.everything, 30)).toBe(true);
    expect(LayerMask.contains(LayerMask.getMask("Water"), 5)).toBe(false);
    expect(LayerMask.contains(-1, 31)).toBe(false); // bit 31 is the editor's, never a layer
  });

  it("a node starts on Default, takes layers 0 to 30, and refuses anything else", () => {
    const n = GameObject.create("n");
    expect(n.layer).toBe(0);
    n.layer = LayerMask.nameToLayer("Arcade");
    expect(n.layer).toBe(8);
    for (const bad of [-1, 31, 1.5, Number.NaN]) expect(() => (n.layer = bad), String(bad)).toThrow(RangeError);
    expect(n.layer).toBe(8);
    const child = GameObject.create("child", { parent: n });
    expect(child.layer).toBe(0); // not inherited
  });

  it("cameras and lights draw and light every layer until told otherwise", () => {
    const n = GameObject.create("c");
    expect(n.addBehavior(Camera).cullingMask).toBe(LayerMask.everything);
    expect(n.addBehavior(Light).cullingMask).toBe(LayerMask.everything);
  });

  it("scene and prefab files carry a node's layer, an instance's own and its overrides; missing is Default and Everything", async () => {
    const scene = await SceneManager.load("s.scene.json");
    const find = (path: string[]) => {
      let node = scene.children.find((c) => c.id === path[0])!;
      for (const name of path.slice(1)) node = node.children.find((c) => c.name === name)!;
      return node;
    };
    const plain = find(["plain"]);
    expect(plain.layer).toBe(0);
    expect(plain.getBehavior(Camera)!.cullingMask).toBe(-1);
    expect(plain.getBehavior(Light)!.cullingMask).toBe(-1);
    expect(find(["water"]).layer).toBe(4);
    expect(find(["bad"]).layer).toBe(0); // not a layer: warned, left on Default
    expect(find(["kept"]).layer).toBe(8);
    expect(find(["kept", "Cam"]).layer).toBe(8);
    expect(find(["kept", "Cam"]).getBehavior(Camera)!.cullingMask).toBe(1 << 8);
    expect(find(["moved"]).layer).toBe(5);
    expect(find(["moved", "Cam"]).layer).toBe(0);
    expect(find(["moved", "Cam"]).getBehavior(Camera)!.cullingMask).toBe(-2);
  });
});

describe("layers on the Babylon backend (ADR 0695)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let renderer: BabylonRenderer;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true, project: { render: { layers: LAYERS } } });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    renderer = BabylonRenderer.forThumbnail(babylon, World.require().settings, [], { studio: null });
  });
  afterEach(() => {
    renderer.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const sync = () => renderer.sync(World.require());
  /** A renderer with the features the World's content needs (as thumbnails load them), synced until it has loaded. */
  async function settle(drawPolicy: "batched" | "perObject" = "perObject"): Promise<void> {
    renderer.dispose();
    renderer = BabylonRenderer.forThumbnail(babylon, World.require().settings, await loadPluginFeatures(World.require()), { studio: null });
    renderer.setPolicy({ drawPolicy });
    for (let i = 0; i < 100; i++) {
      sync();
      if (renderer.contentReady()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  const meshes = (prefix: string) => renderer.scene.meshes.filter((m) => m.name.startsWith(prefix) && m.isEnabled());

  it("a MeshRenderer's meshes carry its node's layer, and follow it to another", async () => {
    const node = GameObject.create("prop");
    node.layer = 4;
    node.addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    const other = GameObject.create("other");
    other.addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    await settle();
    expect(meshes("mesh:prop").map((m) => m.layerMask)).toEqual([1 << 4]);
    expect(meshes("mesh:other").map((m) => m.layerMask)).toEqual([1]);
    node.layer = 8;
    sync();
    expect(meshes("mesh:prop").map((m) => m.layerMask)).toEqual([1 << 8]);
    expect(meshes("mesh:other").map((m) => m.layerMask)).toEqual([1]);
  });

  it("a sprite drawn alone carries its node's layer", async () => {
    const a = GameObject.create("a");
    a.addBehavior(SpriteRenderer);
    await settle("perObject");
    expect(meshes("sprite:a").map((m) => m.layerMask)).toEqual([1]);
    a.layer = 8;
    sync();
    expect(meshes("sprite:a").map((m) => m.layerMask)).toEqual([1 << 8]);
  });

  it("batched sprites split by layer, each run on its layer", async () => {
    const a = GameObject.create("a");
    a.addBehavior(SpriteRenderer);
    const b = GameObject.create("b");
    b.addBehavior(SpriteRenderer);
    await settle("batched");
    expect(meshes("sprites:").map((m) => m.layerMask)).toEqual([1]); // one run: same material, order and layer
    b.layer = 8;
    sync();
    expect(meshes("sprites:").map((m) => m.layerMask).sort((x, y) => x - y)).toEqual([1, 1 << 8]);
  });

  it("a light lights the layers of its culling mask", () => {
    const n = GameObject.create("sun");
    const light = n.addBehavior(Light, { type: "directional" });
    sync();
    const babylonLight = () => renderer.scene.lights.find((l) => l.name === "light:sun") as BabylonLight;
    expect([babylonLight().includeOnlyWithLayerMask, babylonLight().excludeWithLayerMask]).toEqual([0, 0]); // every mesh
    light.cullingMask = LayerMask.getMask("Water", "Arcade");
    sync();
    expect([babylonLight().includeOnlyWithLayerMask, babylonLight().excludeWithLayerMask]).toEqual([(1 << 4) | (1 << 8), 0]);
    light.cullingMask = LayerMask.nothing;
    sync();
    expect(babylonLight().excludeWithLayerMask).toBe(-1);
  });

  it("a mesh no feature puts on a layer is on Default before it draws", () => {
    const loose = new Mesh("loose", renderer.scene);
    const kept = new Mesh("kept", renderer.scene);
    kept.layerMask = 1 << 5;
    sync();
    expect(loose.layerMask).toBe(1);
    expect(kept.layerMask).toBe(1 << 5);
  });

  it("a view's camera draws its culling mask's layers; the scene view adds the editor's bit and its Layers menu", () => {
    expect(cameraLayerMask(-1, false, -1)).toBe(0x7fffffff);
    expect(cameraLayerMask(1 << 8, false, 0)).toBe(1 << 8); // the Layers menu is the scene view's only
    expect(cameraLayerMask(-1, true, -1)).toBe(-1);
    expect(cameraLayerMask(-1, true, ~(1 << 4))).toBe((0x7fffffff & ~(1 << 4)) | EDITOR_LAYER_MASK);
    expect(cameraLayerMask(0, false, -1) & EDITOR_LAYER_MASK).toBe(0); // game cameras never see the grid
  });
});
