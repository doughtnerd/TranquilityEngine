/**
 * The HLOD `approximate` bake (ADR 0786 §2.2 step 3–4, T20): the proxy's material, baked from its sources into four
 * atlases over the proxy's new UVs (`approximate.ts`).
 *
 * - **Texels:** each proxy triangle is rasterised in UV space; a texel whose centre falls inside takes the triangle's
 *   interpolated cell-space position and normal.
 * - **Rays:** from `rayLength` out along the texel's normal, a ray back in over twice that (both ways along the normal),
 *   against the source triangles; the first hit is the surface the proxy stands for (seen from outside). Cast through
 *   `HlodRayCaster` (`rays.ts`'s BVH by default; see its comment for why not the lightmap core yet).
 * - **Materials:** the hit's material (by source surface) is sampled at the hit's interpolated UV through
 *   `HlodMaterialSampler` (the editor's: built-in and model materials from their textures, shader graphs by their GI
 *   colour, 0784's `materialColors`). The normal is the source's interpolated vertex normal (normal-map detail is not
 *   baked), stored in cell space: an object-space normal map, as the proxy is static.
 * - **Atlases** (RGBA8): albedo with coverage (alpha 0 where no ray hit; RGB sRGB-encoded, as any colour texture),
 *   normal (xyz × 0.5 + 0.5, coverage), ORM (occlusion, roughness, metallic, coverage; linear, glTF's packing) and
 *   emissive (colour ÷ `emissiveScale`, sRGB-encoded, coverage; the scale is the brightest linear channel, so HDR
 *   emissive survives 8 bits). Texels no ray hit take their neighbours' values
 *   (`render/textures/dilate.ts`, 0766), keeping alpha, so filtering never blends in black.
 *
 * Pure; renderer-free (the sampler is a port). Internal: not public API.
 */
import { linearToSrgb } from "../../core/colorSpace";
import { dilateTransparent } from "../../render/textures/dilate";
import type { VertexStreams } from "../lod/streams";
import { mergeParts, type HlodPart } from "./merge";
import { TriangleRays, type HlodRayCaster, type RayHit } from "./rays";
import { buildApproximateGeometry, HLOD_DEFAULT_TEXEL } from "./approximate";
import type { HlodBuildRequest, HlodProxy, HlodSourceMesh } from "./types";

/** What a material gives at a UV. Colours are linear, 0–1 (emissive unbounded). */
export interface HlodMaterialSample {
  r: number;
  g: number;
  b: number;
  a: number;
  roughness: number;
  metallic: number;
  occlusion: number;
  er: number;
  eg: number;
  eb: number;
}

/** Samples a source material (an asset reference) at a UV into `out`. */
export interface HlodMaterialSampler {
  sample(material: string, u: number, v: number, out: HlodMaterialSample): void;
}

/** The source triangles a bake casts against: merged in cell space, with their UVs and each triangle's material. */
export interface HlodBakeSource {
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  readonly uvs: Float32Array | null;
  readonly indices: Uint32Array;
  /** Per triangle, an index into `materials`. */
  readonly triangleMaterial: Uint32Array;
  readonly materials: readonly string[];
}

export interface HlodBakeOptions {
  readonly width: number;
  readonly height: number;
  /** How far out along the normal rays start, metres (`bakeApproximateProxy` gives 2 × the layer's texel, at least 0.5). */
  readonly rayLength: number;
  /** Default: a BVH over the source (`rays.ts`). */
  readonly caster?: HlodRayCaster;
}

/** The baked atlases. */
export interface HlodAtlases {
  readonly width: number;
  readonly height: number;
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  readonly orm: Uint8Array;
  readonly emissive: Uint8Array;
  /** Multiplies the emissive atlas's colour (0 when nothing emits). */
  readonly emissiveScale: number;
  /** Texels inside the proxy's triangles, and how many of them a ray hit. */
  readonly texels: number;
  readonly hits: number;
}

/** The sources of an HLOD cell, merged in cell space, every surface with its material index (see `HlodBakeSource`). */
export function hlodBakeSource(meshes: readonly HlodSourceMesh[]): HlodBakeSource {
  const materials: string[] = [];
  const parts: HlodPart[] = [];
  const partMaterial: number[] = [];
  for (const mesh of meshes) {
    const groups = mesh.groups.length ? mesh.groups : [{ start: 0, count: mesh.indices.length, materialIndex: 0 }];
    for (const g of groups) {
      const count = g.count - (g.count % 3);
      if (count <= 0) continue;
      const material = mesh.materials[g.materialIndex] ?? "";
      let m = materials.indexOf(material);
      if (m < 0) m = materials.push(material) - 1;
      parts.push({ mesh, start: g.start, count });
      partMaterial.push(m);
    }
  }
  if (parts.length === 0) return { positions: new Float32Array(0), normals: null, uvs: null, indices: new Uint32Array(0), triangleMaterial: new Uint32Array(0), materials };
  const merged = mergeParts(parts);
  const triangleMaterial = new Uint32Array(merged.indices.length / 3);
  let t = 0;
  parts.forEach((p, i) => {
    triangleMaterial.fill(partMaterial[i]!, t, t + p.count / 3);
    t += p.count / 3;
  });
  return { positions: merged.streams.positions, normals: merged.streams.normals, uvs: merged.streams.uvs, indices: merged.indices, triangleMaterial, materials };
}

