// ADR 0785's editor entries, driven through the editor's own interfaces: the `lensflare` and `diffusion` asset kinds (New…
// entries, documents, edits written to the file, undo, the pickers that list them) and the Planar Reflection Probe and
// Lens Flare Create entries.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../engine";
import { ASSET_FIELD_KINDS } from "../engine/core/registry";
import { LENS_FLARE_FORMAT, parseLensFlare, type LensFlareAsset } from "../engine/scene/lensFlare";
import { DIFFUSION_PROFILE_FORMAT, parseDiffusionProfile, type DiffusionProfileAsset } from "../engine/scene/diffusionProfile";
import { materialsEditorPlugin } from "../plugins/materials/editor";
import { patchProfile } from "../plugins/materials/editor/diffusionProfileEditorLogic";
import { assetsForKinds } from "./assetFieldKinds";
import { kindCreators } from "./assetKindHost";
import { assetKinds } from "./contributions";
import { addElement, patchElement } from "./lensFlareEditorLogic";
import { kindAssetCreator, kindTemplate, newNodeKinds } from "./nodeKinds";
import { openSceneFile } from "./project";
import { editor, openAssetDocument } from "./sdk";
import { activatePlugin, deactivatePlugin } from "./sdk/plugins";
import { closeTestProject, DEMO_SCENE, demoAssets, demoSettings, insertNew, openTestProject, useCoreAssetKinds } from "./testing";
import { Color } from "../engine/core/color";

useCoreAssetKinds();

beforeEach(() => activatePlugin(materialsEditorPlugin));
afterEach(() => {
  deactivatePlugin(materialsEditorPlugin.manifest.name);
  closeTestProject();
});

describe("the lens flare kind (ADR 0785 §4.2)", () => {
  it("is a core kind with an Inspector editor, a New Lens Flare entry under Rendering, and fields that take its files", () => {
    const kind = assetKinds.get("lensflare")!;
    expect(kind.extensions).toEqual([".lensflare.json"]);
    expect(kind.referencedAs).toEqual(["lensflare"]);
    expect(kind.inspector).toBeTypeOf("function");
    expect(kindCreators().find((c) => c.kind === "lensflare")).toMatchObject({ label: "New Lens Flare", category: "Rendering" });
    expect(assetsForKinds(["lensflare"], ["a.png", "flares/sun.lensflare.json"])).toEqual(["flares/sun.lensflare.json"]);
  });

  it("loads its Inspector view", async () => {
    expect(await assetKinds.get("lensflare")!.inspector!()).toBeTypeOf("function");
  });

  it("creates a file holding the engine's default flare (in flares/ when the project has it), that reads back clean", async () => {
    const { project } = await openTestProject({ "flares/old.lensflare.json": "{}" });
    const path = await editor.assets.create("lensflare");
    expect(path).toBe("flares/New Lens Flare.lensflare.json");
    const read = parseLensFlare(project.assets.get(path!));
    expect(read.problems).toEqual([]);
    expect(read.flare.elements.map((e) => e.type)).toEqual(["circle", "polygon", "ring"]);
    expect(editor.assets.kindOf(path!)).toBe("lensflare");
  });

  it("writes each edit to the file as one undo step, and undo and redo write it again", async () => {
    const { project } = await openTestProject({});
    const path = (await editor.assets.create("lensflare"))!;
    const doc = openAssetDocument<LensFlareAsset>(project, path, "lensflare");
    doc.edit(addElement(doc.value.peek(), "image"), { label: "Add lens flare element" });
    doc.edit(patchElement(doc.value.peek(), 3, { texture: "images/ghost.png", count: 5, distribution: "curve", tint: Color.from("#ff0000") }));
    await doc.flush();
    let written = parseLensFlare(project.assets.get(path)).flare.elements;
    expect(written).toHaveLength(4);
    expect(written[3]).toMatchObject({ type: "image", texture: "images/ghost.png", count: 5, distribution: "curve" });
    expect(written[3]!.tint.toHex()).toBe("#ff0000");
    doc.undo();
    await doc.flush();
    written = parseLensFlare(project.assets.get(path)).flare.elements;
    expect(written[3]).toMatchObject({ type: "image", texture: "", count: 1 });
    doc.undo();
    await doc.flush();
    expect(parseLensFlare(project.assets.get(path)).flare.elements).toHaveLength(3);
    doc.redo();
    await doc.flush();
    expect(parseLensFlare(project.assets.get(path)).flare.elements).toHaveLength(4);
    expect((project.assets.get(path) as { format: string }).format).toBe(LENS_FLARE_FORMAT);
  });
});

