// ADR 0674, 0690 §8, 0781 §5, 0784 §11, 0782, 0783 §10: the View menu's draw modes; the cluster and distance field views offered only where they draw.
import { describe, expect, it } from "vitest";
import { drawModeChoices } from "./drawModes";


describe("the View menu's draw modes", () => {
  it("lists shaded, overdraw, the lightmap views and the cluster views, in order", () => {
    expect(drawModeChoices(null, null, null, null).map((m) => [m.mode, m.label])).toEqual([
      ["none", "Shaded"],
      ["overdraw", "Transparent overdraw"],
      ["lightmapDensity", "Lightmap texel density"],
      ["lightmapCharts", "Lightmap charts"],
      ["lightmapBaked", "Baked lighting"],
      ["clusters", "Clusters"],
      ["clusterTriangles", "Cluster triangles"],
      ["clusterLevels", "Cluster LOD levels"],
      ["fieldDistance", "Distance field"],
      ["fieldMeshes", "Distance field meshes"],
      ["fieldUpdate", "Distance field updates"],
      ["vsmLevel", "Shadow levels"],
      ["vsmPage", "Shadow pages"],
      ["vsmCache", "Shadow page cache"],
      ["vsmPool", "Shadow page pools"],
      ["vsmRays", "Shadow rays"],
      ["lightsComplexity", "Light complexity"],
      ["lightsPicked", "Lights picked"],
      ["lightsListed", "Light lists"],
      ["lightsTrace", "Light rays"],
      ["lightsNoisy", "Lights before denoising"],
      ["lightsHistory", "Light history"],
      ["lightsRatio", "Light shadow ratio"],
      ["lightsReference", "Lights reference"],
      ["giScene", "GI scene"],
      ["giWorldProbes", "GI world probes"],
      ["giScreenProbes", "GI screen probes"],
      ["giTrace", "GI rays"],
      ["giDiffuse", "GI diffuse"],
      ["giSpecular", "GI specular"],
      ["giHistory", "GI history"],
      ["giReflectionRays", "GI reflection rays"],
      ["giReference", "GI reference"],
      ["planarVisibility", "Planar reflection culling"],
      ["planarProbes", "Planar reflection probes"],
    ]);
  });

  it("offers every mode where clusters draw (WebGPU)", () => {
    expect(drawModeChoices(null, null, null, null).every((m) => m.unavailable === null)).toBe(true);
    expect(drawModeChoices(null, null, null, null).find((m) => m.mode === "clusterLevels")!.title).toMatch(/level of detail/);
  });

  it("disables the cluster views alone where they can't draw (WebGL2), with the reason as their tooltip", () => {
    const reason = "Clusters draw on WebGPU only; this view uses WebGL2.";
    const modes = drawModeChoices(reason, null, null, null);
    const cluster = modes.filter((m) => m.mode.startsWith("cluster"));
    expect(cluster.map((m) => [m.unavailable, m.title])).toEqual([
      [reason, reason],
      [reason, reason],
      [reason, reason],
    ]);
    expect(modes.filter((m) => !m.mode.startsWith("cluster")).every((m) => m.unavailable === null)).toBe(true);
  });

  it("disables the distance field views alone where the field can't run, with the reason as their tooltip", () => {
    const reason = "The distance field views need WebGPU.";
    const modes = drawModeChoices(null, reason, null, null);
    const field = modes.filter((m) => m.mode.startsWith("field"));
    expect(field.map((m) => [m.mode, m.unavailable, m.title])).toEqual([
      ["fieldDistance", reason, reason],
      ["fieldMeshes", reason, reason],
      ["fieldUpdate", reason, reason],
    ]);
    expect(modes.filter((m) => !m.mode.startsWith("field")).every((m) => m.unavailable === null)).toBe(true);
    // Both reasons at once: each group carries its own.
    const both = drawModeChoices("no clusters", "no field", null, null);
    expect(both.find((m) => m.mode === "clusters")!.unavailable).toBe("no clusters");
    expect(both.find((m) => m.mode === "fieldUpdate")!.unavailable).toBe("no field");
    expect(both.find((m) => m.mode === "overdraw")!.unavailable).toBeNull();
  });

  it("offers the distance field views where the field runs, with their own tooltips", () => {
    const modes = drawModeChoices(null, null, null, null);
    expect(modes.find((m) => m.mode === "fieldDistance")!.title).toMatch(/global distance field/);
    expect(modes.find((m) => m.mode === "fieldMeshes")!.title).toMatch(/no field/);
    expect(modes.find((m) => m.mode === "fieldUpdate")!.title).toMatch(/merged this frame/);
  });

  it("disables the virtual shadow maps views alone where they can't run, with the reason as their tooltip (ADR 0782, T18)", () => {
    const reason = "Virtual shadow maps run on WebGPU only.";
    const modes = drawModeChoices(null, null, reason, null);
    const vsm = modes.filter((m) => m.mode.startsWith("vsm"));
    expect(vsm.map((m) => [m.mode, m.unavailable, m.title])).toEqual(["vsmLevel", "vsmPage", "vsmCache", "vsmPool", "vsmRays"].map((mode) => [mode, reason, reason]));
    expect(modes.filter((m) => !m.mode.startsWith("vsm")).every((m) => m.unavailable === null)).toBe(true);
    // Where they run, each says what its colours mean.
    const on = drawModeChoices("no clusters", "no field", null, null);
    expect(on.find((m) => m.mode === "vsmCache")!.title).toMatch(/green kept from an earlier frame, red drawn this frame, yellow/);
    expect(on.find((m) => m.mode === "vsmRays")!.unavailable).toBeNull();
  });

  it("disables the many-lights views and reference mode alone where the pass can't run, with the reason as their tooltip (ADR 0783, T24)", () => {
    const reason = "The many-lights pass runs on WebGPU only.";
    const modes = drawModeChoices(null, null, null, reason);
    const lights = modes.filter((m) => m.mode.startsWith("lights"));
    expect(lights.map((m) => m.mode)).toEqual(["lightsComplexity", "lightsPicked", "lightsListed", "lightsTrace", "lightsNoisy", "lightsHistory", "lightsRatio", "lightsReference"]);
    expect(lights.every((m) => m.unavailable === reason && m.title === reason)).toBe(true);
    expect(modes.filter((m) => !m.mode.startsWith("lights")).every((m) => m.unavailable === null)).toBe(true);
    // Where the pass runs, each says what its colours mean, whatever the other groups' reasons.
    const on = drawModeChoices("no clusters", "no field", "no vsm", null);
    expect(on.find((m) => m.mode === "lightsTrace")!.title).toMatch(/red blocked on screen, green clear on screen, blue a virtual shadow map, cyan the distance field, magenta nothing knew/);
    expect(on.find((m) => m.mode === "lightsReference")!.title).toMatch(/64 frames/);
    expect(on.filter((m) => m.mode.startsWith("lights")).every((m) => m.unavailable === null)).toBe(true);
  });

  it("disables dynamic GI's views alone where GI can't run, with the reason as their tooltip", () => {
    const reason = "Dynamic GI runs on WebGPU only.";
    const modes = drawModeChoices(null, null, null, null, reason);
    expect(modes.filter((m) => m.mode.startsWith("gi")).every((m) => m.unavailable === reason && m.title === reason)).toBe(true);
    expect(modes.filter((m) => !m.mode.startsWith("gi")).every((m) => m.unavailable === null)).toBe(true);
  });

  it("disables planar reflections' views alone where they can't draw, with the reason as their tooltip (ADR 0785, T25)", () => {
    const reason = "The planar reflection views draw on WebGPU only.";
    const modes = drawModeChoices(null, null, null, null, null, reason);
    const planar = modes.filter((m) => m.mode.startsWith("planar"));
    expect(planar.map((m) => m.mode)).toEqual(["planarVisibility", "planarProbes"]);
    expect(planar.every((m) => m.unavailable === reason && m.title === reason)).toBe(true);
    expect(modes.filter((m) => !m.mode.startsWith("planar")).every((m) => m.unavailable === null)).toBe(true);
    // Where they draw, each says what its colours mean, whatever the other groups' reasons.
    const on = drawModeChoices("a", "b", "c", "d", "e", null);
    expect(on.filter((m) => m.mode.startsWith("planar")).every((m) => m.unavailable === null)).toBe(true);
    expect(on.find((m) => m.mode === "planarVisibility")!.title).toMatch(/kept after culling, a box per object.*orange, green, blue, yellow/);
    expect(on.find((m) => m.mode === "planarProbes")!.title).toMatch(/reflection its view drew.*checker where the view drew nothing/);
  });
});
