/**
 * @internal The crowds' bake as the core frame reads it (task D8c′; ruling R125): one buffer of words for every running
 * archetype, handed to the core as a host buffer (`crowdRows.ts`): the clips' palettes, the skinned mesh, the vertex
 * animation, the cards' atlas grid and the tints. The layout is the core's
 * (`native/render/crates/render-core/src/crowds/layout.rs`, `BAKE_*`; `crowdBake.test.ts` reads encoded buffers by that
 * file's numbers). Offsets are words from the buffer's start.
 *
 * **One part a tier's mesh.** A model's skinned meshes are joined into one part, in the order the crowd bake joined
 * them (`babylon/crowdDraws.ts`' `skinnedParts`: hidden ones and those of other influences left out), so an agent is one
 * draw's instance, and its vertex animation is indexed by the same vertices. The near mesh is the only skinned one:
 * LOD1 and the far tier have no slot of their own and draw it (as on Babylon's path), so an archetype's skinned agents
 * are one bin.
 *
 * Pure: no renderer, no asset access. Allocates; run when a crowd starts or a model's bake arrives, never in a frame.
 */
import type { ModelMesh, SurfaceInfo } from "../../../scene/models";
import { DEFAULT_SLOT } from "../../../scene/models";
import type { CrowdAgentTable } from "../../crowds/agents";
import { CROWD_TABLE } from "../../crowds/fill";
import { CLIP } from "../../crowds/layout";
import { jointsNeeded, skinnedSourceOf } from "../../skinning/skinData";
import { CROWD_LOD_IMPOSTOR, CROWD_LOD_LOD0, CROWD_LOD_VAT } from "../abi";

/** The words of each record, and the bits of `CrowdArchetype.meshes` (`crowds/layout.rs`). */
const CROWD_BAKE = {
  MAGIC: 0x4b424343,
  HEADER_WORDS: 8,
  CLIP_WORDS: 6,
  ROW_WORDS: 8,
  PART_WORDS: 16,
  JOINT_WORDS: 12,
  /** Position, normal, UV, the tint's mask; a skinned vertex's joints (two a word) and weights follow, then its tangent where the part has one. */
  VERTEX_JOINTS: 9,
  TEXEL_WORDS: 6,
  NONE: 0xffffffff,
  MESH_CORNERS_MASK: 0x003fffff,
  MESH_JOINTS_SHIFT: 22,
} as const;

/** The joints a palette may have (`meshes`' bits above the corners). */
const JOINTS_MOST = 1023;
/** The corners of a card: two triangles. */
const CARD = [0, 1, 2, 2, 1, 3] as const;

/** An encoded bake. */
export interface EncodedCrowdBake {
  readonly words: Uint32Array;
  /** `CrowdArchetype.meshes` of each archetype of the table (five a one; all 0: it has nothing to draw). */
  readonly meshes: readonly Uint32Array[];
  /** What was left out, one sentence a thing, to be said. */
  readonly left: readonly string[];
}

/** The meshes of a model its crowds draw, joined in this order (see the file's header). */
export function crowdParts(meshes: readonly ModelMesh[]): ModelMesh[] {
  const out: ModelMesh[] = [];
  let influences = 0;
  for (const mesh of meshes) {
    const skin = skinnedSourceOf(mesh).geometry.skin;
    if (!skin || mesh.hidden) continue;
    if (!influences) influences = skin.influences;
    if (skin.influences === influences) out.push(mesh);
  }
  return out;
}

/** The surfaces the parts' triangles draw with, each once, in order. */
export function crowdSurfaces(parts: readonly ModelMesh[]): SurfaceInfo[] {
  const out: SurfaceInfo[] = [];
  for (const part of parts) {
    const groups = part.data.groups;
    for (let g = 0; g < Math.max(1, groups.length); g++) {
      const surface = part.surfaces[groups[g]?.materialIndex ?? 0] ?? part.surfaces[0] ?? DEFAULT_SLOT;
      if (!out.includes(surface)) out.push(surface);
    }
  }
  return out;
}

/** The buffer while it is put together: pieces one after another, and where the next starts. */
class Pieces {
  private readonly pieces: Uint32Array[] = [];
  length = 0;

  /** Adds `words`; where they start. */
  add(words: Uint32Array | Float32Array): number {
    const at = this.length;
    this.pieces.push(words instanceof Uint32Array ? words : new Uint32Array(words.buffer, words.byteOffset, words.length));
    this.length += words.length;
    return at;
  }

  join(): Uint32Array {
    const out = new Uint32Array(this.length);
    let at = 0;
    for (const piece of this.pieces) {
      out.set(piece, at);
      at += piece.length;
    }
    return out;
  }
}

/** A model's parts in the buffer, by LOD slot (0: none), and what `CrowdArchetype.meshes` says of them. */
interface ModelParts {
  readonly parts: Uint32Array;
  readonly meshes: Uint32Array;
  /** Its meshes have a tint mask (vertex colours). */
  readonly masked: boolean;
}

