// ADR 0784 §4 (T24): each field instance row gets the colours its renderer draws: a material asset's colour and
// emission, a script's Material values and property overrides over them, terrain rows their layers' colour; a steady frame
// changes nothing, and a script changing a colour changes the row the next frame.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Color, Engine, GameObject, Material } from "../../index";
import type { DistanceField } from "../distanceField";
import { fakeImages, imageUrl } from "../gi/fakeImages.testSupport";
import { GI_MATERIAL } from "../gi/layout";
import { MeshRenderer } from "../components";
import { DistanceFieldFeed } from "./distanceFieldFeed";
import { GiMaterialFeed, TERRAIN_ALBEDO } from "./giMaterialFeed";

const engines: Engine[] = [];
const feeds: GiMaterialFeed[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  for (const f of feeds.splice(0)) f.dispose();
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
});

const silentField = { setInstances() {}, setMeshField() {}, setHeightmap() {} } as unknown as DistanceField;

async function setup() {
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  Assets.addSource(
    Assets.fromObject({
      "red.material.json": { format: "myco.material@1", color: "#ff0000" },
      "glow.material.json": { format: "myco.material@1", color: "#000000", emission: "#ffffff", emissionIntensity: 4 },
    }),
  );
  const rows = new DistanceFieldFeed(silentField, 64);
  const gi = new GiMaterialFeed();
  feeds.push(gi);
  const frame = () => {
    rows.update(engine.world);
    gi.update(rows);
  };
  return { engine, rows, gi, frame };
}

const albedo = (gi: GiMaterialFeed, row: number) => [0, 1, 2].map((i) => +gi.table.f32[row * GI_MATERIAL.WORDS + GI_MATERIAL.ALBEDO + i]!.toFixed(3));
const emission = (gi: GiMaterialFeed, row: number) => [0, 1, 2].map((i) => +gi.table.f32[row * GI_MATERIAL.WORDS + GI_MATERIAL.EMISSIVE + i]!.toFixed(3));

function cube(material = "") {
  const r = GameObject.create("cube").addComponent(MeshRenderer);
  r.mesh = "builtin:cube";
  r.material = material;
  return r;
}