/** Bakes the atlases of `proxy` (positions, normals, UVs) from `source` (see the module comment). */
export function bakeApproximateAtlases(proxy: { readonly streams: VertexStreams; readonly indices: Uint32Array }, source: HlodBakeSource, sampler: HlodMaterialSampler, options: HlodBakeOptions): HlodAtlases {
  const { width: W, height: H, rayLength } = options;
  if (!(W > 0 && H > 0)) throw new Error("HLOD bake: the atlas needs a size");
  if (!proxy.streams.uvs || !proxy.streams.normals) throw new Error("HLOD bake: the proxy needs UVs and normals");
  const caster = options.caster ?? new TriangleRays(source.positions, source.indices);
  const n = W * H;
  const albedo = new Uint8Array(n * 4), normal = new Uint8Array(n * 4), orm = new Uint8Array(n * 4);
  const emissiveF = new Float32Array(n * 3);
  const covered = new Uint8Array(n);
  const P = proxy.streams.positions, N = proxy.streams.normals, UV = proxy.streams.uvs, I = proxy.indices;
  const hit: RayHit = { t: 0, triangle: 0, u: 0, v: 0 };
  const s: HlodMaterialSample = { r: 0, g: 0, b: 0, a: 0, roughness: 0, metallic: 0, occlusion: 0, er: 0, eg: 0, eb: 0 };
  const sn = new Float64Array(3);
  let texels = 0, hits = 0, brightest = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t]!, b = I[t + 1]!, c = I[t + 2]!;
    const ax = UV[a * 2]! * W, ay = UV[a * 2 + 1]! * H, bx = UV[b * 2]! * W, by = UV[b * 2 + 1]! * H, cx = UV[c * 2]! * W, cy = UV[c * 2 + 1]! * H;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w1 = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area;
        const w2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
        const w0 = 1 - w1 - w2;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const texel = y * W + x;
        if (covered[texel]) continue;
        covered[texel] = 1;
        texels++;
        const ox = P[a * 3]! * w0 + P[b * 3]! * w1 + P[c * 3]! * w2;
        const oy = P[a * 3 + 1]! * w0 + P[b * 3 + 1]! * w1 + P[c * 3 + 1]! * w2;
        const oz = P[a * 3 + 2]! * w0 + P[b * 3 + 2]! * w1 + P[c * 3 + 2]! * w2;
        let nx = N[a * 3]! * w0 + N[b * 3]! * w1 + N[c * 3]! * w2;
        let ny = N[a * 3 + 1]! * w0 + N[b * 3 + 1]! * w1 + N[c * 3 + 1]! * w2;
        let nz = N[a * 3 + 2]! * w0 + N[b * 3 + 2]! * w1 + N[c * 3 + 2]! * w2;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        if (!caster.cast(ox + nx * rayLength, oy + ny * rayLength, oz + nz * rayLength, -nx, -ny, -nz, 0, rayLength * 2, hit)) continue;
        hits++;
        sampleHit(source, sampler, hit, s, sn, nx, ny, nz);
        const o = texel * 4;
        albedo[o] = srgbByte(s.r); albedo[o + 1] = srgbByte(s.g); albedo[o + 2] = srgbByte(s.b); albedo[o + 3] = 255;
        normal[o] = byte(sn[0]! * 0.5 + 0.5); normal[o + 1] = byte(sn[1]! * 0.5 + 0.5); normal[o + 2] = byte(sn[2]! * 0.5 + 0.5); normal[o + 3] = 255;
        orm[o] = byte(s.occlusion); orm[o + 1] = byte(s.roughness); orm[o + 2] = byte(s.metallic); orm[o + 3] = 255;
        emissiveF[texel * 3] = s.er; emissiveF[texel * 3 + 1] = s.eg; emissiveF[texel * 3 + 2] = s.eb;
        brightest = Math.max(brightest, s.er, s.eg, s.eb);
      }
    }
  }
  const emissive = new Uint8Array(n * 4);
  const inv = brightest > 0 ? 1 / brightest : 0;
  for (let i = 0; i < n; i++) {
    emissive[i * 4] = srgbByte(emissiveF[i * 3]! * inv); emissive[i * 4 + 1] = srgbByte(emissiveF[i * 3 + 1]! * inv); emissive[i * 4 + 2] = srgbByte(emissiveF[i * 3 + 2]! * inv);
    emissive[i * 4 + 3] = albedo[i * 4 + 3]!;
  }
  for (const atlas of [albedo, normal, orm, emissive]) dilateTransparent(W, H, atlas);
  return { width: W, height: H, albedo, normal, orm, emissive, emissiveScale: brightest, texels, hits };
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
const srgbByte = (v: number): number => byte(linearToSrgb(Math.max(0, Math.min(1, v))));