/**
 * The bake of `table`'s archetypes: archetype `i` at the directory's entry `rows[i]` (its row of the crowd archetype
 * table), its model's meshes from `meshesOf` (null: not loaded). At most `mostBytes`: past that the vertex animations
 * are left out, largest first (those agents draw skinned), and with none left to leave out the answer is null (nothing
 * draws). What was left out is in `left`; null's reason is the caller's to say.
 */
export function encodeCrowdBake(table: CrowdAgentTable, rows: ArrayLike<number>, meshesOf: (model: string) => readonly ModelMesh[] | null, mostBytes: number): EncodedCrowdBake | null {
  const without = new Set<string>(), left: string[] = [];
  for (;;) {
    const made = encode(table, rows, meshesOf, without);
    if (made.words.byteLength <= mostBytes) return { ...made, left: [...made.left, ...left] };
    let largest: string | null = null, size = 0;
    for (const e of table.archetypes) {
      const texels = e.bakes?.vat?.positions.length ?? 0;
      if (texels > size && !without.has(e.source.model)) {
        size = texels;
        largest = e.source.model;
      }
    }
    if (largest === null) return null;
    without.add(largest);
    left.push(`the vertex animation of ${largest} does not fit the crowds' ${mostBytes >>> 20} MiB: its far agents draw skinned`);
  }
}

function encode(table: CrowdAgentTable, rows: ArrayLike<number>, meshesOf: (model: string) => readonly ModelMesh[] | null, without: ReadonlySet<string>): EncodedCrowdBake {
  const B = CROWD_BAKE, out = new Pieces(), left: string[] = [];
  const header = new Uint32Array(B.HEADER_WORDS);
  out.add(header);
  const bakedAt = out.add(table.baked);

  // the clip table: `CrowdAgentTable`'s, whose indices the agent rows carry
  const archetypes = table.archetypes, clipCount = table.clipWords.length / CLIP.words;
  const clips = new Uint32Array(clipCount * B.CLIP_WORDS);
  for (let g = 0; g < clipCount; g++) {
    const from = g * CLIP.words, far = (CROWD_TABLE.ARCHETYPES + archetypes.length + g) * 4, card = table.table[far + 2]!;
    clips.set([bakedAt + table.clipWords[from]! * B.JOINT_WORDS, table.clipWords[from + 1]!, table.clipWords[from + 2]!, table.table[far]!, table.table[far + 1]!, card < 0 ? B.NONE : card], g * B.CLIP_WORDS);
  }
  const clipsAt = out.add(clips);

  const models = new Map<string, ModelParts | null>();
  let entries = 1;
  for (let i = 0; i < archetypes.length; i++) entries = Math.max(entries, rows[i]! + 1);
  const directory = new Uint32Array(entries * B.ROW_WORDS);
  const meshes = archetypes.map((e, i) => {
    const model = e.source.model;
    let parts = models.get(model);
    if (parts === undefined) models.set(model, (parts = encodeModel(out, e.bakes, model, meshesOf(model), !without.has(model), left)));
    if (parts === null) return new Uint32Array(5);
    const { tints, slots, variants } = e.source;
    // without a mask nothing picks a slot, and the mesh draws untinted (as a mesh without vertex colours on Babylon's path)
    const tinted = parts.masked && variants > 0, slotCount = Math.max(1, slots);
    const colours = new Float32Array(tinted ? variants * slotCount * 3 : 0);
    for (let k = 0; k < colours.length; k++) colours[k] = tints[k] ?? 1;
    directory.set([out.add(colours), slotCount, tinted ? variants : 0, ...parts.parts], rows[i]! * B.ROW_WORDS);
    return parts.meshes;
  });
  header.set([B.MAGIC, entries, out.add(directory), clipCount, clipsAt]);
  return { words: out.join(), meshes, left };
}

