/**
 * Subsurface scattering (ADR 0691 §2, ADR 0785 §5), renderer-neutral: Christensen–Burley normalised diffusion, the
 * per-frame rotation TAA resolves, the table of at most 16 diffusion profiles a frame draws with, Golubev's adaptive
 * sample count, and the pre-integrated (Penner) lookup the tier without the pass uses. The Babylon pass
 * (`render/babylon/subsurfacePasses.ts`) uploads what these produce; its shader (`subsurfaceShaders.ts`) draws the disk
 * samples and evaluates the same profile per sample in KSL.
 *
 * **The profile.** Burley's normalised diffusion for a surface of albedo 1 and shape distance `d` (mm):
 * `R(r) = (e^(-r/d) + e^(-r/3d)) / (8π d r)`, which integrates to 1 over the plane. Each channel has its own `d`: a
 * skin material's `scatteringRadius` (mm) times its `scatteringColor`'s channel (linear, 0–1), so red, which travels
 * furthest in skin, gets the widest profile. This is HDRP's parameterisation ("scattering distance" per channel; its
 * shape parameter is `s = 1/d`).
 *
 * **Sampling.** The radial density `p(r) = 2πr R(r) = (e^(-r/d) + e^(-r/3d)) / 4d` has the CDF
 * `1 - e^(-r/d)/4 - 3e^(-r/3d)/4`, a function of `r/d` alone, so one set of unit radii (stratified by the CDF of the
 * widest channel, `d = 1`) serves every profile, scaled by its widest distance. Angles follow the golden angle; the
 * whole disk turns each frame (`subsurfaceRotation`). The CDF inverts in closed form: with `y = e^(-x/3)` it is the
 * cubic `y³ + 3y = 4(1 − u)`, whose one real root (Cardano) is `y = A − 1/A`, `A = ∛(2v + √(4v² + 1))`, `v = 1 − u`;
 * the shader takes each sample's radius from it, for however many samples the pixel takes.
 */
import type { SubsurfaceQuality } from "../core/graphics";
import { onceWarner, type WarnOnce } from "../core/onceWarnings";
import type { Color } from "../core/color";
import { srgbToLinear } from "../core/colorSpace";
import { defaultDiffusionProfile, type DiffusionProfileAsset, type DiffusionTexturingMode, type DiffusionTransmission } from "../scene/diffusionProfile";

/** Disk samples per pixel for each tier quality (0: no pass; skin uses the pre-integrated lookup). */
export const SUBSURFACE_SAMPLES: Readonly<Record<SubsurfaceQuality, number>> = { off: 0, low: 11, medium: 21, high: 32 };

/**
 * Distinct profiles a frame draws with (ADR 0785 §5.3: HDRP's 15 plus a default, up from ADR 0691's 8). The id is a
 * whole number in a half float, which holds whole numbers to 2048 exactly.
 */
export const SUBSURFACE_MAX_PROFILES = 16;

/**
 * The diffuse target's alpha for a subsurface pixel is this plus its profile id (0–15), plus
 * `SUBSURFACE_MASK_RANGE × (1 − mask)` for a pixel the subsurface mask scales down (ADR 0785 §5.2): a whole number
 * for skin (mask 1), as ADR 0691 wrote it. Babylon's PBR writes 0 or 1 there for every other surface (its geometry
 * coverage), so `alpha >= SUBSURFACE_ID_BASE - 0.5` marks a subsurface pixel.
 */
export const SUBSURFACE_ID_BASE = 2;

/**
 * How much of the alpha's fraction the subsurface mask takes (`SUBSURFACE_ID_BASE`): below 1 with room to spare, so
 * the id rounds down to itself from any mask (a half float near 17 steps by 1/64: the mask keeps about 1/48 steps).
 */
export const SUBSURFACE_MASK_RANGE = 0.75;

/** The share of a profile's energy its filter radius holds (HDRP's 99.7%). */
export const SUBSURFACE_ENERGY = 0.997;

/** The shortest shape distance a channel may have (mm): a black channel would divide by zero. */
const MIN_DISTANCE = 1e-4;

/** Burley's normalised diffusion `R(r)` at distance `r` for shape distance `d` (same units; albedo 1). */
export function burleyProfile(r: number, d: number): number {
  const x = Math.max(r, 1e-6 * d);
  return (Math.exp(-x / d) + Math.exp(-x / (3 * d))) / (8 * Math.PI * d * x);
}

