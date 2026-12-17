/**
 * Render policy (ADR 0129): the few renderer-neutral settings that make a World's renderer behave as
 * the editor's scene view, or keep what the editor's tools need, instead of as a game. A renderer reads
 * only these, never "is this the editor". The game values are the default; the editor sets the rest
 * through its viewport handle (`editorViewport.ts`), which a game never creates.
 */
import type { GameObject } from "../core/GameObject";
import type { Camera } from "./components";
import type { ParticlePreviewSettings } from "./RenderSurface";
import type { LightmapDebugMode, LightmapDebugSettings } from "./lightmaps/debugView";

/** @internal What a World's renderer does beyond game rules (ADR 0129). Engine types only. */
export interface RenderPolicy {
  /**
   * The editor's scene view: canvas views see editor-only content (the grid), view 0 previews the scene
   * camera's post-processing and shows the editor backdrop (ADR 0051, 0111), and UI clicks select
   * rather than press buttons.
   */
  sceneView: boolean;
  /** "perObject" keeps a mesh per sprite, for the editor's picking and outlines; "batched" lets plain sprites batch (ADR 0108). */
  drawPolicy: "batched" | "perObject";
  /**
   * An extra view: `camera` drawn into the canvas at `inset` (picture-in-picture, ADR 0022), with its
   * screen UI laid out at that size. The editor's viewport handle measures the inset (ADR 0240).
   */
  cameraPreview: { camera: Camera; inset: PreviewInset } | null;
  /**
   * Particles in preview mode (ADR 0057): script commands are ignored, and only systems on selected
   * nodes play (all of them with Simulate All), at the preview speed. Null: game rules.
   */
  particlePreview: ParticlePreview | null;
  /** 2D draws are lit by 2D lights (ADR 0399); false draws them unlit (the scene view's 2D Lighting toggle). */
  lighting2D: boolean;
  /**
   * The editor's "preview a level" (ADR 0542 §7): the scene view draws `node`'s `LODGroup` at `level` (-1: culled),
   * whatever the camera's distance. Game views never see it. Null: every group chooses by distance.
   */
  lodPreview: { node: GameObject; level: number } | null;
  /** The scene view's visibility tools (ADR 0542 §7, 0543 §6). Game views never see them. */
  sceneVisibility: SceneVisibilityTools;
  /**
   * The scene view's draw mode (ADR 0674, its View menu): shaded ("none"), or the transparent overdraw view, where
   * opaque geometry shows dark grey and each pixel's colour says how many transparent layers cover it, a lightmap
   * debug view (ADR 0690 §8, with `lightmapDebug`), or a cluster debug view (ADR 0781 §5). Game views ignore it.
   */
  debugView: DebugView;
  /**
   * The lightmap debug view the scene view's draw mode asks for (ADR 0690 §8: texel density, charts, or the baked
   * lighting alone) with the scene's target texels per unit, or null. Set with `debugView`; game views ignore it.
   */
  lightmapDebug: LightmapDebugSettings | null;
  /**
   * The layers the scene view shows (ADR 0696, its View menu's Layers, like Unity's Layers dropdown): a mask, -1 for
   * every layer. Game views, previews and render textures ignore it: they draw their camera's culling mask.
   */
  sceneLayers: number;
}

/**
 * @internal The scene view's draw modes: shaded, the transparent overdraw view (ADR 0674), a lightmap debug view
 * (ADR 0690 §8): texel density, atlas charts, or the baked lighting alone; or a cluster debug view (ADR 0781 §5, the id
 * pass, WebGPU only): a colour per cluster, per triangle of each cluster, or per cluster LOD level; a distance field
 * debug view (ADR 0784 §11); a virtual shadow maps debug view (ADR 0782, below); or a many-lights debug view (ADR 0783).
 */
export type DebugView = "none" | "overdraw" | "lightmapDensity" | "lightmapCharts" | "lightmapBaked" | "clusters" | "clusterTriangles" | "clusterLevels" | "fieldDistance" | "fieldMeshes" | "fieldUpdate" | VsmDebugView | ManyLightsDebugView | GiDebugView | PlanarDebugView;

/**
 * @internal Planar reflections' debug views (ADR 0785 §1, T25; WebGPU, a tier with planar reflections): `planarVisibility`
 * outlines what each planar view kept after culling (a box per object, in its reflection's colour), `planarProbes` fills
 * each probe's mirror with the reflection its view drew, outlined in its slot's colour (`render/planarDebug.ts`).
 */
export type PlanarDebugView = "planarVisibility" | "planarProbes";