/** `model`'s parts; null when it has nothing to draw (its meshes or bake not there, or refused by name). */
function encodeModel(out: Pieces, bakes: CrowdAgentTable["archetypes"][number]["bakes"], model: string, meshes: readonly ModelMesh[] | null, animated: boolean, left: string[]): ModelParts | null {
  if (bakes === null || meshes === null) return null;
  const B = CROWD_BAKE, joined = crowdParts(meshes);
  if (joined.length === 0) {
    left.push(`${model} has no skinned mesh: its crowd is not drawn`);
    return null;
  }
  const joints = bakes.clips.palettes.bones;
  let vertices = 0, corners = 0, used = 0;
  for (const mesh of joined) {
    vertices += mesh.data.positions.length / 3;
    corners += mesh.data.indices.length;
    used = Math.max(used, jointsNeeded(skinnedSourceOf(mesh).geometry));
  }
  const refused = joints > JOINTS_MOST ? `${joints} joints of at most ${JOINTS_MOST}` : corners > B.MESH_CORNERS_MASK ? `${corners} corners of at most ${B.MESH_CORNERS_MASK}` : used > joints ? `a mesh that names joint ${used - 1} of a bake of ${joints} (bake it again)` : null;
  if (refused !== null) {
    left.push(`${model} has ${refused}: its crowd is not drawn`);
    return null;
  }

  const influences = skinnedSourceOf(joined[0]!).geometry.skin!.influences;
  // The model's tangents (`ModelMesh.tangents`: x, y, z and the bitangent's sign), after the weights, where a joined
  // mesh has them (`BAKE_PART_TANGENT`; the review's K18): a mesh of the part without them writes 0, which the core
  // shades in the frame of the screen's derivatives.
  const skinnedWords = B.VERTEX_JOINTS + influences / 2 + influences;
  const tangentAt = joined.some((mesh) => tangentsOf(mesh) !== null) ? skinnedWords : 0;
  const stride = skinnedWords + (tangentAt ? 4 : 0);
  const indices = new Uint32Array(corners), words = new Uint32Array(vertices * stride), floats = new Float32Array(words.buffer);
  let first = 0, corner = 0, masked = false;
  for (const mesh of joined) {
    const { positions, normals, uvs, colors, indices: from } = mesh.data;
    const skin = skinnedSourceOf(mesh).geometry.skin!, count = positions.length / 3;
    const mask = colors && colors.length >= count * 4 ? colors : null;
    const tangents = tangentAt ? tangentsOf(mesh) : null;
    if (mask) masked = true;
    for (let k = 0; k < from.length; k++) indices[corner++] = first + from[k]!;
    for (let v = 0; v < count; v++) {
      const at = (first + v) * stride;
      for (let k = 0; k < 3; k++) {
        floats[at + k] = positions[v * 3 + k]!;
        floats[at + 3 + k] = normals ? normals[v * 3 + k]! : k === 1 ? 1 : 0;
      }
      floats[at + 6] = uvs ? uvs[v * 2]! : 0;
      floats[at + 7] = uvs ? uvs[v * 2 + 1]! : 0;
      floats[at + 8] = mask ? mask[v * 4]! : 0;
      for (let k = 0; k < influences; k += 2) words[at + B.VERTEX_JOINTS + k / 2] = (skin.joints[v * influences + k]! | (skin.joints[v * influences + k + 1]! << 16)) >>> 0;
      for (let k = 0; k < influences; k++) floats[at + B.VERTEX_JOINTS + influences / 2 + k] = skin.weights[v * influences + k]!;
      if (tangents) for (let k = 0; k < 4; k++) floats[at + tangentAt + k] = tangents[v * 4 + k]!;
    }
    first += count;
  }
  const indicesAt = out.add(indices), verticesAt = out.add(words);
  const parts = new Uint32Array(5), slots = new Uint32Array(5);
  parts[CROWD_LOD_LOD0] = out.add(part([corners, indicesAt, verticesAt, stride, vertices, influences, 0, tangentAt]));
  slots[CROWD_LOD_LOD0] = (corners | (joints << B.MESH_JOINTS_SHIFT)) >>> 0;

  const vat = bakes.vat;
  if (vat && vat.vertices !== vertices) left.push(`${model}'s vertex animation is of another mesh (${vat.vertices} vertices, not ${vertices}; bake it again): its far agents draw skinned`);
  else if (vat && animated) {
    const texels = new Float32Array(vat.frames * vertices * B.TEXEL_WORDS);
    for (let f = 0, to = 0; f < vat.frames; f++) {
      for (let v = 0; v < vertices; v++, to += B.TEXEL_WORDS) {
        const from = ((f * vat.rowsPerFrame + Math.floor(v / vat.width)) * vat.width + (v % vat.width)) * 4;
        for (let k = 0; k < 3; k++) {
          texels[to + k] = vat.positions[from + k]!;
          texels[to + 3 + k] = vat.normals[from + k]!;
        }
      }
    }
    parts[CROWD_LOD_VAT] = out.add(part([corners, indicesAt, verticesAt, stride, vertices, 0, out.add(texels)]));
    slots[CROWD_LOD_VAT] = corners;
  }

  const card = bakes.impostor;
  if (card) {
    const record = part([CARD.length, out.add(Uint32Array.from(CARD)), 0, 0, 4, 0, 0, 0, 0, 0, 0, card.columns, card.rows, card.directions, card.frames]);
    new Float32Array(record.buffer).set([card.halfWidth, card.bottom, card.top], 8);
    parts[CROWD_LOD_IMPOSTOR] = out.add(record);
    slots[CROWD_LOD_IMPOSTOR] = CARD.length;
  }
  return { parts, meshes: slots, masked };
}

/** A mesh's tangents where it has four numbers a vertex (as `meshBytes.ts`' `meshStreams` counts the stream), else null. */
function tangentsOf(mesh: ModelMesh): Float32Array | null {
  const tangents = mesh.tangents;
  return tangents && tangents.length === (mesh.data.positions.length / 3) * 4 ? tangents : null;
}

/** A part's record from its first words. */
function part(words: readonly number[]): Uint32Array {
  const out = new Uint32Array(CROWD_BAKE.PART_WORDS);
  out.set(words);
  return out;
}
