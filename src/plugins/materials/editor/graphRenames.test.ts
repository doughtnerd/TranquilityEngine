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

  it("changes nothing for a rename to the same name or one no file uses", async () => {
    expect(await followGraphRename(project, GRAPH, { what: "property", from: "Tint", to: "Tint" })).toEqual([]);
    expect(await followGraphRename(project, GRAPH, { what: "property", from: "Missing", to: "Found" })).toEqual([]);
  });
});
