import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openAssetDocument } from "../../../editor/assetDocuments";
import { joinPath, openFolderProject, type EditorProject } from "../../../editor/projects";
import { currentProject, status } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import type { MaterialSettings } from "../../../engine/scene/material";
import { useEditorPlugins } from "../../testEditorPlugins";
import { materialsEditorPlugin } from ".";
import { followGraphRename } from "./graphRenames";

const GRAPH = "shaders/a.shadergraph.json";
const SUB = "shaders/b.shadersubgraph.json";
let fs: MemoryFileSystem;
let project: EditorProject;
const json = (path: string) => JSON.parse(String(fs.files.get(joinPath(ROOT, path))));
const put = (path: string, value: unknown) => fs.files.set(joinPath(ROOT, path), JSON.stringify(value, null, 2));

useEditorPlugins([materialsEditorPlugin], "each");

beforeEach(async () => {
  fs = new MemoryFileSystem();
  put("project.json", {});
  put(GRAPH, { format: "myco.shadergraph@1", properties: [{ name: "Tint", type: "color", value: "#ffffff" }], keywords: [{ name: "RIM" }], nodes: [{ id: "output", type: "output", position: [0, 0] }], edges: [] });
  put(SUB, { format: "myco.shadersubgraph@1", outputs: [{ name: "Out", type: "vec4" }], properties: [{ name: "Amount", type: "float", value: 1 }], nodes: [{ id: "output", type: "output", position: [0, 0] }], edges: [] });
  put("materials/a.material.json", { format: "myco.material@1", shader: `asset:${GRAPH}`, properties: { Tint: "#ff0000", Other: 2 }, keywords: { RIM: true } });
  put("materials/other.material.json", { format: "myco.material@1", shader: "asset:shaders/c.shadergraph.json", properties: { Tint: "#00ff00" } });
  put("shaders/user.shadergraph.json", {
    format: "myco.shadergraph@1",
    nodes: [
      { id: "output", type: "output", position: [0, 0] },
      { id: "s", type: "subgraph", position: [0, 0], settings: { subgraph: `asset:./${SUB}` }, inputs: { Amount: 0.5 } },
      { id: "c", type: "constant", position: [0, 0] },
    ],
    edges: [
      { from: "c.out", to: "s.Amount" },
      { from: "s.Out", to: "output.baseColor" },
    ],
  });
  project = await openFolderProject(fs, ROOT);
  currentProject.value = project;
});

afterEach(() => {
  currentProject.value = null;
  status.value = null;
});