/** The share of the profile's energy within distance `r` of the point light enters (its radial CDF). */
export function burleyCdf(r: number, d: number): number {
  const x = Math.max(0, r) / d;
  return 1 - 0.25 * Math.exp(-x) - 0.75 * Math.exp(-x / 3);
}

/**
 * The distance within which share `u` (0 ≤ u < 1) of the profile's energy lands (the CDF's inverse). Newton's method
 * from 0: the CDF is concave, so each step stays short of the root and the iteration climbs to it.
 */
export function burleyRadius(u: number, d: number): number {
  const target = Math.min(Math.max(u, 0), 1 - 1e-9);
  let x = 0;
  for (let i = 0; i < 64; i++) {
    const f = 1 - 0.25 * Math.exp(-x) - 0.75 * Math.exp(-x / 3) - target;
    const slope = 0.25 * (Math.exp(-x) + Math.exp(-x / 3));
    const step = f / slope;
    x -= step;
    if (Math.abs(step) < 1e-10 * Math.max(1, x)) break;
  }
  return x * d;
}

/** The distance (same units as `d`) holding `SUBSURFACE_ENERGY` of the profile: how far the blur reaches. */
export function burleyFilterRadius(d: number): number {
  return burleyRadius(SUBSURFACE_ENERGY, d);
}

/** What a skin material's scattering fields describe: a linear RGB tint (0–1) and a radius in millimetres. */
export interface SubsurfaceProfile {
  readonly color: readonly [number, number, number];
  /** Millimetres: the shape distance of a channel whose colour is 1. */
  readonly radius: number;
}

/** Each channel's shape distance in millimetres (`radius × color`), written to `out[0..2]`; returns the widest. */
export function burleyDistances(profile: SubsurfaceProfile, out: Float32Array | number[]): number {
  const radius = Math.max(0, Number.isFinite(profile.radius) ? profile.radius : 0);
  let widest = MIN_DISTANCE;
  for (let c = 0; c < 3; c++) {
    const v = profile.color[c];
    const d = Math.max(MIN_DISTANCE, radius * (Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0));
    out[c] = d;
    if (d > widest) widest = d;
  }
  return widest;
}

/** The frames after which the rotation sequence repeats (keeps the index small enough for exact float maths). */
const PERIOD = 4096;

/**
 * The disk's rotation this frame, in radians [0, 2π): the golden ratio's Weyl sequence, so successive frames spread
 * the samples' angles evenly and TAA (ADR 0685) averages them into a smooth blur. The shader adds a per-pixel offset.
 */
export function subsurfaceRotation(frame: number): number {
  const n = ((Math.floor(frame) % PERIOD) + PERIOD) % PERIOD;
  const f = n * 0.6180339887498949;
  return 2 * Math.PI * (f - Math.floor(f));
}

/**
 * What the renderer hands the frame each frame while the scene has skin and the tier runs the pass (else null): the
 * samples per pixel (`SUBSURFACE_SAMPLES[tier.subsurface]`, a build-time choice), the frame's profiles (values, read
 * each frame) and whether skin drew (the blur runs only then; the targets stay, so no material changes variant).
 */
export interface SubsurfaceFrameInput {
  readonly samples: number;
  readonly profiles: SubsurfaceProfileTable;
  /** Whether a skin draw was visible in the last rendered frame: the blur is skipped when not. */
  readonly drawn: boolean;
}

// --- Diffusion profiles (ADR 0785 §5) --------------------------------------------------------------------------------

/**
 * A resolved diffusion profile (ADR 0785 §5.1): what the frame's table holds a row of, from a profile asset
 * (`scene/diffusionProfile.ts`) or a skin material's inline scattering (`anonymousDiffusionProfile`). Colours linear.
 */
export interface DiffusionProfile {
  /** Per-channel shape (linear, 0–1). */
  readonly color: readonly [number, number, number];
  /** Millimetres: the scattering distance of a channel whose colour is 1. */
  readonly multiplier: number;
  /** Metres per world unit for this profile; distances are divided by it. */
  readonly worldScale: number;
  readonly texturingMode: DiffusionTexturingMode;
  readonly diffuseShadingPower: number;
  /** What a blur sample landing on another profile contributes (linear; black occludes, ADR 0691's rule). */
  readonly borderColor: readonly [number, number, number];
  readonly transmission: DiffusionTransmission;
  /** Linear. */
  readonly transmissionTint: readonly [number, number, number];
  /** Millimetres the thickness map's 0 and 1 stand for. */
  readonly thicknessRange: readonly [number, number];
}

