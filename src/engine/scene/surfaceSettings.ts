/**
 * The surface settings every material source authors (ADR 0779 §3, ADR 0780 §1.4): material assets, shader graphs and
 * shader assets write the same fields beside their surface (`alphaMode` / `surface`), read and written here so each
 * format parses them alike.
 *
 * ```jsonc
 * "blendMode": "alpha",     // transparent only: "alpha" (default) | "premultiplied" | "additive" | "multiply"
 * "depthPrepass": false,    // transparent only (Godot's depth_prepass_alpha): solid pixels get scene depth and shadows
 * "backThenFront": false,  // transparent only (ADR 0785 §7, HDRP's Back Then Front): draws back faces, then front faces
 * "renderPriority": 0,      // Godot's render_priority: a whole number −128…127, higher draws later in its queue
 * "reactive": 0             // 0 … 1 (ADR 0780 §1.4): how much the temporal upscaler trusts this frame over its history
 *                           // here: animated textures on solid surfaces (scrolling signs, video screens), or a blended
 *                           // surface's floor above the automatic reactive value (holograms, effects)
 * ```
 *
 * The render side's vocabulary (`render/renderQueue.ts`: `SurfaceBlend`, `clampPriority`) is the same; it lives there
 * because render reads it, and the scene, which render depends on, can't import it back.
 */

/** How a transparent surface combines with what is behind it (`SurfaceBlend` in `render/renderQueue.ts`). */
export type SurfaceBlendMode = "alpha" | "premultiplied" | "additive" | "multiply";
export const SURFACE_BLEND_MODES: readonly SurfaceBlendMode[] = ["alpha", "premultiplied", "additive", "multiply"];

export const RENDER_PRIORITY_MIN = -128;
export const RENDER_PRIORITY_MAX = 127;

/** A render priority as stored: a whole number in −128…127 (as `clampPriority`; NaN reads as 0). */
export function wholePriority(priority: number): number {
  if (!Number.isFinite(priority)) return priority > 0 ? RENDER_PRIORITY_MAX : priority < 0 ? RENDER_PRIORITY_MIN : 0;
  const p = Math.round(priority);
  return p < RENDER_PRIORITY_MIN ? RENDER_PRIORITY_MIN : p > RENDER_PRIORITY_MAX ? RENDER_PRIORITY_MAX : p === 0 ? 0 : p;
}

/** The surface settings a material source authors beside its surface kind. */
export interface SurfaceAuthoring {
  /** Transparent only: how it combines with what is behind it. */
  blendMode: SurfaceBlendMode;
  /** Transparent only: pixels at or above the cutoff draw into the geometry pass and the shadow maps. */
  depthPrepass: boolean;
  /**
   * ADR 0785 §7 (HDRP's "Back Then Front Rendering"): a double-sided transparent surface draws its back faces, then its
   * front faces. Cleared where `depthPrepass` is on (the prepass writes the front faces' depth, hiding the back ones).
   */
  backThenFront: boolean;
  /** Sorts within its queue before distance; higher draws later. Whole, −128…127. */
  renderPriority: number;
  /**
   * ADR 0780 §1.4, 0–1: how much the temporal upscaler trusts this frame over its history where the surface draws
   * (`Surface.reactive`). 0, the default, leaves it to the upscaler.
   */
  reactive: number;
}

export const defaultSurfaceAuthoring = (): SurfaceAuthoring => ({ blendMode: "alpha", depthPrepass: false, backThenFront: false, renderPriority: 0, reactive: 0 });

/**
 * Read the surface settings from a file's fields into `into`; bad values keep the default and are listed in `problems`.
 * A priority outside −128…127 or with a fraction is clamped and rounded (no problem: it still says what was meant).
 */
export function parseSurfaceAuthoring(raw: Record<string, unknown>, where: string, problems: string[], into: SurfaceAuthoring): void {
  if (raw.blendMode !== undefined) {
    if ((SURFACE_BLEND_MODES as readonly unknown[]).includes(raw.blendMode)) into.blendMode = raw.blendMode as SurfaceBlendMode;
    else problems.push(`${where}: "blendMode" should be "alpha", "premultiplied", "additive" or "multiply"; using "alpha".`);
  }
  if (raw.depthPrepass !== undefined) {
    if (typeof raw.depthPrepass === "boolean") into.depthPrepass = raw.depthPrepass;
    else problems.push(`${where}: "depthPrepass" should be true or false.`);
  }
  if (raw.backThenFront !== undefined) {
    if (typeof raw.backThenFront === "boolean") into.backThenFront = raw.backThenFront;
    else problems.push(`${where}: "backThenFront" should be true or false.`);
  }
  if (raw.renderPriority !== undefined) {
    if (typeof raw.renderPriority === "number" && !Number.isNaN(raw.renderPriority)) into.renderPriority = wholePriority(raw.renderPriority);
    else problems.push(`${where}: "renderPriority" should be a whole number from -128 to 127; using 0.`);
  }
  if (raw.reactive !== undefined) {
    if (typeof raw.reactive === "number" && raw.reactive >= 0 && raw.reactive <= 1) into.reactive = raw.reactive;
    else problems.push(`${where}: "reactive" should be a number from 0 to 1; using 0.`);
  }
}

/** Write the surface settings that differ from the defaults into a file's JSON. */
export function writeSurfaceAuthoring(s: SurfaceAuthoring, out: Record<string, unknown>): void {
  if (s.blendMode !== "alpha") out.blendMode = s.blendMode;
  if (s.depthPrepass) out.depthPrepass = true;
  if (s.backThenFront) out.backThenFront = true;
  const priority = wholePriority(s.renderPriority);
  if (priority !== 0) out.renderPriority = priority;
  if (s.reactive > 0) out.reactive = Math.min(1, s.reactive);
}