describe("GI's material feed (ADR 0784 §4, T24)", () => {
  it("gives each row its renderer's material colour and emission, white for the default material", async () => {
    const { gi, frame } = await setup();
    cube();
    cube("red.material.json");
    cube("glow.material.json");
    frame();
    expect(albedo(gi, 0)).toEqual([1, 1, 1]);
    expect(albedo(gi, 1)).toEqual([1, 0, 0]);
    expect(albedo(gi, 2)).toEqual([0, 0, 0]);
    expect(emission(gi, 2)).toEqual([4, 4, 4]);
    expect(emission(gi, 0)).toEqual([0, 0, 0]);
  });

  it("changes nothing on a steady frame, and follows a script's Material and property overrides", async () => {
    const { gi, frame } = await setup();
    const r = cube("red.material.json");
    frame();
    gi.table.takeChanges();
    frame();
    expect(gi.table.changedCount).toBe(0);

    Material.shared("red.material.json").setColor("color", Color.from("#00ff00"));
    frame();
    expect(albedo(gi, 0)).toEqual([0, 1, 0]);
    expect(gi.table.changedCount).toBe(1);
    gi.table.takeChanges();

    r.setMaterialProperty("emission", Color.from("#ffffff"));
    frame();
    expect(emission(gi, 0)).toEqual([1, 1, 1]);

    r.material = "glow.material.json";
    frame();
    expect(albedo(gi, 0)).toEqual([0, 0, 0]);
  });

  it("follows a change the frame it's made in a city of rows, and looks at nothing on a steady frame", async () => {
    // More rows than a frame used to compare in turn: a change reaches every row it touches the same frame.
    const { gi, frame } = await setup();
    const shared = Material.shared("red.material.json"); // made before the rows, so its changes are a watched Material's
    const cubes = Array.from({ length: 4500 }, () => cube("red.material.json"));
    frame();
    const last = cubes.length - 1;
    expect(albedo(gi, last)).toEqual([1, 0, 0]);
    gi.table.takeChanges();
    for (let i = 0; i < 3; i++) frame();
    expect(gi.table.changedCount).toBe(0);

    shared.setColor("color", Color.from("#0000ff"));
    frame();
    expect(gi.table.changedCount).toBe(cubes.length);
    expect(albedo(gi, 0)).toEqual([0, 0, 1]);
    expect(albedo(gi, last)).toEqual([0, 0, 1]);
    gi.table.takeChanges();

    // The renderer's material, properties, slot Material and a slot's own Material's values, each picked up the frame it changes.
    const r = cubes[last - 7]!;
    const row = last - 7;
    r.material = "glow.material.json";
    frame();
    expect(emission(gi, row)).toEqual([4, 4, 4]);
    r.setMaterialProperty("emissionIntensity", 2);
    frame();
    expect(emission(gi, row)).toEqual([2, 2, 2]);
    r.clearMaterialProperties();
    r.material = "red.material.json";
    frame();
    expect(albedo(gi, row)).toEqual([0, 0, 1]);
    r.setSharedMaterial(0, Material.shared("glow.material.json"));
    frame();
    expect(emission(gi, row)).toEqual([4, 4, 4]);
    const own = r.getMaterialInstance(0);
    frame();
    own.setColor("emission", Color.from("#ff0000"));
    gi.table.takeChanges();
    frame();
    expect(emission(gi, row)).toEqual([4, 0, 0]);
    expect(gi.table.changedCount).toBe(1);
    gi.table.takeChanges();
    frame();
    expect(gi.table.changedCount).toBe(0);
  });

  describe("a material's texture (ADR 0821 gap 15)", () => {
    // Half red, half black: its mean in linear light is half red.
    const painted = () => ({ "paint.png": imageUrl([255, 0, 0, 255, 0, 0, 0, 255]), "painted.material.json": { format: "myco.material@1", color: "#ffffff", texture: "paint.png" } });

    it("multiplies the row's colour by its mean once that is known, and a World made later has it on its first frame", async () => {
      const images = fakeImages();
      const { gi, frame } = await setup();
      Assets.addSource(Assets.fromObject(painted()));
      cube("painted.material.json");
      frame();
      expect(albedo(gi, 0)).toEqual([1, 1, 1]); // white until the mean is known
      await vi.waitFor(() => {
        frame();
        expect(albedo(gi, 0)).toEqual([0.5, 0, 0]);
      });
      expect(images.decodes).toBe(1);

      // Another World drawing the same project (a playtest, a scene loaded again): its rows start with the mean.
      const later = new GiMaterialFeed();
      feeds.push(later);
      const rows = new DistanceFieldFeed(silentField, 64);
      rows.update(engines[0]!.world);
      later.update(rows);
      expect(albedo(later, 0)).toEqual([0.5, 0, 0]);
      await new Promise((r) => setTimeout(r, 20));
      expect(images.decodes).toBe(1);
    });

    it("keeps its mean when another asset changes: the row doesn't go back to white", async () => {
      const images = fakeImages();
      const { gi, frame } = await setup();
      Assets.addSource(Assets.fromObject(painted()));
      cube("painted.material.json");
      await vi.waitFor(() => {
        frame();
        expect(albedo(gi, 0)).toEqual([0.5, 0, 0]);
      });
      Assets.notifyChanged("scenes/main.scene.json");
      frame();
      expect(albedo(gi, 0)).toEqual([0.5, 0, 0]);
      await new Promise((r) => setTimeout(r, 20));
      frame();
      expect(albedo(gi, 0)).toEqual([0.5, 0, 0]);
      expect(images.decodes).toBe(1);
    });
  });

  it("gives a terrain's row its layers' colour, and follows it when the colour changes", async () => {
    const { gi, rows, frame } = await setup();
    const map = { heights: new Float32Array(4), columns: 2, rows: 2, cell: 1 };
    const place = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    rows.setTerrain("land", place, map, [0.2, 0.3, 0.1]);
    frame();
    expect(albedo(gi, 0)).toEqual([0.2, 0.3, 0.1]);
    rows.setTerrain("land", place, map, [0.4, 0.1, 0.1]);
    frame();
    expect(albedo(gi, 0)).toEqual([0.4, 0.1, 0.1]);
    rows.setTerrain("land", place, map, null);
    frame();
    expect(albedo(gi, 0)).toEqual([TERRAIN_ALBEDO, TERRAIN_ALBEDO, TERRAIN_ALBEDO]);
  });

  it("gives a row left by its renderer the terrain's dull ground", async () => {
    const { engine, gi, frame } = await setup();
    const a = cube("red.material.json");
    cube("red.material.json");
    frame();
    GameObject.destroy(a.node);
    engine.step(1 / 60); // destruction lands at the frame's end
    frame();
    // The row the destroyed renderer held is free (or terrain): not red.
    expect(albedo(gi, 0)).toEqual([TERRAIN_ALBEDO, TERRAIN_ALBEDO, TERRAIN_ALBEDO]);
    expect(albedo(gi, 1)).toEqual([1, 0, 0]);
  });
});
