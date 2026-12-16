import type { DebugView } from "../engine/editor";

/** One entry of the View menu's draw modes: its view, label and tooltip, and why it can't be chosen (null: it can). */
export interface DrawModeChoice {
  readonly mode: DebugView;
  readonly label: string;
  readonly title: string;
  readonly unavailable: string | null;
}

const MODES: readonly { mode: DebugView; label: string; title: string; clusters?: true; field?: true }[] = [
  { mode: "none", label: "Shaded", title: "Draw the scene as it looks" },
  { mode: "overdraw", label: "Transparent overdraw", title: "Colour each pixel by how many transparent layers cover it (particles, sprites, water, glass); opaque geometry shows dark grey" },
  { mode: "lightmapDensity", label: "Lightmap texel density", title: "Colour each Contribute GI renderer by its lightmap texels per metre against the scene's target, with a checker of its texels" },
  { mode: "lightmapCharts", label: "Lightmap charts", title: "Colour each baked renderer by its chart: a hue per atlas, a shade per chart, with a checker of its atlas texels" },
  { mode: "lightmapBaked", label: "Baked lighting", title: "Show the baked lightmaps alone, on white surfaces without real-time lights" },
  { mode: "clusters", label: "Clusters", title: "Colour each cluster of the meshes drawn as clusters; everything else shows darkened", clusters: true },
  { mode: "clusterTriangles", label: "Cluster triangles", title: "Colour each triangle of the meshes drawn as clusters; everything else shows darkened", clusters: true },
  { mode: "clusterLevels", label: "Cluster LOD levels", title: "Colour each cluster by its level of detail (0 is the finest); everything else shows darkened", clusters: true },
  { mode: "fieldDistance", label: "Distance field", title: "Trace the global distance field that GI and reflections march, shaded by its normal; purple where a ray ran out of steps", field: true },
  { mode: "fieldMeshes", label: "Distance field meshes", title: "Colour the distance field by the instance nearest each surface; red where a mesh has no field and is left out", field: true },
  { mode: "fieldUpdate", label: "Distance field updates", title: "Colour the distance field's bricks: green merged this frame, blue kept for moving objects, red not yet valid", field: true },
];

/**
 * The scene view's draw modes (ADR 0674, 0690 §8, 0781 §5, 0784 §11), in the View menu's order. The cluster views carry
 * `clusterReason` (the viewport's `clusterViewsUnavailable`: clusters draw on WebGPU only) as why they can't be chosen,
 * the distance field views `fieldReason` (`fieldViewsUnavailable`: WebGPU with r8unorm storage textures).
 */
export function drawModeChoices(clusterReason: string | null, fieldReason: string | null): DrawModeChoice[] {
  return MODES.map((m) => {
    const reason = m.clusters ? clusterReason : m.field ? fieldReason : null;
    return { mode: m.mode, label: m.label, title: reason ?? m.title, unavailable: reason };
  });
}
