/**
 * An HLOD proxy's entry in `hlod.mycocells` (ADR 0786 §2.3): what the partition build writes for each HLOD cell and the
 * player range-reads (`scene/partition/hlodLoader.ts`), one self-contained entry per proxy so one range read brings a
 * proxy whole.
 *
 * Layout (little-endian): the magic `MYCOHLOD`, a u32 version (1), a u32 JSON length, the JSON header
 * (`HlodProxyHeader`, UTF-8, padded with spaces to 4 bytes), then the proxy as a baked model (`.mycomesh`, ADR 0090;
 * `models/bakedModel.ts`, read with `HLOD_PROXY_BAKE_SETTINGS`) to the entry's end. The baked model has one mesh per
 * proxy mesh, positions relative to the header's `origin`, each with one surface:
 * - **merged:** the surface is a placeholder; the header's `materials[i]` is the material asset the mesh draws with
 *   (the sources' own, kept).
 * - **approximate:** one mesh whose surface is the baked material: `map` the albedo atlas (sRGB, alpha = coverage),
 *   `normalMap` the normal atlas (object space, cell axes: not tangent space), `metalRoughMap` and `occlusionMap` the ORM
 *   atlas (glTF's packing), `emissiveMap` the emissive atlas (sRGB) with `emissive` = `emissiveScale` on each channel.
 *   The atlases are PNGs held inside the baked model. The header's `baked` names the material and its four textures.
 *
 * A mesh may carry what the other systems read (§2.4), stored as a model's are: its occluder stand-in for 0543's buffer
 * (`lods.occluder`, with LOD0 its only level, so `visibility/occlusion/occluders.ts` reads it as a model's) and its mesh
 * distance field for 0784's global field (`distanceField`). Entries written without them still read.
 *
 * Pure; renderer-free. Internal: not public API.
 */
import { encodeBakedModel } from "../bakedModel";
import type { StoredMeshField } from "../distanceField/format";
import { meshWithField } from "../distanceField/meshFields";
import { attachLods } from "../lod/meshLods";
import type { ModelMesh, SurfaceInfo, TextureInfo } from "../../scene/models";
import type { Bounds6, OccluderStandIn } from "../../scene/lod/types";
import type { HlodProxy } from "./types";

export const HLOD_PROXY_MAGIC = "MYCOHLOD";
export const HLOD_PROXY_VERSION = 1;

/** The settings a proxy's baked model is written and read with (`decodeBakedModel` refuses others). */
export const HLOD_PROXY_BAKE_SETTINGS = { scale: 1, upAxis: "y", normals: "import", facing: "forward" } as const;

/** The baked material of an `approximate` proxy: its name and its four textures' (§2.2 step 4). */
export interface HlodBakedMaterial {
  /** `hlod/<layer>/<x>_<z>`: unique in the partition. */
  readonly name: string;
  readonly textures: { readonly albedo: string; readonly normal: string; readonly orm: string; readonly emissive: string };
  /** Multiplies the emissive atlas's colour (0: nothing emits). */
  readonly emissiveScale: number;
  /** The normal atlas's space: object (the HLOD cell's axes). */
  readonly normalSpace: "object";
}

/** An entry's JSON header. */
export interface HlodProxyHeader {
  readonly cell: string;
  readonly layer: string;
  readonly origin: readonly [number, number, number];
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly triangles: number;
  readonly sourceTriangles: number;
  /** Per mesh of the baked model: its material asset reference (merged), or the baked material's name (approximate). */
  readonly materials: readonly string[];
  /** The baked material (approximate proxies only). */
  readonly baked?: HlodBakedMaterial;
  /**
   * The smallest sun shadow texel it casts into, metres: its layer's `error` or `texel` (§2.4 "Shadows": a proxy casts
   * into the coarse levels only). Absent: every level.
   */
  readonly casterTexel?: number;
}

/** An `approximate` proxy's four atlases as PNG files. */
export interface HlodAtlasPngs {
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  readonly orm: Uint8Array;
  readonly emissive: Uint8Array;
}

/** The baked material's name and its textures' for the proxy of HLOD cell `cell` (`"L,x,z"`) on layer `layer`. */
export function hlodBakedMaterialName(layer: string, cell: string): HlodBakedMaterial["textures"] & { readonly name: string } {
  const [, x, z] = cell.split(",");
  const name = `hlod/${layer}/${x}_${z}`;
  return { name, albedo: `${name}.albedo.png`, normal: `${name}.normal.png`, orm: `${name}.orm.png`, emissive: `${name}.emissive.png` };
}

const png = (bytes: Uint8Array): TextureInfo => ({ image: null, src: null, bytes, mimeType: "image/png" });

