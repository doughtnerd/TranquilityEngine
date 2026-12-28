// Where the old renderer's shader names stand in a project's files (task D22; `shaderAssetNames.ts`): what is one of them
// by WGSL's scopes, and the file and line each is told by.
import { describe, expect, it } from "vitest";
import { oldNameSites } from "./shaderAssetNames";

const graph = (nodes: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ format: "myco.shadergraph@1", nodes, edges: [], ...extra });
const custom = (id: string, fn: Record<string, unknown>): unknown => ({ id, type: "customFunction", position: [0, 0], function: { name: "F", inputs: [], outputs: [], ...fn } });

const none = (): unknown => undefined;

describe("the old renderer's names in a project's files", () => {
  it("finds a shader asset's by the line of its own WGSL, in a file or inline, two on a line and a name once a line", () => {
    const code = "fn surface() {\n  let p = scene.view * finalWorld; let q = scene.view;\n  let e = scene . vEyePosition.xyz;\n}";
    const found = oldNameSites({ format: "myco.shader@1", wgsl: "asset:s/a.wgsl" }, "s/a.shader.json", true, [], (path) => (path === "s/a.wgsl" ? code : undefined));
    expect(found).toEqual([
      { name: "scene.view", at: "s/a.wgsl:2", rewritten: true },
      { name: "finalWorld", at: "s/a.wgsl:2", rewritten: true },
      { name: "scene.vEyePosition", at: "s/a.wgsl:3", rewritten: true },
    ]);
    expect(oldNameSites({ format: "myco.shader@1", wgsl: { code } }, "s/a.shader.json", true, [], none)[0]!.at).toBe("s/a.shader.json (line 2 of its WGSL)");
  });

  it("leaves a name in a comment, a name the code declares and a member of its own struct", () => {
    const code = ["// scene.view", "/* finalWorld\n uniforms.uMycoTime */", "fn f(scene: S) -> f32 {", "  let finalWorld = 1.0;", "  return scene.view + finalWorld + box.scene.view;", "}"].join("\n");
    expect(oldNameSites({ format: "myco.shader@1", wgsl: { code } }, "s/a.shader.json", true, [], none)).toEqual([]);
  });

  it("tells the frame's names from those it has nothing for", () => {
    const code = "fn f() {\n  _ = scene.ambient + mesh.world + vertexOutputs.position + fragmentInputs.vMycoUv + uniforms.uMycoMainLightDir + mycoL2DColor;\n  _ = uniforms.Gain + uniforms.uMycoResolution;\n}";
    const found = oldNameSites({ format: "myco.shader@1", wgsl: { code } }, "s/a.shader.json", true, [], none);
    expect(found.filter((s) => !s.rewritten).map((s) => s.name)).toEqual(["scene.ambient", "mesh.world", "vertexOutputs.position", "fragmentInputs.vMycoUv", "uniforms.uMycoMainLightDir", "mycoL2DColor"]);
    expect(found.filter((s) => s.rewritten).map((s) => s.name)).toEqual(["uniforms.uMycoResolution"]);
  });

  it("finds a Custom Function's, inline by its node or in its file, and a sub-graph's; a port of the name is the function's own", () => {
    const files: Record<string, unknown> = {
      "g/f.wgsl": "o = 1.0;\no = finalWorld[0].x;",
      "g/sub.shadersubgraph.json": { format: "myco.shadersubgraph@1", nodes: [custom("deep", { wgsl: "_ = scene.view;" })], edges: [], outputs: [] },
    };
    const raw = graph([custom("own", { inputs: [{ name: "scene", type: "float" }], outputs: [{ name: "finalWorld", type: "float" }], wgsl: "finalWorld = scene.view;" }), custom("inline", { wgsl: "\n\n_ = fragmentInputs.vNormalW;" }), custom("filed", { outputs: [{ name: "o", type: "float" }], file: "asset:g/f.wgsl" })]);
    expect(oldNameSites(raw, "g/a.shadergraph.json", false, ["g/f.wgsl", "g/sub.shadersubgraph.json"], (path) => files[path])).toEqual([
      { name: "fragmentInputs.vNormalW", at: 'g/a.shadergraph.json (line 3 of node "inline"\'s WGSL)', rewritten: true },
      { name: "finalWorld", at: "g/f.wgsl:2", rewritten: true },
      { name: "scene.view", at: 'g/sub.shadersubgraph.json (line 1 of node "deep"\'s WGSL)', rewritten: true },
    ]);
  });
});
