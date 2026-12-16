/**
 * Render queues (ADR 0779): the one place that says which queue a draw belongs to, in what order the queues draw, and
 * which passes and effects each queue takes part in. The rules follow Godot 4's Forward+ renderer
 * (`render_forward_clustered.cpp`, `scene_shader_forward_clustered.h:284-298`), cross-checked with Bevy's render phases.
 *
 * Renderer-neutral: no Babylon here. The Babylon side (`babylon/queues.ts`) stamps each material's resolved surface and
 * answers questions about a draw by calling these functions.
 */

/** How a surface treats alpha. `cutout` discards below a threshold and stays opaque in every pass. */
export type SurfaceKind = "opaque" | "cutout" | "transparent";

/** How a transparent surface combines with what is behind it. */
export type SurfaceBlend = "alpha" | "premultiplied" | "additive" | "multiply";
export const SURFACE_BLENDS: readonly SurfaceBlend[] = ["alpha", "premultiplied", "additive", "multiply"];

/** A material's resolved surface: every material source (built-in, graph, shader asset, model, water, 2D) maps to this. */
export interface Surface {
  readonly kind: SurfaceKind;
  /** Only used by `transparent`. */
  readonly blend: SurfaceBlend;
  /**
   * Transparent only (Godot's `depth_prepass_alpha`): pixels at or above the cutoff draw into the geometry pass and the
   * shadow maps, so the surface gets scene depth, SSAO, the fog apply and shadows.
   */
  readonly depthPrepass: boolean;
  /** Godot's `render_priority`, −128…127: sorts within a queue before distance. Higher draws later. */
  readonly priority: number;
  /** Reads the scene colour behind it (refraction, thick glass, distortion): the transmissive queue. */
  readonly transmissive: boolean;
  /**
   * ADR 0780 §1.4: how much the temporal upscaler should trust this frame over its history where the surface draws, 0–1
   * (0: as computed). On an opaque or cutout surface it is the composition mask (FSR 2's T&C mask: animated textures such
   * as scrolling signs and video screens lose their lock and luma-instability terms); on a transparent one it raises the
   * reactive mask above the automatic value. Kept to the mask's 8 bits (`surfaceOf`).
   */
  readonly reactive: number;
  /**
   * ADR 0785 §7, HDRP's "Back Then Front Rendering": a double-sided transparent or transmissive surface draws its back
   * faces, then its front faces, in its one sorted draw (Babylon's `separateCullingPass`). Only a transparent surface
   * without `depthPrepass` keeps it (`surfaceOf`): the prepass would write the front faces' depth and hide the back ones.
   */
  readonly backThenFront: boolean;
}

export const OPAQUE_SURFACE: Surface = Object.freeze({ kind: "opaque", blend: "alpha", depthPrepass: false, priority: 0, transmissive: false, reactive: 0, backThenFront: false });

/** The queues, in draw order (ADR 0779 §2). */
export type RenderQueue = "opaque" | "cutout" | "sky" | "decal" | "transmissive" | "transparent" | "overlay";
export const RENDER_QUEUES: readonly RenderQueue[] = ["opaque", "cutout", "sky", "decal", "transmissive", "transparent", "overlay"];

/** What a draw is, beyond its surface: the sky, a projected decal and editor/screen overlays have queues of their own. */
export type DrawRole = "surface" | "sky" | "decal" | "overlay";

export const PRIORITY_MIN = -128;
export const PRIORITY_MAX = 127;

/** A priority as stored: a whole number in −128…127 (NaN reads as 0). */
export function clampPriority(priority: number): number {
  if (!Number.isFinite(priority)) return priority > 0 ? PRIORITY_MAX : priority < 0 ? PRIORITY_MIN : 0;
  const p = Math.round(priority);
  return p < PRIORITY_MIN ? PRIORITY_MIN : p > PRIORITY_MAX ? PRIORITY_MAX : p === 0 ? 0 : p;
}