/** @internal Whether a draw mode is one of planar reflections' debug views (ADR 0785, T25). */
export function isPlanarDebugView(view: DebugView): view is PlanarDebugView {
  return view === "planarVisibility" || view === "planarProbes";
}

/**
 * @internal Dynamic GI's debug views and reference mode (ADR 0784 §11, T42, after Lumen's visualisations; WebGPU with
 * the tier's GI on): `giScene` the voxel lighting seen through the field (pink where no voxel covers it),
 * `giWorldProbes` the world probes as spheres (green rim moved, red invalid), `giScreenProbes` each screen probe's map
 * and place, `giTrace` which source answered each probe's rays, `giDiffuse` and `giSpecular` the gather's lighting,
 * `giHistory` its history's length, `giReflectionRays` the pixels that trace reflections; `giReference` shades the scene with
 * reference mode's gather (every direction, filters off, history without end on a still camera).
 */
export type GiDebugView = "giScene" | "giWorldProbes" | "giScreenProbes" | "giTrace" | "giDiffuse" | "giSpecular" | "giHistory" | "giReflectionRays" | "giReference";

/** @internal Whether a draw mode is one of dynamic GI's debug views or its reference mode (ADR 0784 §11). */
export function isGiDebugView(view: DebugView): view is GiDebugView {
  return view === "giScene" || view === "giWorldProbes" || view === "giScreenProbes" || view === "giTrace" || view === "giDiffuse" || view === "giSpecular" || view === "giHistory" || view === "giReflectionRays" || view === "giReference";
}

/**
 * @internal The many-lights pass's debug views and reference mode (ADR 0783 §10, T24, after Unreal's MegaLights
 * visualisations and Light Complexity; WebGPU with the tier's many lights only): `lightsComplexity` lights in each
 * pixel's grid cell as a heat map, `lightsPicked` the light each pixel sampled as a hashed colour, `lightsListed` its
 * tile's visible-list length dimmed by the share sampled from it, `lightsTrace` which source answered its rays (the leak
 * map), `lightsNoisy` the lighting before the filters, `lightsHistory` the history's length and confidence,
 * `lightsRatio` the shadow ratio; `lightsReference` draws the scene shaded with reference mode's lighting (64 frames
 * accumulated with the filters off, on a still camera).
 */
export type ManyLightsDebugView = "lightsComplexity" | "lightsPicked" | "lightsListed" | "lightsTrace" | "lightsNoisy" | "lightsHistory" | "lightsRatio" | "lightsReference";

/** @internal Whether a draw mode is a many-lights debug view or reference mode (ADR 0783, T24). */
export function isManyLightsDebugView(view: DebugView): view is ManyLightsDebugView {
  return view === "lightsComplexity" || view === "lightsPicked" || view === "lightsListed" || view === "lightsTrace" || view === "lightsNoisy" || view === "lightsHistory" || view === "lightsRatio" || view === "lightsReference";
}

/**
 * @internal The virtual shadow maps' debug views (ADR 0782, wave 3 T18, after Unreal's VSM visualisation modes; WebGPU
 * with the tier's virtual shadows only): `vsmLevel` the clipmap level each pixel reads, `vsmPage` its physical page,
 * `vsmCache` whether that page was kept from an earlier frame, drawn this frame or composed with movers, `vsmPool` the
 * static and composite pools themselves, `vsmRays` the share of SMRT rays each pixel traced.
 */
export type VsmDebugView = "vsmLevel" | "vsmPage" | "vsmCache" | "vsmPool" | "vsmRays";

/** @internal Whether a draw mode is a virtual shadow maps debug view (ADR 0782, T18). */
export function isVirtualShadowDebugView(view: DebugView): view is VsmDebugView {
  return view === "vsmLevel" || view === "vsmPage" || view === "vsmCache" || view === "vsmPool" || view === "vsmRays";
}

/**
 * @internal Whether a draw mode is a distance field debug view (ADR 0784 §11, named after Unreal's): `fieldDistance` the
 * global field ray-marched and shaded by its normal, `fieldMeshes` each instance's hashed colour (no field: red),
 * `fieldUpdate` the bricks merged this frame, stashed, and not yet valid.
 */
export function isFieldDebugView(view: DebugView): view is "fieldDistance" | "fieldMeshes" | "fieldUpdate" {
  return view === "fieldDistance" || view === "fieldMeshes" || view === "fieldUpdate";
}

/** @internal Whether a draw mode is a cluster debug view (ADR 0781 §5). */
export function isClusterDebugView(view: DebugView): boolean {
  return view === "clusters" || view === "clusterTriangles" || view === "clusterLevels";
}

