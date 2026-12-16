// ADR 0784 §1: MeshRenderer.distanceField: its default, loaded from a scene, and its Inspector text.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { getFields } from "../core/registry";

let engine: Engine | null = null;
afterEach(() => {
  engine?.dispose();
  engine = null;
});

/** Loads one node carrying a MeshRenderer with the given scene data, and returns it. */
async function load(data: Record<string, unknown>): Promise<MeshRenderer> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [{ id: "n", name: "N", components: [{ type: "engine.MeshRenderer", data }] }] } }));
  engine?.dispose();
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  return GameObject.findObjectOfType(MeshRenderer as never) as MeshRenderer;
}

describe("MeshRenderer.distanceField (ADR 0784 §1)", () => {
  it("defaults to true: every mesh is in the field", () => {
    expect(new MeshRenderer().distanceField).toBe(true);
  });
  it("loads true and false from a scene, and is a Boolean with a tooltip", async () => {
    for (const distanceField of [true, false]) expect((await load({ distanceField })).distanceField).toBe(distanceField);
    const f = getFields(MeshRenderer).find((x) => x.name === "distanceField")!;
    expect(f.type).toBe(Boolean);
    expect(f.options?.description).toMatch(/distance field/);
  });
  it("an older scene without it reads true", async () => {
    expect((await load({ castShadows: false })).distanceField).toBe(true);
  });
});