/** The queue a draw belongs to. */
export function queueOf(surface: Surface, role: DrawRole = "surface"): RenderQueue {
  if (role !== "surface") return role;
  if (surface.kind === "transparent") return surface.transmissive ? "transmissive" : "transparent";
  return surface.kind;
}

/** True for the queues drawn after the opaque image is finished (they blend over it and are sorted back to front). */
export const isBlendedQueue = (queue: RenderQueue): boolean => queue === "transmissive" || queue === "transparent";

/** The passes and effects a queue can take part in (ADR 0779 §4). */
export type QueueEffect =
  | "geometryPass" // drawn into the geometry pass: scene depth, normals, velocity
  | "depthWrite" // writes depth in the colour pass
  | "castShadows"
  | "receiveLighting" // shadow maps, clustered lights, probes
  | "ssao"
  | "contactShadows"
  | "screenSpaceReflections"
  | "screenSpaceGI"
  | "velocity"
  | "fogApply" // fogged by the volumetric fog apply pass from scene depth
  | "fogInShader"; // fogs itself in its own shader (froxels when volumetric fog runs)

/**
 * Whether a draw in `queue` takes part in `effect`. `depthPrepass` is the surface's (transparent queues only): such a
 * surface is in the geometry pass and the shadow maps and writes depth, as Godot's `depth_prepass_alpha`.
 */
export function takesPart(queue: RenderQueue, effect: QueueEffect, depthPrepass = false): boolean {
  switch (queue) {
    case "opaque":
    case "cutout":
      return effect !== "fogInShader";
    case "sky":
      return effect === "fogApply";
    case "decal":
      // A decal draws before the opaque image is finished (§2 step 5), so the volumetric fog's apply fogs it with the
      // surface it marks ("via the surface"); it doesn't fog itself as well.
      return effect === "receiveLighting" || effect === "fogApply";
    case "overlay":
      return false;
    case "transmissive":
    case "transparent":
      if (effect === "receiveLighting" || effect === "fogInShader") return true;
      if (effect === "geometryPass" || effect === "depthWrite" || effect === "castShadows") return depthPrepass;
      if (effect === "ssao" || effect === "contactShadows") return depthPrepass;
      return false;
  }
}

/** What a blended draw is sorted by (ADR 0779 §5). */
export interface BlendedSortKey {
  /** The 2D band (sorting layer and order in layer, ADR 0657) for 2D draws and decal order; 3D draws use `BAND_3D`. */
  band: number;
  /** The draw's queue as its place in `RENDER_QUEUES` (`queueOrder`): decals, then transmissive, then transparent. */
  queue: number;
  priority: number;
  /** Distance from the camera to the draw's bounds centre, minus its sorting offset, in metres. */
  distance: number;
}

/** The band of 3D transparent draws: after every finite 2D band, as today. */
export const BAND_3D = Number.MAX_VALUE;

/** A queue's place in the draw order (`RENDER_QUEUES`): what `BlendedSortKey.queue` holds. */
export function queueOrder(queue: RenderQueue): number {
  switch (queue) {
    case "opaque":
      return 0;
    case "cutout":
      return 1;
    case "sky":
      return 2;
    case "decal":
      return 3;
    case "transmissive":
      return 4;
    case "transparent":
      return 5;
    case "overlay":
      return 6;
  }
}

/**
 * Back-to-front order of blended draws: band, then queue (§2: decals, then the transmissive queue, then the transparent
 * one), then priority (higher later), then farther first. The band comes first so 2D stays ahead of 3D (ADR 0657);
 * within the 3D band, every transmissive draw comes before every transparent one, as Bevy's `Transmissive3d` phase does
 * before `Transparent3d`.
 */
export function compareBlended(a: BlendedSortKey, b: BlendedSortKey): number {
  if (a.band !== b.band) return a.band < b.band ? -1 : 1;
  if (a.queue !== b.queue) return a.queue - b.queue;
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.distance !== b.distance) return a.distance > b.distance ? -1 : 1;
  return 0;
}