/**
 * Floats per profile row in the pass's uniform (ADR 0785 §5.3), four vec4s:
 * 0. shape distance R, G, B (mm, × multiplier ÷ world scale), then the filter radius (`burleyFilterRadius` of the widest);
 * 1. border colour R, G, B, then the texturing mode (0 `postScatter`, 1 `prePostScatter`);
 * 2. transmission tint R, G, B, then the transmission mode (0 `none`, 1 `thin`, 2 `thick`);
 * 3. thickness range min and max (mm), the diffuse shading power, then 0.
 */
export const SUBSURFACE_PROFILE_ROW_FLOATS = 16;

/**
 * A skin material's inline `scatteringColor` × `scatteringRadius` (ADR 0691) as a profile: skin's defaults for every
 * other field, so a skin material without a profile asset renders as before (ADR 0785 §5.2).
 */
export function anonymousDiffusionProfile(profile: SubsurfaceProfile): DiffusionProfile {
  const skin = defaultDiffusionProfile();
  const linear = (c: Color): [number, number, number] => [srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b)];
  return {
    color: profile.color,
    multiplier: profile.radius,
    worldScale: skin.worldScale,
    texturingMode: skin.texturingMode,
    diffuseShadingPower: skin.diffuseShadingPower,
    borderColor: linear(skin.borderColor),
    transmission: skin.transmission,
    transmissionTint: linear(skin.transmissionTint),
    thicknessRange: skin.thicknessRange,
  };
}

const rowDistances = new Float32Array(3);
const rowProfile: { color: readonly [number, number, number]; radius: number } = { color: [0, 0, 0], radius: 0 };
const TEXTURING_IDS: Readonly<Record<DiffusionTexturingMode, number>> = { postScatter: 0, prePostScatter: 1 };
const TRANSMISSION_IDS: Readonly<Record<DiffusionTransmission, number>> = { none: 0, thin: 1, thick: 2 };

/**
 * Write `profile`'s row (`SUBSURFACE_PROFILE_ROW_FLOATS` floats, laid out as that constant says) to `out` at `offset`;
 * returns the widest shape distance (mm). Allocates nothing.
 */
export function packDiffusionProfileRow(profile: DiffusionProfile, out: Float32Array, offset: number): number {
  rowProfile.color = profile.color;
  rowProfile.radius = profile.multiplier;
  burleyDistances(rowProfile, rowDistances);
  const scale = profile.worldScale > 0 ? 1 / profile.worldScale : 1;
  let widest = 0;
  for (let c = 0; c < 3; c++) {
    const d = rowDistances[c] * scale;
    out[offset + c] = d;
    if (d > widest) widest = d;
  }
  out[offset + 3] = burleyFilterRadius(widest);
  const b = profile.borderColor, t = profile.transmissionTint;
  out[offset + 4] = b[0];
  out[offset + 5] = b[1];
  out[offset + 6] = b[2];
  out[offset + 7] = TEXTURING_IDS[profile.texturingMode];
  out[offset + 8] = t[0];
  out[offset + 9] = t[1];
  out[offset + 10] = t[2];
  out[offset + 11] = TRANSMISSION_IDS[profile.transmission];
  out[offset + 12] = profile.thicknessRange[0];
  out[offset + 13] = profile.thicknessRange[1];
  out[offset + 14] = profile.diffuseShadingPower;
  out[offset + 15] = 0;
  return widest;
}

/** A profile asset (`scene/diffusionProfile.ts`, colours sRGB) as the frame's table takes it: colours linear. */
export function diffusionProfileOf(asset: DiffusionProfileAsset): DiffusionProfile {
  const linear = (c: Color): [number, number, number] => [srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b)];
  return {
    color: linear(asset.scatteringColor),
    multiplier: asset.multiplier,
    worldScale: asset.worldScale,
    texturingMode: asset.texturingMode,
    diffuseShadingPower: asset.diffuseShadingPower,
    borderColor: linear(asset.borderColor),
    transmission: asset.transmission,
    transmissionTint: linear(asset.transmissionTint),
    thicknessRange: [asset.thicknessRange[0], asset.thicknessRange[1]],
  };
}

