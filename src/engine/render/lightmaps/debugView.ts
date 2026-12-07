/**
 * The scene view's lightmap debug views (ADR 0690 §8), with no renderer types: what each lightmap view draws a
 * renderer mesh as. A renderer backend asks `lightmapDebugLook` per mesh and draws the answer; the editor's legend
 * reads the same colours. Pure.
 *
 * - **Texel density.** Each lightmapped mesh is coloured by its texels per world unit against the scene's target
 *   (`texelsPerUnit`), on a ramp over log₂ of the ratio (`DENSITY_RAMP`: blue at a quarter or less, green on target, red
 *   at four times or more), with a checker of lightmap texels over its UV2 so the density shows on the surface. Before
 *   a bake the density is what packing will give it (`texelsPerUnit × lightmapScale`, `packing.ts`); once baked it's
 *   measured from its atlas rectangle: `√(uvArea · (sx·W) · (sy·H) / surfaceArea)`, so a chart packing shrank to fit
 *   shows it. Meshes that don't contribute GI and meshes without UV2 take their own flat colours.
 * - **Charts.** Each baked mesh in its chart's colour: a hue per atlas, a shade per chart, with the same checker of its
 *   real atlas texels (aligned to the atlas grid). Unbaked, not-GI and no-UV2 meshes are flat.
 * - **Baked lighting.** The baked lightmap alone on a white, non-reflective surface (no albedo, no real-time lights);
 *   meshes without a lightmap are flat.
 */
import { DEFAULT_LIGHTMAP_SETTINGS } from "./settings";

/** Which lightmap view: texel density, the atlas charts, or the baked lighting alone. */
export type LightmapDebugMode = "density" | "charts" | "baked";

/** What a renderer backend needs to draw a lightmap view. */
export interface LightmapDebugSettings {
  readonly mode: LightmapDebugMode;
  /** The scene's target texels per world unit (its Lightmapping `texelsPerUnit`). */
  readonly texelsPerUnit: number;
}

/** Flat colours (0xRRGGBB) for meshes a view has nothing to show for. */
export const LIGHTMAP_DEBUG_COLORS = Object.freeze({
  /** The renderer doesn't contribute GI (it isn't baked; probes light it). */
  notGI: 0x4d4d4d,
  /** It contributes GI but the mesh has no second UV set, so it can't be lightmapped. */
  noUV2: 0xe040fb,
  /** It contributes GI and has UV2 but no lightmap yet (charts and baked lighting views). */
  unbaked: 0x262626,
});

/** One stop of the density ramp: a density / target ratio and its colour (0xRRGGBB). */
export interface DensityStop {
  readonly ratio: number;
  readonly color: number;
}

/** The density ramp, interpolated over log₂ of the ratio; the end colours hold past the ends. */
export const DENSITY_RAMP: readonly DensityStop[] = Object.freeze([
  { ratio: 0.25, color: 0x2a4bff },
  { ratio: 0.5, color: 0x1fc8e6 },
  { ratio: 1, color: 0x35c43a },
  { ratio: 2, color: 0xffa21f },
  { ratio: 4, color: 0xff2a2a },
]);

/** Steps per octave the density colour is rounded to, so meshes of nearly equal density share a colour (and a batch). */
const STEPS_PER_OCTAVE = 8;

const channel = (c: number, shift: number) => (c >> shift) & 255;
function mixColor(a: number, b: number, t: number): number {
  const m = (shift: number) => Math.round(channel(a, shift) + (channel(b, shift) - channel(a, shift)) * t);
  return (m(16) << 16) | (m(8) << 8) | m(0);
}

