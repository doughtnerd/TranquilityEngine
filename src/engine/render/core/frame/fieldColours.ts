/**
 * @internal The one colour and light a thing in the distance field has for global illumination (table 33's `albedo` and
 * `emission`; CM4 task D8c1), from the core's own material rows: what the surface draws with, whatever gave it (a
 * material file, a script, a model's own surface). The rule is `gi/materialColors.ts`' (`GiColorMix`): a material's
 * colour times its texture's mean, the materials mixed by their triangles' area. `babylon/giMaterialFeed.ts` works the
 * same numbers out from the material files.
 */
import type { ModelMesh } from "../../../scene/models";
import { GiColorMix, type MaterialColors } from "../../gi/materialColors";
import { textureMeans } from "../../gi/textureMeans";
import { MATERIAL, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, SHADING_MODEL_UNLIT, type TableViews } from "../abi";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import type { MaterialTextureRef } from "./materialResolvers";

/** The textures a material row draws with (`which` 0: its base colour's, 1: its emission's); null: none. */
export type MaterialTextureOf = (material: number, which: 0 | 1) => MaterialTextureRef | null;

const areas = new WeakMap<ModelMesh, Float64Array>();

/** The area of each of `mesh`'s geometry groups, in its own units; one for a mesh with no groups. */
export function groupAreas(mesh: ModelMesh): Float64Array {
  const known = areas.get(mesh);
  if (known !== undefined) return known;
  const { positions: p, indices, groups } = mesh.data;
  const ranges = groups.length > 0 ? groups : [{ start: 0, count: indices.length }];
  const out = new Float64Array(ranges.length);
  for (let g = 0; g < ranges.length; g++) {
    const { start, count } = ranges[g]!;
    for (let t = start; t + 2 < start + count; t += 3) {
      const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
      const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
      const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
      out[g]! += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
  }
  areas.set(mesh, out);
  return out;
}

/** What is compared of a material row: its base colour (4), its emission (3), its surface kind and its shading model. */
const WORDS = 9;
const mean = (of: MaterialTextureRef | null): ArrayLike<number> | null => (of === null ? null : typeof of === "string" ? textureMeans.ofPath(of) : textureMeans.ofTexture(of));

/** A model mesh drawn with a run of material rows, and its colours. */
export class FieldColours {
  /** Linear; the fourth is the share of it that is there (a cutout's or a blended surface's mean alpha). */
  readonly albedo: [number, number, number, number] = [1, 1, 1, 1];
  readonly emission: [number, number, number] = [0, 0, 0];
  cutout = false;
  private readonly rows: Int32Array;
  private readonly seen: Float32Array;
  /** The two textures' rows of each material row: another texture of the same colour. */
  private readonly textures: Uint32Array;
  private means = -1;
  private readonly colours: MaterialColors = { albedo: [1, 1, 1, 1], emission: [0, 0, 0] };

  constructor(
    private readonly mesh: ModelMesh,
    /** The material rows' handles, one a geometry group. */
    private readonly materials: readonly number[],
  ) {
    this.rows = Int32Array.from(materials, (handle) => handle & HANDLE_INDEX_MASK);
    this.seen = new Float32Array(materials.length * WORDS).fill(NaN);
    this.textures = new Uint32Array(materials.length * 2);
  }

  /** Works the colours out again when a material row or a texture's mean is another. Whether they changed. Allocates nothing. */
  follow(t: TableViews<typeof MATERIAL>, textureOf: MaterialTextureOf, mix: GiColorMix): boolean {
    const { rows } = this;
    let moved = this.means !== textureMeans.version;
    for (let i = 0; i < rows.length; i++) if (this.differs(i, t, rows[i]!)) moved = true;
    return moved && this.work(textureOf, mix);
  }

  /** The colours from what is kept of the rows. Whether they changed. (Apart: its closures would cost each look at the rows a context.) */
  private work(textureOf: MaterialTextureOf, mix: GiColorMix): boolean {
    const { seen, materials } = this;
    const { albedo, emission } = this.colours as { albedo: number[]; emission: number[] };
    const area = groupAreas(this.mesh);
    let cutout = false;
    mix.begin();
    for (let i = 0; i < materials.length; i++) {
      const at = i * WORDS, kind = seen[at + 7]!;
      for (let k = 0; k < 4; k++) albedo[k] = seen[at + k]!;
      for (let k = 0; k < 3; k++) emission[k] = seen[at + 4 + k]!;
      cutout ||= kind === MATERIAL_SURFACE_CUTOUT;
      const alpha = kind === MATERIAL_SURFACE_OPAQUE ? "opaque" : "coverage";
      mix.add(this.colours, mean(textureOf(materials[i]!, 0)), mean(textureOf(materials[i]!, 1)), seen[at + 8] === SHADING_MODEL_UNLIT, alpha, area[i] ?? 0);
    }
    mix.end();
    // (after the lookups: the first of an image starts its mean, which moves the version when it is there)
    this.means = textureMeans.version;
    const was = this.albedo, lit = this.emission;
    const same = cutout === this.cutout && was[3] === mix.opacity && was.every((v, k) => k === 3 || v === mix.albedo[k]) && lit.every((v, k) => v === mix.emission[k]);
    this.cutout = cutout;
    for (let k = 0; k < 3; k++) {
      was[k] = mix.albedo[k]!;
      lit[k] = mix.emission[k]!;
    }
    was[3] = mix.opacity;
    return !same;
  }

  /** Keeps what is compared of material row `row`, the `i`th; whether it is another. (A column at a time: numbers of two kinds in one variable are boxed.) */
  private differs(i: number, t: TableViews<typeof MATERIAL>, row: number): boolean {
    const { seen, textures } = this, { baseColor, emissive } = t, at = i * WORDS;
    let differs = false;
    for (let k = 0; k < 4; k++) {
      if (seen[at + k]! === baseColor[row * 4 + k]!) continue;
      seen[at + k] = baseColor[row * 4 + k]!;
      differs = true;
    }
    for (let k = 0; k < 3; k++) {
      if (seen[at + 4 + k]! === emissive[row * 4 + k]!) continue;
      seen[at + 4 + k] = emissive[row * 4 + k]!;
      differs = true;
    }
    if (seen[at + 7]! !== t.surface[row]! || seen[at + 8]! !== t.shadingModel[row]!) {
      seen[at + 7] = t.surface[row]!;
      seen[at + 8] = t.shadingModel[row]!;
      differs = true;
    }
    if (textures[i * 2]! !== t.baseColorTexture[row]! || textures[i * 2 + 1]! !== t.emissiveTexture[row]!) {
      textures[i * 2] = t.baseColorTexture[row]!;
      textures[i * 2 + 1] = t.emissiveTexture[row]!;
      differs = true;
    }
    return differs;
  }
}