/**
 * The dielectric F0 of index of refraction `ior` against air (Schlick's `((n − 1)/(n + 1))²`): 0.04 at 1.5, 0.028 at
 * skin's 1.4. ADR 0785 §5.1: a profile's `ior` sets the F0 of the materials using it, unless they set
 * `specularIntensity` themselves.
 */
export function iorF0(ior: number): number {
  const n = Number.isFinite(ior) ? Math.max(1, ior) : 1.5;
  const r = (n - 1) / (n + 1);
  return r * r;
}

/**
 * The frame's profiles (ADR 0691 §2, ADR 0785 §5.3): at most `SUBSURFACE_MAX_PROFILES` distinct ones, each a profile id
 * a subsurface material writes into the diffuse target and the pass looks up. Equal profiles (equal rows) share an
 * id; past the limit a profile takes the nearest one's id (by its shape distances), with a warning (once per table).
 * `data` is the pass's uniform: per id, a row of `SUBSURFACE_PROFILE_ROW_FLOATS` (`packDiffusionProfileRow`). Adding a
 * profile already in the table allocates nothing.
 */
export class SubsurfaceProfileTable {
  /** Per id, its row (`SUBSURFACE_PROFILE_ROW_FLOATS` floats); zero past `count`. */
  readonly data = new Float32Array(SUBSURFACE_MAX_PROFILES * SUBSURFACE_PROFILE_ROW_FLOATS);
  private n = 0;
  private changes = 0;
  private readonly scratch = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);
  private readonly warn: WarnOnce;

  constructor(warn: WarnOnce = onceWarner({ prefix: "[myco] " })) {
    this.warn = warn;
  }

  /** Profiles in the table. */
  get count(): number {
    return this.n;
  }

  /** Counts every change to `data` (a new profile, a clear), so its uploader can skip unchanged frames. */
  get version(): number {
    return this.changes;
  }

  /** The id (0–15) `profile` draws with: an equal profile's, a new one, or past the limit the nearest one's. */
  add(profile: DiffusionProfile): number {
    const row = this.scratch;
    const widest = packDiffusionProfileRow(profile, row, 0);
    const same = 1e-10 * widest * widest;
    let nearest = 0;
    let best = Infinity;
    for (let id = 0; id < this.n; id++) {
      const o = id * SUBSURFACE_PROFILE_ROW_FLOATS;
      const dr = this.data[o] - row[0];
      const dg = this.data[o + 1] - row[1];
      const db = this.data[o + 2] - row[2];
      const dist = dr * dr + dg * dg + db * db;
      if (dist < best) {
        best = dist;
        nearest = id;
      }
      if (dist > same) continue;
      let equal = true;
      for (let k = 3; k < SUBSURFACE_PROFILE_ROW_FLOATS && equal; k++) equal = Math.abs(this.data[o + k] - row[k]) <= 1e-6 * Math.max(1, Math.abs(row[k]));
      if (equal) return id;
    }
    if (this.n < SUBSURFACE_MAX_PROFILES) {
      this.data.set(row, this.n * SUBSURFACE_PROFILE_ROW_FLOATS);
      this.changes++;
      return this.n++;
    }
    this.warn("subsurface-profiles", `more than ${SUBSURFACE_MAX_PROFILES} distinct diffusion profiles are drawn: the rest draw with the nearest one's (ADR 0785).`);
    return nearest;
  }

  /** Empties the table (ids handed out before are no longer valid). */
  clear(): void {
    if (this.n === 0) return;
    this.data.fill(0);
    this.n = 0;
    this.changes++;
  }
}

/** HDRP's pixels per disk sample (`SSS_PIXELS_PER_SAMPLE`): the adaptive count is the filter's area over this. */
const PIXELS_PER_SAMPLE = 4;

/**
 * Golubev's adaptive sample count (ADR 0785 §5.3): a pixel whose projected filter radius is `radiusPixels` takes this
 * many disk samples, at most `ceiling` (the tier's count, `SUBSURFACE_SAMPLES`), and 0 when the radius is under one pixel
 * (HDRP's Max Radius rule: the blur is skipped).
 */
export function subsurfaceSampleCount(radiusPixels: number, ceiling: number): number {
  if (!(radiusPixels >= 1) || !(ceiling >= 1)) return 0;
  // HDRP's SubsurfaceScattering.compute (Golubev 2018): one sample per few pixels of the filter's disk, within budget.
  const n = Math.floor((Math.PI * radiusPixels * radiusPixels) / PIXELS_PER_SAMPLE);
  return Math.min(Math.floor(ceiling), Math.max(1, n));
}

