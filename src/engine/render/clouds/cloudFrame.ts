/**
 * Volumetric clouds' frame on the CPU (ADR 0689), renderer-neutral: the noise atlases' layout, the cloud kernels'
 * uniforms packed from a sky's settings (`packCloudUniforms`), the camera's rotation-only view-projection and the
 * previous frame's for temporal reprojection (`CloudView`), the march target's size, the per-frame jitter, and the
 * filter on the cloud shadow read back at the camera. The kernels themselves are KSL in `cloudShader.ts`; the Babylon
 * side (`render/babylon/sky/BabylonClouds.ts`) only draws them.
 *
 * Units: metres, with the ground at y = 0 (shell heights are above it). Directions are the World's (+Z north, +X
 * east, ADR 0164); the Environment's rotation turns the sky's sun and wind as it turns the flat sky.
 */
import { Mat4 } from "../../core/mat4";
import { VOLUMETRIC_CLOUD_STEPS, type VolumetricCloudQuality } from "../../core/graphics";
import { hexToLinear, type SkyCloudLayer, type SkySettings } from "../../sky/skyFormat";
import { cloudLight, skyLight } from "../../sky/skyMath";

/**
 * The tiling 3D noises (ADR 0689), each stored as a 2D atlas of its z slices (KSL samples 2D textures only): `size`³
 * texels, slices in `columns` × `rows` tiles of (size + 2)² texels, a texel of wrapped border round each so filtering
 * never reads the next tile. `base` is Perlin-Worley and three Worley octaves (RGBA), `detail` three Worley octaves.
 */
export const CLOUD_NOISE = {
  base: { size: 128, columns: 16, rows: 8 },
  detail: { size: 32, columns: 8, rows: 4 },
} as const;

export type CloudNoiseLayout = (typeof CLOUD_NOISE)[keyof typeof CLOUD_NOISE];

/** An atlas's size in texels: [width, height]. */
export const cloudAtlasSize = (n: CloudNoiseLayout): [number, number] => [n.columns * (n.size + 2), n.rows * (n.size + 2)];

/** Metres one period of the base noise spans at a layer's `scale` 1; the detail noise repeats 8 times in it. */
export const CLOUD_BASE_TILE = 12000;
export const CLOUD_DETAIL_RATIO = 8;
/**
 * ADR 0774: the edges of the smoothstep that spreads the base noise's shape (Perlin-Worley remapped by its Worley
 * octaves, Schneider's `base_cloud`) evenly over 0–1 before `coverage` cuts it. The generated shape is about normal,
 * mean 0.831 and standard deviation 0.036 (almost all of it within 0.75–0.90), so `coverage` taken straight against it
 * drew nothing below about 0.25 and only wisps below 0.4. A smoothstep over the mean ± 1.88 deviations has the normal
 * distribution's slope at its middle and stands in for its cumulative distribution: with it, `coverage` is about the
 * share of the shell's area holding cloud, as the sky format says it is.
 */
export const CLOUD_BASE_RANGE: readonly [number, number] = [0.763, 0.899];
/** Extinction per metre of the densest cloud at a layer's `density` 1. */
export const CLOUD_EXTINCTION = 0.02;
/** Metres of march along a view ray at most; clouds fade into the sky over its second half. */
export const CLOUD_MAX_DISTANCE = 50000;
/** Steps of the march towards the light from each sample. */
export const CLOUD_LIGHT_STEPS = 6;
/** The sky bake's (environment cubemap's) reduced march: view and light steps. */
export const CLOUD_BAKE_STEPS = 24;
export const CLOUD_BAKE_LIGHT_STEPS = 3;
/** Metres per second of wind per unit of a volumetric layer's `speed`. */
export const CLOUD_WIND_SCALE = 10;
/** The cloud shadow map (ADR 0689): texels a side, metres a side (centred on the camera), frames between updates. */
export const CLOUD_SHADOW_SIZE = 512;
export const CLOUD_SHADOW_EXTENT = 16000;
export const CLOUD_SHADOW_INTERVAL = 8;
/**
 * Metres along the sun's ray from the ground that a cloud shadow is traced, at most (Unreal's VolumetricCloud
 * `ShadowTracingDistance`, 15 km). A low sun's ray otherwise crosses tens of kilometres of the layer (24 km at 6°
 * through a 2.5 km shell), and the ground was always in shadow.
 */
export const CLOUD_SHADOW_TRACE = 15000;
/** How much of each new march the temporal resolve keeps (the rest is the reprojected history). */
export const CLOUD_HISTORY_BLEND = 0.12;

/** The cloud kernels' common vec4 uniforms (`cloudShader.ts` declares them), in packing order. */
export const CLOUD_UNIFORMS = [
  "cvCam", // -, camera height above the ground (m), -, -
  "cvShellA", // bottom (m), top (m), coverage 0–1, extinction per metre at full density
  "cvShapeA", // 1 / base noise period (1/m), 1 / detail period, cloud type 0–1, 1 if on
  "cvWindA", // the camera's x, z in the layer's noise frame (m, wrapped to its period: wind drift taken off), -, -
  "cvColA", // rgb tint
  "cvShellB",
  "cvShapeB",
  "cvWindB",
  "cvColB",
  "cvSun", // xyz towards the light (the sun, or the moon at night), -
  "cvSunCol", // rgb direct light on clouds
  "cvAmb", // rgb ambient light on clouds
  "cvMarch", // view steps (≤ 128), light steps (≤ 8), max distance (m), -
] as const;

