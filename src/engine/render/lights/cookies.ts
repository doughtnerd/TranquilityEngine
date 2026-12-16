/**
 * Light cookies (ADR 0785 §2), the renderer-neutral projections: where a lit point reads its light's cookie, per light
 * type, and where that cookie sits in the one cookie atlas (`cookieAtlas.ts`). Each function has a KSL twin (names in
 * `COOKIE_KSL`) that the forward light loop, 0783's shade pass and the fog evaluate; these JavaScript mirrors are the
 * reference the tests pin. No Babylon here.
 *
 * **Conventions.** Light space is the light node's local space: a spot looks down +Z with its cone about it, X right and
 * Y up (Babylon's left-handed default). Cookie UVs run 0–1 across the cookie, `u` along X and `v` along Y, (0, 0) at
 * the cookie's −X, −Y corner. The value a cookie gives is `rgb × a` (Godot's, `scene_forward_lights_inc.glsl:726`); it
 * multiplies the light's colour, after IES and alongside the shadow (§2.3).
 *
 * References: Godot 4 (MIT) `servers/rendering/renderer_rd/shaders/scene_forward_lights_inc.glsl:909-935` (the spot's
 * projection), `:669-728` (omni; we store octahedral instead of dual-paraboloid, §2.2); HDRP's directional cookie as a
 * tiled projection (Light component, Cookie Size and Offset).
 */
import type { LightType } from "../components";
import type { AreaShape } from "./areaShapes";

/**
 * A cookie's place in the atlas, in texels: the cookie's own texels, inside a `COOKIE_BORDER`-texel border (which the
 * atlas reserves around it, so mips don't bleed). `mips` is how many levels the rectangle's chain has.
 */
export interface CookieRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly mips: number;
}

/** Texels of border the atlas keeps around each cookie's rectangle (ADR 0785 §2.2). */
export const COOKIE_BORDER = 4;

/** A cookie wider or taller than this many texels is scaled down to it (ADR 0785 §2.2). */
export const COOKIE_MAX_SIZE = 512;

/** A rectangle's mips stop at the level whose shorter side is this many texels (HDRP's "last valid mip"). */
export const COOKIE_MIN_MIP_SIZE = 4;

/** What kind of cookie a light takes (ADR 0785 §2.1): a 2D texture, a cube (stored octahedral), or none. */
export type CookieKind = "2d" | "cube" | "none";

/**
 * The cookie a light of `type` takes: spot and directional a 2D texture, point a cube, area a 2D texture its rectangle
 * emits (rectangles only: a disc or tube takes none), ambient none.
 */
export function cookieKind(type: LightType, areaShape: AreaShape = "rectangle"): CookieKind {
  switch (type) {
    case "spot":
    case "directional":
      return "2d";
    case "point":
      return "cube";
    case "area":
      return areaShape === "rectangle" ? "2d" : "none";
    case "ambient":
      return "none";
  }
}

/** The KSL functions of the cookie projections (ADR 0785 §2.3). */
export const COOKIE_KSL = Object.freeze({
  /** `KV2 mycoCookieSpotUv(KV3 local, KF tanHalfAngle)`: a spot's cookie UV; outside 0–1 off the cone. */
  spot: "mycoCookieSpotUv",
  /** `KV2 mycoCookiePointUv(KV3 local)`: a point light's octahedral UV of the light-space direction. */
  point: "mycoCookiePointUv",
  /** `KV2 mycoCookieDirectionalUv(KV3 world, KV3 right, KV3 up, KV2 size, KV2 offset)`: unwrapped (the atlas read wraps). */
  directional: "mycoCookieDirectionalUv",
  /** `KV2 mycoCookieAtlasUv(KV2 uv, KV4 rect)`: a cookie UV into the atlas, wrapped inside the rectangle (`rect` from `cookieRectUniform`). */
  atlas: "mycoCookieAtlasUv",
  /** `KV3 mycoCookieValue(KV4 texel)`: `rgb × a`. */
  value: "mycoCookieValue",
} as const);

/**
 * A spot's cookie UV for a point at `local` (light space; ADR 0785 §2.3, Godot's `splane`): the point's direction
 * projected through the cone, `0.5 + 0.5 × (x, y) / (z × tan(spotAngle / 2))`, so the cone's edge is the cookie's edge.
 * `spotAngle` is the full cone angle in degrees (`Light.spotAngle`). Writes `out[0..1]`; returns false behind the light
 * (z ≤ 0) or outside the cookie.
 */
export function spotCookieUv(local: readonly [number, number, number], spotAngle: number, out: number[]): boolean {
  throw new Error("spotCookieUv: not built (ADR 0785 T3)");
}

/**
 * A point light's cookie UV for the light-space direction `local` (ADR 0785 §2.3): its octahedral coordinates
 * (`octEncode`) mapped to 0–1. Writes `out[0..1]`. Always lands on the cookie.
 */
export function pointCookieUv(local: readonly [number, number, number], out: number[]): void {
  throw new Error("pointCookieUv: not built (ADR 0785 T3)");
}

/**
 * The direction a texel of an octahedral point cookie stands for (the inverse of `pointCookieUv`): what the upload
 * samples the cube at when it draws a cube cookie into its rectangle (§2.2). Writes `out[0..2]`, a unit vector.
 */
export function pointCookieDirection(u: number, v: number, out: number[]): void {
  throw new Error("pointCookieDirection: not built (ADR 0785 T3)");
}

/**
 * A directional light's cookie UV at `world` (ADR 0785 §2.3, HDRP's tiled projection): the position on the light's plane
 * (`right`, `up`, unit, world space) divided by `size` (metres, `Light.cookieSize`), plus `offset` (`Light.cookieOffset`),
 * wrapped to 0–1. Writes `out[0..1]`.
 */
export function directionalCookieUv(world: readonly [number, number, number], right: readonly [number, number, number], up: readonly [number, number, number], size: readonly [number, number], offset: readonly [number, number], out: number[]): void {
  throw new Error("directionalCookieUv: not built (ADR 0785 T3)");
}

/**
 * A cookie UV (0–1, wrapped into it first) to the atlas's UV, inside `rect` of an atlas `atlasSize` texels square.
 * Writes `out[0..1]`.
 */
export function cookieAtlasUv(uv: readonly [number, number], rect: CookieRect, atlasSize: number, out: number[]): void {
  throw new Error("cookieAtlasUv: not built (ADR 0785 T3)");
}

/**
 * The rectangle as the shaders take it (one vec4 per cookie light): `(x / atlasSize, y / atlasSize, width / atlasSize,
 * height / atlasSize)`. Writes `out[offset..offset+3]`.
 */
export function cookieRectUniform(rect: CookieRect, atlasSize: number, out: Float32Array | number[], offset = 0): void {
  throw new Error("cookieRectUniform: not built (ADR 0785 T3)");
}

/** A cookie texel's value (ADR 0785 §2.3): `rgb × a`, written to `out[0..2]`. */
export function cookieValue(r: number, g: number, b: number, a: number, out: number[]): void {
  throw new Error("cookieValue: not built (ADR 0785 T3)");
}
