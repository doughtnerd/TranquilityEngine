/**
 * The HLOD bake's material sampler in the import worker (ADR 0786 §2.2 step 3): what the editor gathered about each
 * source material (`editor/partition/hlodMaterials.ts`: constant colours, and its textures decoded to RGBA8) as plain,
 * structured-cloneable records sent with the `hlod` request, and the `HlodMaterialSampler` over them that `bake.ts`
 * reads at each ray's hit.
 *
 * A material samples as the lit shader shades it, without lighting: base colour = colour factor × albedo texture
 * (sRGB-decoded), roughness and metalness = factors × the metal/rough texture's green and blue (glTF's layout),
 * occlusion = 1 + strength × (the occlusion texture's red − 1), emissive = emissive factor × emission texture
 * (sRGB-decoded). Textures repeat (`tiling` scales the UV first) and are read bilinearly at texel centres, with v up as
 * the meshes' UVs (row 0 of an image is its top). A material the table doesn't hold samples mid grey, rough and dull,
 * as `flatMaterialSampler` does. Pure; renderer-free. Internal: not public API.
 */
import { srgbToLinear } from "../../core/colorSpace";
import type { HlodMaterialSample, HlodMaterialSampler } from "./bake";

/** An image decoded to RGBA8, row 0 at the top. */
export interface HlodTexture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** One source material as the bake samples it (see the module comment). Colours linear; emissive unbounded. */
export interface HlodMaterialData {
  readonly color: readonly [number, number, number, number];
  readonly roughness: number;
  readonly metalness: number;
  readonly emissive: readonly [number, number, number];
  readonly occlusionStrength?: number;
  /** UV repeats, `[x, y]` (default 1, 1). */
  readonly tiling?: readonly [number, number];
  /** Base colour (sRGB, alpha linear). */
  readonly albedo?: HlodTexture | null;
  /** Roughness in green, metalness in blue (linear). */
  readonly metalRough?: HlodTexture | null;
  /** Occlusion in red (linear). */
  readonly occlusion?: HlodTexture | null;
  /** Emission (sRGB). */
  readonly emission?: HlodTexture | null;
}

/** The materials a bake samples, by the asset reference `HlodSourceMesh.materials` names them with. */
export type HlodMaterialTable = Readonly<Record<string, HlodMaterialData>>;

/** sRGB bytes to linear, once. */
const SRGB = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

/** Bilinear RGBA of `t` at (u, v), repeating, into `out` as 0–1 values (`srgb`: RGB decoded). */
function texel(t: HlodTexture, u: number, v: number, srgb: boolean, out: Float64Array): void {
  const W = t.width, H = t.height, d = t.data;
  const x = (u - Math.floor(u)) * W - 0.5;
  const y = (1 - (v - Math.floor(v))) * H - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  out.fill(0);
  for (let k = 0; k < 4; k++) {
    const px = (((x0 + (k & 1)) % W) + W) % W, py = (((y0 + (k >> 1)) % H) + H) % H;
    const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
    const o = (py * W + px) * 4;
    for (let c = 0; c < 3; c++) out[c] += w * (srgb ? SRGB[d[o + c]!]! : d[o + c]! / 255);
    out[3] += (w * d[o + 3]!) / 255;
  }
}

/** A sampler over `table` (see the module comment). */
export function materialTableSampler(table: HlodMaterialTable): HlodMaterialSampler {
  const t = new Float64Array(4);
  return {
    sample(material: string, u: number, v: number, out: HlodMaterialSample): void {
      const m = table[material];
      if (!m) {
        out.r = out.g = out.b = 0.5;
        out.a = 1;
        out.roughness = 1;
        out.metallic = 0;
        out.occlusion = 1;
        out.er = out.eg = out.eb = 0;
        return;
      }
      const tu = u * (m.tiling?.[0] ?? 1), tv = v * (m.tiling?.[1] ?? 1);
      let r = m.color[0], g = m.color[1], b = m.color[2], a = m.color[3];
      if (m.albedo) {
        texel(m.albedo, tu, tv, true, t);
        r *= t[0]!; g *= t[1]!; b *= t[2]!; a *= t[3]!;
      }
      let roughness = m.roughness, metallic = m.metalness;
      if (m.metalRough) {
        texel(m.metalRough, tu, tv, false, t);
        roughness *= t[1]!;
        metallic *= t[2]!;
      }
      let occlusion = 1;
      if (m.occlusion) {
        texel(m.occlusion, tu, tv, false, t);
        occlusion = 1 + (m.occlusionStrength ?? 1) * (t[0]! - 1);
      }
      let er = m.emissive[0], eg = m.emissive[1], eb = m.emissive[2];
      if (m.emission) {
        texel(m.emission, tu, tv, true, t);
        er *= t[0]!; eg *= t[1]!; eb *= t[2]!;
      }
      out.r = r; out.g = g; out.b = b; out.a = a;
      out.roughness = roughness; out.metallic = metallic; out.occlusion = occlusion;
      out.er = er; out.eg = eg; out.eb = eb;
    },
  };
}