export type CloudUniform = (typeof CLOUD_UNIFORMS)[number];

/** The enabled volumetric layers of a sky, lowest first (the march draws them front to back); none when `quality` is off. */
export function volumetricLayers(sky: SkySettings, quality: VolumetricCloudQuality): SkyCloudLayer[] {
  if (quality === "off") return [];
  return sky.clouds.filter((c) => c.enabled && c.type === "volumetric").sort((a, b) => a.bottom - b.bottom);
}

export interface CloudFrameInput {
  settings: SkySettings;
  /** Time of day in hours. */
  time: number;
  /** Seconds of animation (the wind's drift). */
  seconds: number;
  /** Degrees the Environment turns the sky (its `rotation`). */
  rotation: number;
  /** The camera's world position (m). */
  camera: readonly number[];
  quality: VolumetricCloudQuality;
  /** The sky bake's reduced march (`CLOUD_BAKE_STEPS`) rather than the tier's. */
  bake?: boolean;
  /** ADR 0725: the radiance of the sky's upper hemisphere from its last bake, in the sky's units; null before one. */
  skyAmbient?: readonly number[] | null;
}

const wrap = (v: number, period: number) => v - period * Math.floor(v / period);

/** The cloud kernels' uniforms (`CLOUD_UNIFORMS` order, four floats each). Reuses `out` when given. */
export function packCloudUniforms(f: CloudFrameInput, out = new Float32Array(CLOUD_UNIFORMS.length * 4)): Float32Array {
  out.fill(0);
  const s = f.settings;
  const sky: SkySettings = f.rotation ? { ...s, sun: { ...s.sun, northOffset: s.sun.northOffset + f.rotation } } : s;
  const set = (name: CloudUniform, x: number, y = 0, z = 0, w = 0) => {
    const o = CLOUD_UNIFORMS.indexOf(name) * 4;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = w;
  };
  const cx = f.camera[0] ?? 0, cy = f.camera[1] ?? 0, cz = f.camera[2] ?? 0;
  set("cvCam", 0, Math.max(1, cy));
  const layers = volumetricLayers(s, f.quality);
  const names: [CloudUniform, CloudUniform, CloudUniform, CloudUniform][] = [
    ["cvShellA", "cvShapeA", "cvWindA", "cvColA"],
    ["cvShellB", "cvShapeB", "cvWindB", "cvColB"],
  ];
  for (let i = 0; i < names.length && i < layers.length; i++) {
    const c = layers[i]!;
    const [shell, shape, wind, col] = names[i]!;
    const period = CLOUD_BASE_TILE * Math.max(c.scale, 0.05);
    const a = ((c.direction + sky.sun.northOffset) * Math.PI) / 180;
    const travel = c.speed * CLOUD_WIND_SCALE * f.seconds;
    set(shell, c.bottom, Math.max(c.top, c.bottom + 1), c.coverage, c.density * CLOUD_EXTINCTION);
    set(shape, 1 / period, CLOUD_DETAIL_RATIO / period, c.cloudType, 1);
    // Clockwise from north seen from above: north +Z, east +X. The noise frame moves with the wind.
    set(wind, wrap(cx - Math.sin(a) * travel + i * 3517, period), wrap(cz - Math.cos(a) * travel + i * 1723, period));
    const tint = hexToLinear(c.color);
    set(col, tint[0], tint[1], tint[2]);
  }
  const light = skyLight(sky, f.time);
  set("cvSun", light.direction[0]!, light.direction[1]!, light.direction[2]!);
  const { lit, ambient } = cloudLight(sky, f.time, f.skyAmbient);
  set("cvSunCol", lit[0], lit[1], lit[2]);
  set("cvAmb", ambient[0], ambient[1], ambient[2]);
  set("cvMarch", f.bake ? CLOUD_BAKE_STEPS : VOLUMETRIC_CLOUD_STEPS[f.quality], f.bake ? CLOUD_BAKE_LIGHT_STEPS : CLOUD_LIGHT_STEPS, CLOUD_MAX_DISTANCE);
  return out;
}

/** The march target's size for a view of `width` × `height` pixels: a quarter of its pixels (half each way). */
export const cloudTargetSize = (width: number, height: number): [number, number] => [Math.max(1, Math.ceil(width / 2)), Math.max(1, Math.ceil(height / 2))];

/**
 * Where a frame's march sits in the targets (ADR 0821 gap 38). The targets are made once for the largest size the view
 * draws at (`allocated`, in pixels); a frame draws a `drawn` view (dynamic resolution's size) as a march of a quarter
 * of those pixels, into the bottom-left of them, so a change of size never remakes them. `width` and `height` are the
 * march's texels this frame; `shareX` and `shareY` the part of each target they cover; `maxU` and `maxV` the farthest
 * a bilinear read may reach into it (half a texel inside, where the stale texels beyond begin).
 */
