// ADR 0780 §1.7: PostProcessing's `sharpening`, the temporal upscaler's RCAS strength per camera: its default, loading
// it from a scene at every strength, and the Inspector's tooltip.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import { PostProcessing } from "../render/components";
import { getFields } from "../core/registry";

describe("PostProcessing.sharpening", () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it("defaults to 0.25 (FSR 2's and the record's default)", () => {
    expect(new PostProcessing().sharpening).toBe(0.25);
  });

  it("loads from a scene: off, part way and full", async () => {
    for (const sharpening of [0, 0.6, 1]) {
      Assets.clearSources();
      Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [{ id: "cam", name: "Camera", components: [{ type: "engine.PostProcessing", data: { sharpening } }] }] } }));
      engine = await Engine.create({ headless: true });
      await SceneManager.load("s.json");
      expect(GameObject.findObjectOfType(PostProcessing)!.sharpening).toBe(sharpening);
      engine.dispose();
      engine = null;
    }
  });

  it("is a number field with a tooltip saying what it does and where it applies", () => {
    const f = getFields(PostProcessing).find((x) => x.name === "sharpening")!;
    expect(f).toBeDefined();
    expect(f.options?.description).toMatch(/sharpens/);
    expect(f.options?.description).toMatch(/TAA/);
  });
});