describe("following a shader graph's renames (ADR 0618)", () => {
  it("keeps a material's value for a renamed property, and leaves materials drawn with other graphs alone", async () => {
    const changed = await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Colour" });
    expect(changed).toEqual(["materials/a.material.json"]);
    expect(json("materials/a.material.json").properties).toEqual({ Colour: "#ff0000", Other: 2 });
    expect(json("materials/other.material.json").properties).toEqual({ Tint: "#00ff00" });
  });

  it("keeps a material's value for a renamed keyword", async () => {
    await followGraphRename(project, GRAPH, { what: "keyword", from: "RIM", to: "EDGE" });
    expect(json("materials/a.material.json").keywords).toEqual({ EDGE: true });
  });

  it("follows a rename into an open material document's whole history", async () => {
    const doc = openAssetDocument<MaterialSettings>(project, "materials/a.material.json", "material");
    doc.edit({ ...doc.value.peek(), metalness: 0.25 });
    await doc.flush();
    await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Colour" });
    expect(doc.value.peek().properties).toEqual({ Colour: "#ff0000", Other: 2 });
    doc.undo();
    await doc.flush();
    expect(doc.value.peek().properties).toEqual({ Colour: "#ff0000", Other: 2 });
  });

  it("keeps the wires and values of a sub-graph's renamed input in the graphs using it", async () => {
    const changed = await followGraphRename(project, SUB, { what: "property", from: "Amount", to: "Strength" });
    expect(changed).toEqual(["shaders/user.shadergraph.json"]);
    const user = json("shaders/user.shadergraph.json");
    expect(user.nodes[1].inputs).toEqual({ Strength: 0.5 });
    expect(user.edges).toEqual([
      { from: "c.out", to: "s.Strength" },
      { from: "s.Out", to: "output.baseColor" },
    ]);
  });

  it("keeps the wires of a sub-graph's renamed output in the graphs using it", async () => {
    await followGraphRename(project, SUB, { what: "output", from: "Out", to: "Result" });
    expect(json("shaders/user.shadergraph.json").edges).toEqual([
      { from: "c.out", to: "s.Amount" },
      { from: "s.Result", to: "output.baseColor" },
    ]);
  });

  it("keeps the values of a sub-graph's renamed keyword in materials drawn with graphs taking it, through nested sub-graphs (ADR 0659)", async () => {
    const MID = "shaders/mid.shadersubgraph.json";
    put(SUB, { ...json(SUB), keywords: [{ name: "GLOW" }] });
    put(MID, { format: "myco.shadersubgraph@1", outputs: [{ name: "Out", type: "vec4" }], nodes: [{ id: "output", type: "output", position: [0, 0] }, { id: "s", type: "subgraph", position: [0, 0], settings: { subgraph: `asset:${SUB}` } }], edges: [] });
    put("shaders/nested.shadergraph.json", { format: "myco.shadergraph@1", nodes: [{ id: "output", type: "output", position: [0, 0] }, { id: "m", type: "subgraph", position: [0, 0], settings: { subgraph: `asset:${MID}` } }], edges: [] });
    // A graph declaring GLOW itself: its own keyword wins, so its materials' GLOW isn't the sub-graph's.
    put("shaders/own.shadergraph.json", { ...json("shaders/user.shadergraph.json"), keywords: [{ name: "GLOW" }] });
    put("materials/user.material.json", { format: "myco.material@1", shader: "asset:shaders/user.shadergraph.json", keywords: { GLOW: true } });
    put("materials/nested.material.json", { format: "myco.material@1", shader: "asset:shaders/nested.shadergraph.json", keywords: { GLOW: true } });
    put("materials/own.material.json", { format: "myco.material@1", shader: "asset:shaders/own.shadergraph.json", keywords: { GLOW: true } });
    project = await openFolderProject(fs, ROOT);
    currentProject.value = project;
    const changed = await followGraphRename(project, SUB, { what: "keyword", from: "GLOW", to: "SHINE" });
    expect(changed.sort()).toEqual(["materials/nested.material.json", "materials/user.material.json"]);
    expect(json("materials/user.material.json").keywords).toEqual({ SHINE: true });
    expect(json("materials/nested.material.json").keywords).toEqual({ SHINE: true });
    expect(json("materials/own.material.json").keywords).toEqual({ GLOW: true });
  });

  it("lists the script lines still naming a renamed property or keyword, and none for a sub-graph's input (ADR 0659)", async () => {
    fs.files.set(joinPath(ROOT, "scripts/glow.ts"), ['import { Behaviour } from "myco";', "export class Glow extends Behaviour {", '  start() { this.renderer.setMaterialProperty("Tint", "#fff"); }', "  update() { this.mat.setKeyword('RIM', true); this.mat.setFloat(`Tint`, 1); }", '  other() { log("Tint"); }', "}"].join("\n"));
    project = await openFolderProject(fs, ROOT);
    currentProject.value = project;
    await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Colour" });
    expect(status.value?.text).toBe('Renamed property Tint to Colour in a.material.json using a.shadergraph.json. 2 script lines still name property "Tint": scripts aren\'t renamed.');
    expect(status.value?.detail).toBe("materials/a.material.json\nscripts/glow.ts:3\nscripts/glow.ts:4");
    expect(status.value?.action?.label).toBe("Open");
    await followGraphRename(project, GRAPH, { what: "keyword", from: "RIM", to: "EDGE" });
    expect(status.value?.text).toContain('scripts/glow.ts:4 still names keyword "RIM"');
    status.value = null;
    await followGraphRename(project, SUB, { what: "property", from: "Tint", to: "Other" });
    expect(status.value).toBeNull();
  });

  it("lists the clips and timelines still animating a renamed property on a MeshRenderer, not rewriting them (ADR 0661)", async () => {
    const track = (component: string, field: string) => ({ kind: "color", target: { nodePath: "Body", component, field }, curves: [[[0, 1]], [], [], []] });
    put("anim/pulse.anim.json", { format: "myco.anim-source@1", name: "Pulse", duration: 1, tracks: [track("engine.MeshRenderer", "material.Tint")] });
    put("anim/slot.anim.json", { format: "myco.anim-source@1", name: "Slot", duration: 1, tracks: [track("engine.MeshRenderer", "materials[1].Tint")] });
    put("anim/show.timeline.json", { format: "myco.timeline@1", name: "Show", duration: 1, tracks: [track("engine.MeshRenderer", "material.Tint")] });
    put("anim/other.anim.json", { format: "myco.anim-source@1", name: "Other", duration: 1, tracks: [track("engine.MeshRenderer", "material.Tinted"), track("game.Light", "material.Tint")] });
    project = await openFolderProject(fs, ROOT);
    currentProject.value = project;
    await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Colour" });
    expect(status.value?.text).toBe('Renamed property Tint to Colour in a.material.json using a.shadergraph.json. 3 animations may still animate property "Tint": animations aren\'t renamed.');
    expect(status.value?.detail).toBe("materials/a.material.json\nanim/pulse.anim.json\nanim/show.timeline.json\nanim/slot.anim.json");
    expect(status.value?.action?.label).toBe("Open");
    expect(json("anim/pulse.anim.json").tracks[0].target.field).toBe("material.Tint");
    // Keywords aren't animatable, and a sub-graph's input is no material property.
    status.value = null;
    await followGraphRename(project, GRAPH, { what: "keyword", from: "Tint", to: "X" });
    expect(status.value).toBeNull();
    await followGraphRename(project, SUB, { what: "property", from: "Tint", to: "Other" });
    expect(status.value).toBeNull();
  });

  it("changes nothing for a rename to the same name or one no file uses", async () => {
    expect(await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Tint" })).toEqual([]);
    expect(await followGraphRename(project, GRAPH, { what: "property", from: "Missing", to: "Found" })).toEqual([]);
  });
});