export interface CloudRegion {
  width: number;
  height: number;
  shareX: number;
  shareY: number;
  maxU: number;
  maxV: number;
}

/** A fresh region covering a whole target of `width` × `height` texels. */
export const wholeCloudRegion = (width = 1, height = 1): CloudRegion => ({ width, height, shareX: 1, shareY: 1, maxU: 1 - 0.5 / width, maxV: 1 - 0.5 / height });

/**
 * This frame's region of targets sized `cloudTargetSize(allocated)`, for a view drawn at `drawn` pixels (at most
 * `allocated`). The fraction of the view's size is `cloudTargetSize`'s: only the size it is a fraction of changes.
 * Written into `out` (no allocation: the march asks every frame) and returned.
 */
export function cloudRegion(allocated: { readonly width: number; readonly height: number }, drawn: { readonly width: number; readonly height: number }, out: CloudRegion): CloudRegion {
  const [aw, ah] = cloudTargetSize(allocated.width, allocated.height);
  const [dw, dh] = cloudTargetSize(Math.min(drawn.width, allocated.width), Math.min(drawn.height, allocated.height));
  out.width = Math.min(dw, aw);
  out.height = Math.min(dh, ah);
  out.shareX = out.width / aw;
  out.shareY = out.height / ah;
  out.maxU = out.shareX - 0.5 / aw;
  out.maxV = out.shareY - 0.5 / ah;
  return out;
}

/** The march's jitter for frame `frame`, 0–1: a golden-ratio sequence added to each pixel's interleaved gradient noise. */
export const cloudJitter = (frame: number): number => (frame * 0.6180339887) % 1;

/** Write a column-major 4×4 matrix's rows as four vec4s (`out[o..o+15]`), as the kernels' `cvInv0..3`-style uniforms take it. */
export function matrixRows(m: ArrayLike<number>, out: Float32Array, o = 0): void {
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[o + r * 4 + c] = m[c * 4 + r]!;
}

/** Cosine of the largest turn between frames that keeps the history: a sharper turn is a cut. */
const CUT_COS = Math.cos((25 * Math.PI) / 180);

/**
 * A camera's rotation-only view-projection (clouds are far enough to sit at infinity), its inverse and the previous
 * frame's, for the march (a ray per pixel), the temporal resolve (where a direction was last frame) and the sky (where
 * a direction is in the march's target). Matrices are column-major (clip = M · v), as Babylon's `Matrix.m` is read by
 * its shaders. No allocation per frame.
 */
export class CloudView {
  readonly viewProjection = new Float32Array(16);
  readonly inverse = new Float32Array(16);
  readonly previous = new Float32Array(16);
  private readonly view = new Float32Array(16);
  private readonly projection = new Float32Array(16);
  private readonly forward = new Float32Array(3);
  private frames = 0;

  /**
   * Take this frame's camera (`view` and `projection`, column-major): returns whether last frame's history may be
   * reprojected (false on the first frame, after `reset` and on a cut, a turn sharper than 25°).
   */
  update(view: ArrayLike<number>, projection: ArrayLike<number>): boolean {
    this.previous.set(this.viewProjection);
    for (let i = 0; i < 16; i++) {
      this.view[i] = view[i]!;
      this.projection[i] = projection[i]!;
    }
    this.view[12] = this.view[13] = this.view[14] = 0;
    Mat4.multiply(this.viewProjection, 0, this.projection, 0, this.view, 0);
    if (!Mat4.invert(this.inverse, 0, this.viewProjection, 0)) {
      this.frames = 0;
      return false;
    }
    // The view's forward axis (its third row): a cut when it turns too far.
    const fx = this.view[2]!, fy = this.view[6]!, fz = this.view[10]!;
    const turn = fx * this.forward[0]! + fy * this.forward[1]! + fz * this.forward[2]!;
    this.forward[0] = fx;
    this.forward[1] = fy;
    this.forward[2] = fz;
    const keep = this.frames > 0 && turn > CUT_COS;
    this.frames++;
    return keep;
  }

  /** Forget the history (the target was remade, the clouds changed). */
  reset(): void {
    this.frames = 0;
  }
}

/**
 * The cloud shadow at the camera, read back from the shadow map a few frames late, eased so the sun doesn't flicker:
 * `value` moves towards each sample with a half-second time constant. 1 (no shadow) until the first sample.
 */
export class CloudShadowFilter {
  value = 1;
  private target = 1;

  /** A new sample of the sunlight let through, 0–1. */
  sample(t: number): void {
    if (Number.isFinite(t)) this.target = Math.min(1, Math.max(0, t));
  }

  /** Advance `dt` seconds; returns the value. */
  step(dt: number): number {
    const k = 1 - Math.exp(-Math.max(0, dt) / 0.5);
    this.value += (this.target - this.value) * k;
    return this.value;
  }

  reset(): void {
    this.value = this.target = 1;
  }
}