/** The ramp's colour for a density / target ratio (rounded to an eighth of an octave). Not finite or ≤ 0: the lowest. */
export function densityColor(ratio: number): number {
  const s = DENSITY_RAMP;
  if (!(ratio > 0) || !Number.isFinite(ratio)) return s[0]!.color;
  const l = Math.round(Math.log2(ratio) * STEPS_PER_OCTAVE) / STEPS_PER_OCTAVE;
  if (l <= Math.log2(s[0]!.ratio)) return s[0]!.color;
  for (let i = 1; i < s.length; i++) {
    const a = Math.log2(s[i - 1]!.ratio), b = Math.log2(s[i]!.ratio);
    if (l <= b) return mixColor(s[i - 1]!.color, s[i]!.color, (l - a) / (b - a));
  }
  return s[s.length - 1]!.color;
}

/** An HSL colour (h in turns, s and l in 0–1) as 0xRRGGBB. */
function hsl(h: number, s: number, l: number): number {
  const k = (n: number) => (n + h * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round((l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))) * 255);
  return (f(0) << 16) | (f(8) << 8) | f(4);
}

/** A string's FNV-1a hash (32 bits). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const GOLDEN_TURN = 0.381966; // 1 − 1/φ: neighbouring atlases get far-apart hues

/** A chart's colour: its atlas's hue (golden-angle steps), and a shade picked by its id, so charts of one atlas differ. */
export function chartColor(atlas: number, chart: string): number {
  const h = hash(chart);
  const hue = (Math.max(0, Math.floor(atlas)) * GOLDEN_TURN) % 1;
  return hsl(hue, [0.55, 0.85][h & 1]!, [0.42, 0.56, 0.7][(h >>> 1) % 3]!);
}

/** The colour atlas `index` is shown in by the charts view (its charts' middle shade), for a legend. */
export function atlasColor(index: number): number {
  return hsl((Math.max(0, Math.floor(index)) * GOLDEN_TURN) % 1, 0.7, 0.56);
}

/**
 * The world-space area of a mesh's triangles under the column-major 4 × 4 matrix at `m[o…o+15]` (each edge transformed,
 * so non-uniform scale counts as it does for the bake).
 */
export function worldSurfaceArea(positions: ArrayLike<number>, indices: ArrayLike<number>, m: ArrayLike<number>, o = 0): number {
  const m0 = m[o]!, m1 = m[o + 1]!, m2 = m[o + 2]!, m4 = m[o + 4]!, m5 = m[o + 5]!, m6 = m[o + 6]!, m8 = m[o + 8]!, m9 = m[o + 9]!, m10 = m[o + 10]!;
  let area = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const ex = positions[b]! - positions[a]!, ey = positions[b + 1]! - positions[a + 1]!, ez = positions[b + 2]! - positions[a + 2]!;
    const fx = positions[c]! - positions[a]!, fy = positions[c + 1]! - positions[a + 1]!, fz = positions[c + 2]! - positions[a + 2]!;
    const ux = m0 * ex + m4 * ey + m8 * ez, uy = m1 * ex + m5 * ey + m9 * ez, uz = m2 * ex + m6 * ey + m10 * ez;
    const vx = m0 * fx + m4 * fy + m8 * fz, vy = m1 * fx + m5 * fy + m9 * fz, vz = m2 * fx + m6 * fy + m10 * fz;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}

/** Where a baked mesh's chart went: its atlas, the atlas's size, and the scale-offset from UV2 into it. */
export interface DebugPlacement {
  readonly atlas: number;
  readonly width: number;
  readonly height: number;
  /** `[sx, sy, ox, oy]`: atlas UV = UV2 · s + o. */
  readonly scaleOffset: ArrayLike<number>;
}

/** One renderer mesh, as the lightmap views see it. */
export interface LightmapDebugInput {
  readonly contributeGI: boolean;
  /** The renderer's `lightmapScale` (1). */
  readonly lightmapScale: number;
  /** Whether the mesh has a second UV set. */
  readonly hasUV2: boolean;
  /** World-space area of its triangles (`worldSurfaceArea`). */
  readonly surfaceArea: number;
  /** UV2-space area of its triangles (`uvChartStats`). */
  readonly uvArea: number;
  /** Its chart in the bake, or null before one. */
  readonly placement: DebugPlacement | null;
  /** A stable id for its chart (renderer and mesh), which picks its shade in the charts view. */
  readonly chart: string;
}