/** What each proxy mesh feeds the other systems (§2.4), by the proxy's mesh order; null or absent: nothing. */
export interface HlodProxyFeeds {
  /** Its occluder stand-in (`models/hlod/standIn.ts`), indices into the mesh's own positions. */
  readonly standIns?: readonly (OccluderStandIn | null)[];
  /** Its mesh distance field (0784's builder, over the mesh's own positions). */
  readonly fields?: readonly (StoredMeshField | null)[];
  /** The header's `casterTexel`. */
  readonly casterTexel?: number;
}

/** The box of `positions` (x, y, z). */
function boundsOf(positions: Float32Array): Bounds6 {
  let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    lx = Math.min(lx, positions[i]!);
    ly = Math.min(ly, positions[i + 1]!);
    lz = Math.min(lz, positions[i + 2]!);
    hx = Math.max(hx, positions[i]!);
    hy = Math.max(hy, positions[i + 1]!);
    hz = Math.max(hz, positions[i + 2]!);
  }
  return lx <= hx ? [lx, ly, lz, hx, hy, hz] : [0, 0, 0, 0, 0, 0];
}

/**
 * The entry of `proxy`; `baked` with an `approximate` proxy's atlases (its one mesh draws the baked material); `feeds`
 * with each mesh's stand-in and field.
 */
export function writeHlodProxyEntry(proxy: HlodProxy, baked: { readonly pngs: HlodAtlasPngs; readonly emissiveScale: number } | null, feeds: HlodProxyFeeds = {}): Uint8Array {
  const names = baked ? hlodBakedMaterialName(proxy.layer, proxy.cell) : null;
  const material: HlodBakedMaterial | undefined = names
    ? { name: names.name, textures: { albedo: names.albedo, normal: names.normal, orm: names.orm, emissive: names.emissive }, emissiveScale: baked!.emissiveScale, normalSpace: "object" }
    : undefined;
  const meshes: ModelMesh[] = proxy.meshes.map((m, i) => {
    const s = baked ? baked.emissiveScale : 0;
    const surface: SurfaceInfo = {
      name: material ? material.name : m.material,
      color: [1, 1, 1],
      opacity: 1,
      transparent: false,
      metalness: 1,
      roughness: 1,
      doubleSided: false,
      map: baked ? png(baked.pngs.albedo) : null,
      ...(baked && {
        normalMap: png(baked.pngs.normal),
        metalRoughMap: png(baked.pngs.orm),
        occlusionMap: png(baked.pngs.orm),
        emissiveMap: png(baked.pngs.emissive),
        emissive: [s, s, s] as const,
      }),
    };
    let mesh: ModelMesh = {
      name: String(i),
      data: { positions: m.streams.positions, normals: m.streams.normals, uvs: m.streams.uvs, colors: m.streams.colors, indices: m.indices, groups: [] },
      surfaces: [surface],
    };
    const standIn = feeds.standIns?.[i] ?? null;
    if (standIn) mesh = attachLods(mesh, { levels: [], occluder: standIn, bounds: boundsOf(m.streams.positions), pixelError: 1 });
    const field = feeds.fields?.[i] ?? null;
    if (field) mesh = meshWithField(mesh, field);
    return mesh;
  });
  const model = encodeBakedModel({ meshes }, HLOD_PROXY_BAKE_SETTINGS).bytes;
  const header: HlodProxyHeader = {
    cell: proxy.cell,
    layer: proxy.layer,
    origin: proxy.origin,
    bounds: proxy.bounds,
    triangles: proxy.triangles,
    sourceTriangles: proxy.sourceTriangles,
    materials: proxy.meshes.map((m) => (material ? material.name : m.material)),
    ...(material && { baked: material }),
    ...(feeds.casterTexel ? { casterTexel: feeds.casterTexel } : {}),
  };
  let json = JSON.stringify(header);
  while ((16 + new TextEncoder().encode(json).byteLength) % 4) json += " ";
  const text = new TextEncoder().encode(json);
  const out = new Uint8Array(16 + text.byteLength + model.byteLength);
  out.set(new TextEncoder().encode(HLOD_PROXY_MAGIC), 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, HLOD_PROXY_VERSION, true);
  view.setUint32(12, text.byteLength, true);
  out.set(text, 16);
  out.set(model, 16 + text.byteLength);
  return out;
}

/** An entry's header and its baked model's bytes (a view). Throws on another magic or version. */
export function readHlodProxyEntry(bytes: Uint8Array): { readonly header: HlodProxyHeader; readonly model: Uint8Array } {
  if (bytes.byteLength < 16 || new TextDecoder().decode(bytes.subarray(0, 8)) !== HLOD_PROXY_MAGIC) throw new Error("HLOD proxy: not a proxy entry");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);
  if (version !== HLOD_PROXY_VERSION) throw new Error(`HLOD proxy: version ${version}, this build reads ${HLOD_PROXY_VERSION}`);
  const length = view.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length))) as HlodProxyHeader;
  return { header, model: bytes.subarray(16 + length) };
}
