import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../index";
import { defaultImportSettings, formatImportSettings, parseImportSettings } from "../scene/importSettings";
import { colorHex, defaultMaterialSettings, formatMaterial, parseMaterial } from "../scene/material";
import { beginMeshLookups, endMeshLookups, loadMeshes, loadModel, meshesIfLoaded, meshTriangles } from "../scene/models";

const file = (path: string) => readFileSync(new URL(`../../../samples/playground3d/${path}`, import.meta.url));
const dataUrl = (path: string) => `data:application/octet-stream;base64,${file(path).toString("base64")}`;

function useAssets(extra: Record<string, unknown> = {}) {
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "models/crate.obj": dataUrl("models/crate.obj"),
      "models/crate.mtl": dataUrl("models/crate.mtl"),
      "models/robot.fbx": dataUrl("models/robot.fbx"),
      ...extra,
    }),
  );
}

const bounds = (geometry: { boundingBox: { min: { toArray(): number[] }; max: { toArray(): number[] } } | null }) => ({
  min: geometry.boundingBox!.min.toArray().map((n) => +n.toFixed(4)),
  max: geometry.boundingBox!.max.toArray().map((n) => +n.toFixed(4)),
});

describe("model assets (ADR 0044)", () => {
  beforeEach(() => useAssets());

  it("loads an OBJ with its MTL as one mesh with the library's material", async () => {
    const [crate] = await loadMeshes("asset:models/crate.obj");
    expect(crate.name).toBe("Crate");
    expect(bounds(crate.geometry!)).toEqual({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
    expect(crate.materials).toHaveLength(1);
    const m = crate.materials![0] as unknown as { type: string; color: { r: number } };
    expect(m.type).toBe("MeshStandardMaterial"); // converted to the default lit material
    expect(m.color.r).toBeGreaterThan(0.4);
    expect(meshTriangles(crate).indices.length).toBe(36); // six quads
  });

  it("loads an FBX's meshes in model space with unique names, and picks one with #name", async () => {
    expect((await loadModel("models/robot.fbx")).meshes.map((m) => m.name)).toEqual(["Body", "Head"]);
    const [head] = await loadMeshes("asset:models/robot.fbx#Head#model");
    expect(bounds(head.geometry!)).toEqual({ min: [-0.25, 1.25, -0.25], max: [0.25, 1.75, 0.25] }); // its place in the file is baked in
    expect(meshesIfLoaded("asset:models/robot.fbx")?.map((m) => m.name)).toEqual(["Body", "Head"]);
  });

  it("applies the sidecar's scale and up axis, and loads again when the sidecar changes", async () => {
    useAssets({ "models/robot.fbx.meta.json": { format: "myco.import@1", scale: 2, upAxis: "z" } });
    const [head] = await loadMeshes("asset:models/robot.fbx#Head#model");
    // Z up: the file's +Y becomes the engine's -Z; scale 2.
    expect(bounds(head.geometry!)).toEqual({ min: [-0.5, -0.5, -3.5], max: [0.5, 0.5, -2.5] });
  });

  it("reports meshes still loading as null and missing ones as empty", async () => {
    useAssets({ "models/fresh.obj": dataUrl("models/crate.obj") }); // a model no other test has loaded
    expect(meshesIfLoaded("asset:models/fresh.obj")).toBeNull();
    await loadMeshes("asset:models/fresh.obj");
    expect(meshesIfLoaded("asset:models/fresh.obj")).toHaveLength(1);
    expect(meshesIfLoaded("asset:models/fresh.obj#Nope")).toEqual([]);
    expect(meshesIfLoaded("asset:models/missing.obj")).toEqual([]);
    expect(meshesIfLoaded("builtin:sphere")?.[0].name).toBe("sphere");
    expect(meshesIfLoaded("builtin:teapot")).toEqual([]);
  });

  it("answers a reference the same list while its model is the same, one mesh of it and an empty answer too (H9)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await loadMeshes("asset:models/robot.fbx");
    for (const ref of ["asset:models/robot.fbx", "asset:models/robot.fbx#Head", "asset:models/robot.fbx#Head#model", "asset:models/robot.fbx#Nope", "asset:models/none.fbx", "builtin:nope", ""]) {
      const list = meshesIfLoaded(ref);
      expect(list, ref).not.toBeNull();
      expect(meshesIfLoaded(ref), ref).toBe(list);
    }
    expect(meshesIfLoaded("asset:models/robot.fbx#Head")).toHaveLength(1);
  });

  it("keeps an FBX material's emissive factor when it converts it to the default lit material", async () => {
    // A quad with a Phong material glowing orange at EmissiveFactor 2 (ASCII FBX 7.4, written for this test).
    const fbx = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}
Objects:  {
\tGeometry: 10, "Geometry::Quad", "Mesh" {
\t\tVertices: *12 {
\t\t\ta: 0,0,0,1,0,0,1,1,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *4 {
\t\t\ta: 0,1,2,-4
\t\t}
\t\tGeometryVersion: 124
\t}
\tModel: 20, "Model::Quad", "Mesh" {
\t\tVersion: 232
\t}
\tMaterial: 30, "Material::Glow", "" {
\t\tVersion: 102
\t\tShadingModel: "phong"
\t\tProperties70:  {
\t\t\tP: "EmissiveColor", "Color", "", "A",1,1,0
\t\t\tP: "EmissiveFactor", "Number", "", "A",2
\t\t}
\t}
}
Connections:  {
\tC: "OO",20,0
\tC: "OO",10,20
\tC: "OO",30,20
}
`;
    useAssets({ "models/glow.fbx": `data:application/octet-stream;base64,${Buffer.from(fbx).toString("base64")}` });
    const [quad] = (await loadModel("models/glow.fbx")).meshes;
    expect(quad.surfaces[0].name).toBe("Glow");
    expect(quad.surfaces[0].emissive?.map((c) => +c.toFixed(4))).toEqual([2, 2, 0]);
  });
});

describe("FBX names (ADR 0599)", () => {
  // Two "Arm" groups side by side, each holding a quad; the left quad's material has no name, the right one's is
  // called "Material 1" (ASCII FBX 7.4, written for this test).
  const fbx = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}
Objects:  {
\tGeometry: 10, "Geometry::Quad", "Mesh" {
\t\tVertices: *12 {
\t\t\ta: 0,0,0,1,0,0,1,1,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *4 {
\t\t\ta: 0,1,2,-4
\t\t}
\t\tGeometryVersion: 124
\t}
\tModel: 40, "Model::Arm", "Null" {
\t\tVersion: 232
\t\tProperties70:  {
\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",-2,0,0
\t\t}
\t}
\tModel: 41, "Model::Arm", "Null" {
\t\tVersion: 232
\t\tProperties70:  {
\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",2,0,0
\t\t}
\t}
\tModel: 20, "Model::Left", "Mesh" {
\t\tVersion: 232
\t}
\tModel: 21, "Model::Right", "Mesh" {
\t\tVersion: 232
\t}
\tMaterial: 30, "Material::", "" {
\t\tVersion: 102
\t\tShadingModel: "phong"
\t}
\tMaterial: 31, "Material::Material 1", "" {
\t\tVersion: 102
\t\tShadingModel: "phong"
\t}
}
Connections:  {
\tC: "OO",40,0
\tC: "OO",41,0
\tC: "OO",20,40
\tC: "OO",21,41
\tC: "OO",10,20
\tC: "OO",10,21
\tC: "OO",30,20
\tC: "OO",31,21
}
`;
  beforeEach(() => useAssets({ "models/arms.fbx": `data:application/octet-stream;base64,${Buffer.from(fbx).toString("base64")}` }));

  it("keeps sibling nodes that share a name apart: the first keeps it, the next gets a free one", async () => {
    const model = await loadModel("models/arms.fbx");
    expect(model.nodes?.map((n) => [n.name, n.path.join("/"), n.pose.position.map((v) => Math.round(v) + 0)])).toEqual([
      ["Arm", "", [2, 0, 0]], // x mirrored into the engine's handedness (ADR 0164)
      ["Arm_2", "", [-2, 0, 0]],
    ]);
    expect(model.meshes.map((m) => [m.name, m.path?.join("/")])).toEqual([
      ["Left", "Arm"],
      ["Right", "Arm_2"],
    ]);
  });

  it("names an unnamed material with a Material N the file doesn't already use", async () => {
    const model = await loadModel("models/arms.fbx");
    const names = model.meshes.map((m) => m.surfaces[0].name);
    expect(names[1]).toBe("Material 1"); // the file's own
    expect(names[0]).toMatch(/^Material \d+$/);
    expect(names[0]).not.toBe("Material 1");
  });
});

describe("mesh lookup passes", () => {
  beforeEach(() => useAssets());

  it("answers a reference the same for a whole pass, and reads the sources again after it", async () => {
    const before = await loadMeshes("asset:models/crate.obj");
    beginMeshLookups();
    beginMeshLookups(); // passes nest
    expect(meshesIfLoaded("asset:models/crate.obj")).toEqual(before);
    // The model is replaced during the pass (a sidecar written): the pass still answers what it resolved first.
    Assets.addSource(Assets.fromObject({ "models/crate.obj.meta.json": { format: "myco.import@1", scale: 3 } }));
    expect(meshesIfLoaded("asset:models/crate.obj")).toEqual(before);
    endMeshLookups();
    expect(meshesIfLoaded("asset:models/crate.obj")).toEqual(before); // the inner end doesn't forget
    endMeshLookups();
    // After the pass: the new sidecar is seen, the model loads again.
    expect(meshesIfLoaded("asset:models/crate.obj")).toBeNull();
    const [scaled] = await loadMeshes("asset:models/crate.obj");
    expect(bounds(scaled.geometry!)).toEqual({ min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5] });
  });
});

describe("model import settings (ADR 0044)", () => {
  it("reads and writes scale, up axis and normals, skipping bad values", () => {
    const { settings, problems } = parseImportSettings({ format: "myco.import@1", scale: 0.01, upAxis: "z", normals: "calculate" });
    expect(problems).toEqual([]);
    expect([settings.scale, settings.upAxis, settings.normals]).toEqual([0.01, "z", "calculate"]);
    expect(formatImportSettings(settings)).toBe('{\n  "format": "myco.import@1",\n  "scale": 0.01,\n  "upAxis": "z",\n  "normals": "calculate"\n}\n');
    const bad = parseImportSettings({ format: "myco.import@1", scale: -1, upAxis: "x" });
    expect(bad.problems).toHaveLength(2);
    expect(bad.settings.scale).toBe(defaultImportSettings().scale);
  });
});

describe("material assets (ADR 0043)", () => {
  it("parse with defaults, report bad values and write only what differs", () => {
    const { settings, problems } = parseMaterial({ format: "myco.material@1", color: "#ff000080", metalness: 2, roughness: 0.25, texture: "asset:t.png", tiling: [2, 2] });
    expect(problems).toEqual(['material: "metalness" should be a number from 0 to 1; using the default.']);
    expect(colorHex(settings.color)).toBe("#ff000080");
    expect(settings.roughness).toBe(0.25);
    expect(formatMaterial(settings)).toBe('{\n  "format": "myco.material@1",\n  "color": "#ff000080",\n  "texture": "asset:t.png",\n  "tiling": [2, 2],\n  "roughness": 0.25\n}\n');
    expect(formatMaterial(defaultMaterialSettings())).toBe('{\n  "format": "myco.material@1"\n}\n');
    expect(() => parseMaterial({ format: "other" })).toThrow(/unknown format/);
  });
});