/** @internal The lightmap debug mode a draw mode stands for, or null. */
export function lightmapDebugMode(view: DebugView): LightmapDebugMode | null {
  return view === "lightmapDensity" ? "density" : view === "lightmapCharts" ? "charts" : view === "lightmapBaked" ? "baked" : null;
}

/**
 * @internal The scene view's visibility tools (ADR 0542 §7, 0543 §6), from the editor's View menu. All off by default,
 * so editing shows everything.
 */
export interface SceneVisibilityTools {
  /** Run occlusion for the scene view (it keeps one of the tier's `occlusionViews` while on). */
  readonly occlusion: boolean;
  /** Keep the scene view's last visibility set (levels and hidden bits) while its camera moves. */
  readonly freeze: boolean;
  /** Draw what occlusion hid in the scene view anyway, in `colors.occluded`, so a false occlusion shows. */
  readonly validator: boolean;
  /** A debug view: none, each renderer tinted by its LOD level, or the occlusion buffer, culled boxes and readout. */
  readonly debug: "none" | "lodLevels" | "occlusion";
  /**
   * The tints, 0xRRGGBB: one per LOD level (the last repeats past it), the validator's, and the occluders' in the
   * occlusion debug view. The editor's theme sets them.
   */
  readonly colors: { readonly levels: readonly number[]; readonly occluded: number; readonly occluder: number };
}

/** @internal The scene view's visibility tools when the editor hasn't set any: everything off. */
export const SCENE_VISIBILITY_OFF: SceneVisibilityTools = Object.freeze({ occlusion: false, freeze: false, validator: false, debug: "none", colors: Object.freeze({ levels: Object.freeze([0x4caf50, 0x2196f3, 0x9c27b0, 0xe91e63, 0xff9800, 0xffeb3b, 0x00bcd4, 0x795548]), occluded: 0xff0000, occluder: 0x3d8bfd }) });

/**
 * @internal The particle preview as render policy (ADR 0057, 0154): which nodes' effects play, the
 * playback settings, and a restart count. The one place the preview's state lives on its way to the
 * renderer: the surface keeps the policy until the renderer loads and hands it over once.
 */
export interface ParticlePreview extends ParticlePreviewSettings {
  selected(node: GameObject): boolean;
  /** Raised by one to restart every previewed effect (the overlay's Restart); the renderer acts on a change. */
  restarts: number;
}

/**
 * @internal The camera preview inset (ADR 0240): fractions of the canvas, `x` and `width` from its left,
 * `top` and `height` from its top, clamped to it; and the inset's own aspect ratio (width / height).
 */
export interface PreviewInset {
  readonly x: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly aspect: number;
}

/** @internal A rectangle in CSS pixels, as `getBoundingClientRect` gives it. */
export interface ClientRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * @internal Where the inset element `frame` lies on `canvas` (both client rects), as a `PreviewInset` (the part of
 * the frame on the canvas: overhang on any side is cut), or null when there's nothing to draw: the frame is under 2 px a side, the canvas isn't laid out, or the
 * frame lies (almost) wholly off the canvas.
 */
export function previewInset(canvas: ClientRect, frame: ClientRect): PreviewInset | null {
  const cw = canvas.width, ch = canvas.height;
  if (frame.width < 2 || frame.height < 2 || cw <= 0 || ch <= 0) return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  // The part of the frame on the canvas: each edge clamped, so overhang on any side is cut.
  const left = (frame.left - canvas.left) / cw, above = (frame.top - canvas.top) / ch;
  const x = clamp(left), top = clamp(above);
  const width = Math.min(clamp(frame.width / cw + Math.min(0, left)), 1 - x), height = Math.min(clamp(frame.height / ch + Math.min(0, above)), 1 - top);
  if (!(width > 0.001) || !(height > 0.001)) return null;
  return { x, top, width, height, aspect: frame.width / frame.height };
}

/** @internal Whether two insets are the same (null for none). */
export function sameInset(a: PreviewInset | null, b: PreviewInset | null): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.top === b.top && a.width === b.width && a.height === b.height && a.aspect === b.aspect;
}

/** @internal A game's policy: everything off. */
export const GAME_POLICY: Readonly<RenderPolicy> = Object.freeze({ sceneView: false, drawPolicy: "batched", cameraPreview: null, particlePreview: null, lighting2D: true, lodPreview: null, sceneVisibility: SCENE_VISIBILITY_OFF, debugView: "none", lightmapDebug: null, sceneLayers: -1 });

/**
 * @internal What a render surface gives its editor viewport handle (ADR 0129): live from the start,
 * before the renderer or its editor tools have loaded (the surface keeps the values until then).
 */
export interface RenderPolicyPort {
  /** Change some settings; the others keep their value. */
  setPolicy(change: Partial<RenderPolicy>): void;
}
