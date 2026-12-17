import type { DebugView } from "../engine/editor";

/** One entry of the View menu's draw modes: its view, label and tooltip, and why it can't be chosen (null: it can). */
export interface DrawModeChoice {
  readonly mode: DebugView;
  readonly label: string;
  readonly title: string;
  readonly unavailable: string | null;
}

const MODES: readonly { mode: DebugView; label: string; title: string; clusters?: true; field?: true; vsm?: true; lights?: true }[] = [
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
  { mode: "vsmLevel", label: "Shadow levels", title: "Colour each pixel by the virtual shadow map level its sun shadow reads (finer levels near the camera)", vsm: true },
  { mode: "vsmPage", label: "Shadow pages", title: "Colour each pixel by the virtual shadow map page its sun shadow reads, a colour per physical page", vsm: true },
  { mode: "vsmCache", label: "Shadow page cache", title: "Colour each shadow page: green kept from an earlier frame, red drawn this frame, yellow redrawn every frame for moving objects", vsm: true },
  { mode: "vsmPool", label: "Shadow page pools", title: "Show the virtual shadow maps' page pools themselves: the still casters' pages, then the moving objects' pages", vsm: true },
  { mode: "vsmRays", label: "Shadow rays", title: "Colour each pixel by the share of soft-shadow rays it traced: blue none (hard shadow, or skipped as lit), orange all", vsm: true },
  { mode: "lightsComplexity", label: "Light complexity", title: "Colour each pixel by how many local lights reach its cell of the light grid: blue few, red at the tier's cap", lights: true },
  { mode: "lightsPicked", label: "Lights picked", title: "Colour each pixel by the local light it sampled this frame, a colour per light", lights: true },
  { mode: "lightsListed", label: "Light lists", title: "Colour each pixel by its tile's list of visible lights (blue short, red full), dimmed where few samples came from the list", lights: true },
  { mode: "lightsTrace", label: "Light rays", title: "Colour each pixel by what answered its shadow rays: red blocked on screen, green clear on screen, blue a virtual shadow map, cyan the distance field, magenta nothing knew (lit: a possible leak)", lights: true },
  { mode: "lightsNoisy", label: "Lights before denoising", title: "Show the local lights' lighting as shaded, before the temporal and spatial filters", lights: true },
  { mode: "lightsHistory", label: "Light history", title: "Colour each pixel by its lighting history: red one frame, green the longest; blue where its samples came from the visible list", lights: true },
  { mode: "lightsRatio", label: "Light shadow ratio", title: "Show the local lights' shadow ratio (shadowed over unshadowed light) that clear coat, sheen and other extra lobes multiply by: white lit, black shadowed", lights: true },
  { mode: "lightsReference", label: "Lights reference", title: "Shade the scene with reference lighting: 64 frames of the local lights accumulated with the filters off; hold the camera still while it converges", lights: true },
];

/**
 * The scene view's draw modes (ADR 0674, 0690 §8, 0781 §5, 0784 §11, 0782, 0783 §10), in the View menu's order. The
 * cluster views carry `clusterReason` (the viewport's `clusterViewsUnavailable`: clusters draw on WebGPU only) as why
 * they can't be chosen, the distance field views `fieldReason` (`fieldViewsUnavailable`: WebGPU with r8unorm storage
 * textures), the virtual shadow maps views `vsmReason` (`virtualShadowViewsUnavailable`: WebGPU, a tier with virtual
 * shadow maps), the many-lights views and reference mode `lightsReason` (`manyLightsViewsUnavailable`: WebGPU, a tier
 * that samples its local lights).
 */
export function drawModeChoices(clusterReason: string | null, fieldReason: string | null, vsmReason: string | null, lightsReason: string | null): DrawModeChoice[] {
  return MODES.map((m) => {
    const reason = m.clusters ? clusterReason : m.field ? fieldReason : m.vsm ? vsmReason : m.lights ? lightsReason : null;
    return { mode: m.mode, label: m.label, title: reason ?? m.title, unavailable: reason };
  });
}