/**
 * What a view draws a mesh as: one flat colour; a colour times a checker over UV2, with `cells` checker cells (texels)
 * per UV2 unit along u and v and the grid moved by `offset` cells (cell coordinate = UV2 · cells + offset); or the
 * baked lightmap alone.
 */
export type LightmapDebugLook =
  | { readonly kind: "flat"; readonly color: number }
  | { readonly kind: "checker"; readonly color: number; readonly cells: readonly [number, number]; readonly offset: readonly [number, number] }
  | { readonly kind: "baked" };

/** Texels per world unit a mesh gets: measured from its chart once baked, else what packing will give it. */
export function texelDensity(input: LightmapDebugInput, texelsPerUnit: number): number {
  const p = input.placement;
  if (!p) return texelsPerUnit * Math.max(0, Number.isFinite(input.lightmapScale) ? input.lightmapScale : 1);
  if (!(input.surfaceArea > 0) || !(input.uvArea > 0)) return 0;
  const ku = Math.abs(p.scaleOffset[0]!) * p.width, kv = Math.abs(p.scaleOffset[1]!) * p.height;
  return Math.sqrt((input.uvArea * ku * kv) / input.surfaceArea);
}

/** Rounded to 1/1000, so looks compare (and key materials) without float noise. */
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A baked chart's checker: its atlas texels per UV2 unit and the atlas grid's offset (wrapped to two cells). */
function atlasChecker(color: number, p: DebugPlacement): LightmapDebugLook {
  const [sx, sy, ox, oy] = [p.scaleOffset[0]!, p.scaleOffset[1]!, p.scaleOffset[2]!, p.scaleOffset[3]!];
  const wrap = (n: number) => r3(((n % 2) + 2) % 2);
  return { kind: "checker", color, cells: [r3(sx * p.width), r3(sy * p.height)], offset: [wrap(ox * p.width), wrap(oy * p.height)] };
}

/** What `settings.mode` draws one mesh as (see the module comment). */
export function lightmapDebugLook(settings: LightmapDebugSettings, input: LightmapDebugInput): LightmapDebugLook {
  if (!input.contributeGI) return { kind: "flat", color: LIGHTMAP_DEBUG_COLORS.notGI };
  if (!input.hasUV2) return { kind: "flat", color: LIGHTMAP_DEBUG_COLORS.noUV2 };
  const target = settings.texelsPerUnit > 0 && Number.isFinite(settings.texelsPerUnit) ? settings.texelsPerUnit : DEFAULT_LIGHTMAP_SETTINGS.texelsPerUnit;
  const p = input.placement;
  if (settings.mode === "baked") return p ? { kind: "baked" } : { kind: "flat", color: LIGHTMAP_DEBUG_COLORS.unbaked };
  if (settings.mode === "charts") return p ? atlasChecker(chartColor(p.atlas, input.chart), p) : { kind: "flat", color: LIGHTMAP_DEBUG_COLORS.unbaked };
  // Texel density.
  const density = texelDensity(input, target);
  const color = densityColor(density / target);
  if (p) return atlasChecker(color, p);
  if (!(input.surfaceArea > 0) || !(input.uvArea > 0)) return { kind: "flat", color };
  // Before a bake: packing's texels per UV2 unit (`k` in `packing.ts`), the grid from UV2's origin.
  const k = r3(density * Math.sqrt(input.surfaceArea / input.uvArea));
  return { kind: "checker", color, cells: [k, k], offset: [0, 0] };
}

/** A look's identity as a string: equal looks draw with one material. */
export function lookKey(look: LightmapDebugLook): string {
  if (look.kind === "baked") return "baked";
  if (look.kind === "flat") return `flat:${look.color}`;
  return `checker:${look.color}:${look.cells[0]}:${look.cells[1]}:${look.offset[0]}:${look.offset[1]}`;
}
