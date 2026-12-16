// ADR 0674, 0690 §8, 0781 §5, 0784 §11: the View menu's draw modes; the cluster and distance field views offered only where they draw.
import { describe, expect, it } from "vitest";
import { drawModeChoices } from "./drawModes";

describe("the View menu's draw modes", () => {
  it("lists shaded, overdraw, the lightmap views and the cluster views, in order", () => {
    expect(drawModeChoices(null, null).map((m) => [m.mode, m.label])).toEqual([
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
    ]);
  });

  it("offers every mode where clusters draw (WebGPU)", () => {
    expect(drawModeChoices(null, null).every((m) => m.unavailable === null)).toBe(true);
    expect(drawModeChoices(null, null).find((m) => m.mode === "clusterLevels")!.title).toMatch(/level of detail/);
  });

  it("disables the cluster views alone where they can't draw (WebGL2), with the reason as their tooltip", () => {
    const reason = "Clusters draw on WebGPU only; this view uses WebGL2.";
    const modes = drawModeChoices(reason, null);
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
    const modes = drawModeChoices(null, reason);
    const field = modes.filter((m) => m.mode.startsWith("field"));
    expect(field.map((m) => [m.mode, m.unavailable, m.title])).toEqual([
      ["fieldDistance", reason, reason],
      ["fieldMeshes", reason, reason],
      ["fieldUpdate", reason, reason],
    ]);
    expect(modes.filter((m) => !m.mode.startsWith("field")).every((m) => m.unavailable === null)).toBe(true);
    // Both reasons at once: each group carries its own.
    const both = drawModeChoices("no clusters", "no field");
    expect(both.find((m) => m.mode === "clusters")!.unavailable).toBe("no clusters");
    expect(both.find((m) => m.mode === "fieldUpdate")!.unavailable).toBe("no field");
    expect(both.find((m) => m.mode === "overdraw")!.unavailable).toBeNull();
  });

  it("offers the distance field views where the field runs, with their own tooltips", () => {
    const modes = drawModeChoices(null, null);
    expect(modes.find((m) => m.mode === "fieldDistance")!.title).toMatch(/global distance field/);
    expect(modes.find((m) => m.mode === "fieldMeshes")!.title).toMatch(/no field/);
    expect(modes.find((m) => m.mode === "fieldUpdate")!.title).toMatch(/merged this frame/);
  });
});
