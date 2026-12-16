// ADR 0674, 0690 §8, 0781 §5: the View menu's draw modes, and the cluster views offered only where clusters draw.
import { describe, expect, it } from "vitest";
import { drawModeChoices } from "./drawModes";

describe("the View menu's draw modes", () => {
  it("lists shaded, overdraw, the lightmap views and the cluster views, in order", () => {
    expect(drawModeChoices(null).map((m) => [m.mode, m.label])).toEqual([
      ["none", "Shaded"],
      ["overdraw", "Transparent overdraw"],
      ["lightmapDensity", "Lightmap texel density"],
      ["lightmapCharts", "Lightmap charts"],
      ["lightmapBaked", "Baked lighting"],
      ["clusters", "Clusters"],
      ["clusterTriangles", "Cluster triangles"],
      ["clusterLevels", "Cluster LOD levels"],
    ]);
  });

  it("offers every mode where clusters draw (WebGPU)", () => {
    expect(drawModeChoices(null).every((m) => m.unavailable === null)).toBe(true);
    expect(drawModeChoices(null).find((m) => m.mode === "clusterLevels")!.title).toMatch(/level of detail/);
  });

  it("disables the cluster views alone where they can't draw (WebGL2), with the reason as their tooltip", () => {
    const reason = "Clusters draw on WebGPU only; this view uses WebGL2.";
    const modes = drawModeChoices(reason);
    const cluster = modes.filter((m) => m.mode.startsWith("cluster"));
    expect(cluster.map((m) => [m.unavailable, m.title])).toEqual([
      [reason, reason],
      [reason, reason],
      [reason, reason],
    ]);
    expect(modes.filter((m) => !m.mode.startsWith("cluster")).every((m) => m.unavailable === null)).toBe(true);
  });
});