/** A material drawing with a profile, as a `SubsurfaceScene` holds it. */
export interface SubsurfaceMember {
  readonly profile: DiffusionProfile;
  /** Its id in the frame's table (`2 + id` in the diffuse target's alpha), set by the scene. */
  profileId: number;
}

/**
 * One scene's subsurface materials (ADR 0785 §5.3; replaces ADR 0691's `SkinScene`): skin, eyes and the `subsurface`
 * shader register here, their profiles go in the frame's table (rebuilt only when a profile changes), and `frame` hands
 * the pass its input. The renderer implements it per scene.
 */
export interface SubsurfaceScene {
  /** Live members. */
  readonly size: number;
  /** A member started drawing with a profile. */
  add(member: SubsurfaceMember): void;
  /** A member stopped (or was disposed). */
  remove(member: SubsurfaceMember): void;
  /** A member's profile changed. */
  changed(): void;
  /**
   * The frame's input for a tier's `quality`, or null (no members, or the tier has no pass); `warming` counts as drawn.
   * Rebuilds the table first when a profile changed. Allocates nothing.
   */
  frame(quality: SubsurfaceQuality, warming: boolean): SubsurfaceFrameInput | null;
}

/** The pre-integrated lookup's curvature axis ends at this curvature (1/mm: a 2 mm radius, tighter than ears). */
export const PREINTEGRATED_MAX_CURVATURE = 0.5;

/** Angle steps over half the ring (0 to π) when pre-integrating. */
const RING_STEPS = 64;

/**
 * Pre-integrated skin (Penner, "Pre-Integrated Skin Shading", 2011) for one channel of shape distance `d` (mm): the
 * diffuse light a point receives on a sphere of curvature `curvature` (1/mm) lit at `nDotL`, the light falling on a
 * ring through it spread by the profile. Penner sums Gaussians along the ring; Burley's profile has a 1/r peak, which
 * along a line has no finite integral, so here the profile's radial energy (its CDF over the chord distance) is laid
 * along the ring, half each side. At curvature 0 this is `max(nDotL, 0)`; on a curved surface light wraps past the
 * terminator, further for wider profiles.
 */
export function preintegratedSkin(nDotL: number, curvature: number, d: number): number {
  const c = Math.min(Math.max(nDotL, -1), 1);
  if (!(curvature > 0)) return Math.max(c, 0);
  const theta = Math.acos(c);
  const rho = 1 / curvature;
  let sum = 0;
  let total = 0;
  let prev = 0; // the CDF at the previous step's chord distance
  for (let k = 1; k <= RING_STEPS; k++) {
    const x1 = (k / RING_STEPS) * Math.PI;
    const cdf = burleyCdf(2 * rho * Math.sin(x1 / 2), d);
    const w = cdf - prev;
    prev = cdf;
    const x = ((k - 0.5) / RING_STEPS) * Math.PI;
    sum += w * 0.5 * (Math.max(Math.cos(theta + x), 0) + Math.max(Math.cos(theta - x), 0));
    total += w;
  }
  return total > 0 ? sum / total : Math.max(c, 0);
}

/**
 * Bakes the pre-integrated lookup for `profile` into `out` (RGBA, `width × height` texels, row by row): across, N·L
 * from -1 to 1; down, curvature from 0 to `PREINTEGRATED_MAX_CURVATURE`; alpha 1. Texel centres sample the axes. The
 * tier without the subsurface pass reads it in the skin material.
 */
export function bakePreintegratedSkin(profile: SubsurfaceProfile, width: number, height: number, out: Float32Array): void {
  const d = [0, 0, 0];
  burleyDistances(profile, d);
  for (let y = 0; y < height; y++) {
    const curvature = ((y + 0.5) / height) * PREINTEGRATED_MAX_CURVATURE;
    for (let x = 0; x < width; x++) {
      const nDotL = ((x + 0.5) / width) * 2 - 1;
      const o = 4 * (y * width + x);
      out[o] = preintegratedSkin(nDotL, curvature, d[0]);
      out[o + 1] = preintegratedSkin(nDotL, curvature, d[1]);
      out[o + 2] = preintegratedSkin(nDotL, curvature, d[2]);
      out[o + 3] = 1;
    }
  }
}