describe("the diffusion profile kind (ADR 0785 §5)", () => {
  it("is the Materials plugin's, referenced as diffusion, with a New Diffusion Profile entry under Rendering", () => {
    const kind = assetKinds.get("diffusion")!;
    expect(kind.extensions).toEqual([".diffusion.json"]);
    expect(kind.referencedAs).toEqual(["diffusion"]);
    expect(kind.inspector).toBeTypeOf("function");
    expect(kindCreators().find((c) => c.kind === "diffusion")).toMatchObject({ label: "New Diffusion Profile", category: "Rendering" });
  });

  it("is one of the engine's known field kinds, as lensflare is", () => {
    expect(ASSET_FIELD_KINDS).toEqual(expect.arrayContaining(["lensflare", "diffusion"]));
  });

  it("loads its Inspector view", async () => {
    expect(await assetKinds.get("diffusion")!.inspector!()).toBeTypeOf("function");
  });

  it("leaves with its plugin", () => {
    deactivatePlugin(materialsEditorPlugin.manifest.name);
    expect(assetKinds.get("diffusion")).toBeUndefined();
    expect(kindCreators().some((c) => c.kind === "diffusion")).toBe(false);
  });

  it("creates the skin defaults, lists the file in a profile picker after the built-ins, and writes edits and undo", async () => {
    const { project } = await openTestProject({ "materials/old.material.json": "{}" });
    const path = (await editor.assets.create("diffusion"))!;
    expect(path).toBe("materials/New Diffusion Profile.diffusion.json");
    const first = parseDiffusionProfile(project.assets.get(path));
    expect(first.problems).toEqual([]);
    expect(first.profile.multiplier).toBe(3);
    expect(assetsForKinds(["diffusion"], project.files)).toEqual(["builtin:diffusion/skin", "builtin:diffusion/foliage", "builtin:diffusion/wax", path]);

    const doc = openAssetDocument<DiffusionProfileAsset>(project, path, "diffusion");
    doc.edit(patchProfile(doc.value.peek(), { multiplier: 8, transmission: "thin", texturingMode: "prePostScatter", thicknessRange: [0.1, 0.4], scatteringColor: Color.from("#6fae3c") }));
    await doc.flush();
    const written = parseDiffusionProfile(project.assets.get(path));
    expect(written.problems).toEqual([]);
    expect(written.profile).toMatchObject({ multiplier: 8, transmission: "thin", texturingMode: "prePostScatter", thicknessRange: [0.1, 0.4] });
    expect(written.profile.scatteringColor.toHex()).toBe("#6fae3c");
    expect((project.assets.get(path) as { format: string }).format).toBe(DIFFUSION_PROFILE_FORMAT);
    doc.undo();
    await doc.flush();
    expect(parseDiffusionProfile(project.assets.get(path)).profile.multiplier).toBe(3);
  });
});

describe("the Create menu entries (ADR 0785)", () => {
  it("offers Planar Reflection Probe and Lens Flare under Light", () => {
    const light = newNodeKinds().filter((k) => k.category === "Light").map((k) => k.label);
    expect(light).toEqual(expect.arrayContaining(["Planar Reflection Probe", "Lens Flare"]));
  });

  it("makes a planar probe node with its component at the default size", () => {
    const t = kindTemplate("planar-reflection-probe", [1, 2, 3], true)!;
    expect(t.name).toBe("Planar Reflection Probe");
    expect(t.components).toEqual([
      { type: "engine.Transform", data: { position: [1, 2, 3] } },
      { type: "engine.PlanarReflectionProbe", data: {} },
    ]);
    expect(kindAssetCreator("planar-reflection-probe")).toBeUndefined();
  });

  it("makes a lens flare node on a point light, naming the flare asset when there is one", () => {
    const bare = kindTemplate("lens-flare", [0, 4, 0], true)!;
    expect(bare.components!.map((c) => c.type)).toEqual(["engine.Transform", "engine.Light", "engine.LensFlare"]);
    expect(bare.components![1]!.data).toEqual({ type: "point" });
    expect(bare.components![2]!.data).toEqual({});
    expect(kindTemplate("lens-flare", [0, 0, 0], true, "asset:flares/a.lensflare.json")!.components![2]!.data).toEqual({ flare: "asset:flares/a.lensflare.json" });
  });

  it("writes a new lens flare asset first for a Lens Flare node, and the node uses it", async () => {
    const { project } = await openTestProject({});
    const make = kindAssetCreator("lens-flare")!;
    expect(make).toBeTypeOf("function");
    const path = await make();
    expect(path).toBe("New Lens Flare.lensflare.json");
    expect(parseLensFlare(project.assets.get(path!)).flare.elements).toHaveLength(3);
  });

  it("inserts both nodes into a scene, with the right components", async () => {
    const engine = await Engine.create({ headless: true, kind: "editor", project: demoSettings(), assets: demoAssets() });
    try {
      openSceneFile(engine, DEMO_SCENE);
      const scene = editor.scene.peekOpen()!;
      const probe = scene.doc.node(insertNew(scene, "planar-reflection-probe"));
      expect(probe.components!.map((c) => c.type)).toEqual(["engine.Transform", "engine.PlanarReflectionProbe"]);
      const flare = scene.doc.node(insertNew(scene, "lens-flare", { asset: "asset:flares/a.lensflare.json" }));
      expect(flare.components!.map((c) => c.type)).toEqual(["engine.Transform", "engine.Light", "engine.LensFlare"]);
      expect(flare.components![2]!.data).toEqual({ flare: "asset:flares/a.lensflare.json" });
    } finally {
      engine.dispose();
    }
  });
});