/** The hit's material sample and its interpolated source normal (facing the ray's start: toward `n`). */
function sampleHit(source: HlodBakeSource, sampler: HlodMaterialSampler, hit: RayHit, out: HlodMaterialSample, normal: Float64Array, nx: number, ny: number, nz: number): void {
  const t = hit.triangle, I = source.indices;
  const a = I[t * 3]!, b = I[t * 3 + 1]!, c = I[t * 3 + 2]!;
  const w1 = hit.u, w2 = hit.v, w0 = 1 - w1 - w2;
  let u = 0, v = 0;
  if (source.uvs) {
    u = source.uvs[a * 2]! * w0 + source.uvs[b * 2]! * w1 + source.uvs[c * 2]! * w2;
    v = source.uvs[a * 2 + 1]! * w0 + source.uvs[b * 2 + 1]! * w1 + source.uvs[c * 2 + 1]! * w2;
  }
  sampler.sample(source.materials[source.triangleMaterial[t]!] ?? "", u, v, out);
  const P = source.positions, Nn = source.normals;
  let x: number, y: number, z: number;
  if (Nn) {
    x = Nn[a * 3]! * w0 + Nn[b * 3]! * w1 + Nn[c * 3]! * w2;
    y = Nn[a * 3 + 1]! * w0 + Nn[b * 3 + 1]! * w1 + Nn[c * 3 + 1]! * w2;
    z = Nn[a * 3 + 2]! * w0 + Nn[b * 3 + 2]! * w1 + Nn[c * 3 + 2]! * w2;
  } else {
    const e1x = P[b * 3]! - P[a * 3]!, e1y = P[b * 3 + 1]! - P[a * 3 + 1]!, e1z = P[b * 3 + 2]! - P[a * 3 + 2]!;
    const e2x = P[c * 3]! - P[a * 3]!, e2y = P[c * 3 + 1]! - P[a * 3 + 1]!, e2z = P[c * 3 + 2]! - P[a * 3 + 2]!;
    x = e2y * e1z - e2z * e1y; y = e2z * e1x - e2x * e1z; z = e2x * e1y - e2y * e1x;
  }
  let len = Math.hypot(x, y, z) || 1;
  // A face hit from behind (thin geometry, flipped normals) shows its side facing the proxy.
  if (x * nx + y * ny + z * nz < 0) len = -len;
  normal[0] = x / len; normal[1] = y / len; normal[2] = z / len;
}

/** A sampler of flat colours by material (shader graphs' GI colour; tests): linear RGBA, rough 1, not metallic. */
export function flatMaterialSampler(colors: ReadonlyMap<string, readonly [number, number, number, number]>, emissive: ReadonlyMap<string, readonly [number, number, number]> = new Map()): HlodMaterialSampler {
  return {
    sample(material, _u, _v, out) {
      const c = colors.get(material) ?? [0.5, 0.5, 0.5, 1];
      const e = emissive.get(material) ?? [0, 0, 0];
      out.r = c[0]; out.g = c[1]; out.b = c[2]; out.a = c[3];
      out.roughness = 1; out.metallic = 0; out.occlusion = 1;
      out.er = e[0]; out.eg = e[1]; out.eb = e[2];
    },
  };
}

/**
 * An `approximate` proxy for `request` with its baked atlases: the geometry (`approximate.ts`), then the bake. The proxy's
 * one mesh names `material` (the build's writer names the material it makes from the atlases).
 */
export async function bakeApproximateProxy(request: HlodBuildRequest, sampler: HlodMaterialSampler, material = "", caster?: HlodRayCaster): Promise<{ proxy: HlodProxy; atlases: HlodAtlases }> {
  const geometry = await buildApproximateGeometry(request);
  const texel = request.layer.texel ?? HLOD_DEFAULT_TEXEL;
  const source = hlodBakeSource(request.meshes);
  const atlases = bakeApproximateAtlases(geometry, source, sampler, { width: geometry.atlasWidth, height: geometry.atlasHeight, rayLength: Math.max(0.5, texel * 2), caster });
  const bounds: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const p = geometry.streams.positions;
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { bounds[k] = Math.min(bounds[k]!, p[i + k]!); bounds[k + 3] = Math.max(bounds[k + 3]!, p[i + k]!); }
  if (p.length === 0) bounds.fill(0);
  const triangles = geometry.indices.length / 3;
  const proxy: HlodProxy = {
    cell: request.cell,
    layer: request.layer.name,
    origin: request.origin,
    meshes: triangles ? [{ material, streams: geometry.streams, indices: geometry.indices }] : [],
    sourceTriangles: geometry.sourceTriangles,
    triangles,
    bounds,
  };
  return { proxy, atlases };
}
