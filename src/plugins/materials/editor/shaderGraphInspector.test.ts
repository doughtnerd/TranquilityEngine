// The shader graph's Inspector summary (ADR 0047): it names the graph's target as the Shader Graph toolbar does.
import type { VNode } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { joinPath, openFolderProject } from "../../../editor/projects";
import { currentProject } from "../../../editor/state";
import { MemoryFileSystem, ROOT } from "../../../editor/testing";
import { useEditorPlugins } from "../../testEditorPlugins";
import { materialsEditorPlugin } from ".";
import { ShaderGraphInspector } from "./MaterialInspector";

useEditorPlugins([materialsEditorPlugin], "each");

afterEach(() => {
  currentProject.value = null;
});

/** Every string in a rendered tree (components are not rendered). */
function texts(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  return texts((node as VNode<{ children?: unknown }>).props.children);
}

describe("ShaderGraphInspector", () => {
  it.each([
    ["lit", "Lit, opaque"],
    ["physical", "Physical, opaque"],
    ["sprite-lit", "Sprite Lit, opaque"],
    ["sprite-unlit", "Sprite Unlit, opaque"],
    ["fog", "Fog; 1 nodes"], // ADR 0676: no surface or sides
  ])("names a %s graph's target", async (target, summary) => {
    const fs = new MemoryFileSystem();
    fs.files.set(joinPath(ROOT, "project.json"), "{}");
    fs.files.set(joinPath(ROOT, "shaders/a.shadergraph.json"), JSON.stringify({ format: "myco.shadergraph@1", target, nodes: [{ id: "output", type: "output", position: [0, 0] }], edges: [] }));
    currentProject.value = await openFolderProject(fs, ROOT);
    const shown = texts(ShaderGraphInspector({ path: "shaders/a.shadergraph.json" }));
    expect(shown.some((t) => t.startsWith(summary))).toBe(true);
  });
});
