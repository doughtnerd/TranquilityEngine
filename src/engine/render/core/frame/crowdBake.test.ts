// The crowds' bake as the core frame reads it (task D8c′): its numbers are the core's (`crowds/layout.rs`), and what the
// core finds by them in an encoded buffer is what the crowds3d fixture's walker and its bakes hold.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeCrowdClips } from "../../../models/crowd/clipsFile";
import { decodeImpostor } from "../../../models/crowd/impostor";
import { decodeVat } from "../../../models/crowd/vat";
import { Assets } from "../../../scene/Assets";
import { loadMeshes, type ModelMesh } from "../../../scene/models";
import { CrowdAgentTable, type CrowdBakes } from "../../crowds/agents";
import { CrowdFrame, CrowdFrames, type CrowdFrameArchetype } from "../../crowds/frames";
import { CROWD_LOD_IMPOSTOR, CROWD_LOD_LOD0, CROWD_LOD_VAT } from "../abi";
import { crowdParts, crowdSurfaces, encodeCrowdBake } from "./crowdBake";

const MODELS = new URL("../../../../../tools/render-core-frame/fixtures/crowds3d/models/", import.meta.url);
const file = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(name, MODELS)));

/** The core's constants, from its source. */
const source = readFileSync(new URL("../../../../../native/render/crates/render-core/src/crowds/layout.rs", import.meta.url), "utf8");
const core = (name: string): number => {
  const found = new RegExp(`pub const ${name}: \\w+ = (0x[0-9a-f_]+|\\d+);`).exec(source);
  if (!found) throw new Error(`layout.rs has no ${name}`);
  return Number(found[1]!.replaceAll("_", ""));
};

const archetype: CrowdFrameArchetype = {
  model: "walker.glb",
  tints: Float32Array.from([1, 0, 0, 0, 1, 0]),
  variants: 2,
  slots: 1,
  clips: ["none", "asset:models/walker.glb#Walk"],
  palettes: "walker.glb.crowdclips",
  vat: "walker.glb.crowdvat",
  impostor: "walker.glb.crowdimpostor",
  radius: 0.3,
};

let bakes: CrowdBakes;
let meshes: readonly ModelMesh[];

beforeEach(async () => {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "walker.glb": `data:model/gltf-binary;base64,${Buffer.from(file("walker.glb")).toString("base64")}` }));
  meshes = await loadMeshes("walker.glb");
  bakes = { clips: decodeCrowdClips(file("walker.glb.crowdclips"))!, vat: decodeVat(file("walker.glb.crowdvat")), impostor: decodeImpostor(file("walker.glb.crowdimpostor")) };
});
afterEach(() => Assets.clearSources());

function table(archetypes: readonly CrowdFrameArchetype[], given: CrowdBakes = bakes): CrowdAgentTable {
  const frames = new CrowdFrames(), t = new CrowdAgentTable(4);
  frames.add(new CrowdFrame(4, archetypes));
  t.syncFrames(frames);
  t.setBakes("walker.glb", given);
  return t;
}

describe("the crowds' bake for the core (task D8c′)", () => {
  it("counts in the core's words: whole records, a clip that starts inside the palettes, the most a mesh may have", () => {
    const palettes = bakes.clips.palettes, walk = palettes.clips[0]!, bones = palettes.bones;
    // the walk from its second frame on: its rows are a frame's joints into the palettes
    const later = { ...bakes, clips: { ...bakes.clips, palettes: { ...palettes, clips: [{ ...walk, firstRow: walk.firstRow + bones, frames: walk.frames - 1 }] } } };
    const { words } = encodeCrowdBake(table([archetype], later), [0], () => meshes, 1 << 26)!, floats = new Float32Array(words.buffer);
    const rowsAt = words[words[core("BAKE_HEADER_CLIPS_AT")]! + core("BAKE_CLIP_WORDS") + core("BAKE_CLIP_ROWS_AT")]!, joint = core("BAKE_JOINT_WORDS");
    expect(floats.slice(rowsAt, rowsAt + bones * joint)).toEqual(palettes.rows.slice((walk.firstRow + bones) * joint, (walk.firstRow + 2 * bones) * joint));
    expect(rowsAt - bones * joint).toBeGreaterThanOrEqual(core("BAKE_HEADER_WORDS"));
    // a part's record is whole: the words after the ones it names are its own zeroes, not the next piece's
    const near = words[words[core("BAKE_HEADER_ROWS_AT")]! + core("BAKE_ROW_PARTS") + CROWD_LOD_LOD0]!;
    expect(Array.from(words.subarray(near + core("BAKE_PART_VAT_AT"), near + core("BAKE_PART_WORDS")))).toEqual(Array(core("BAKE_PART_WORDS") - core("BAKE_PART_VAT_AT")).fill(0));
    // the corners' bits and the joints' above them, full
    const most = core("MESH_CORNERS_MASK"), cornered = (n: number) => () => [{ ...meshes[0]!, data: { ...meshes[0]!.data, indices: new Uint32Array(n) } }] as unknown as ModelMesh[];
    const full = encodeCrowdBake(table([archetype]), [0], cornered(most), 1 << 30)!;
    expect(full.meshes[0]![CROWD_LOD_LOD0]).toBe((most | (bones << core("MESH_JOINTS_SHIFT"))) >>> 0);
    expect(encodeCrowdBake(table([archetype]), [0], cornered(most + 1), 1 << 30)!.left).toEqual([expect.stringContaining(`${most + 1} corners of at most ${most}`)]);
  });

  it("holds the clips, the skinned mesh, the vertex animation and the card where the core reads them", () => {
    const t = table([archetype]);
    const { words, meshes: slots, left } = encodeCrowdBake(t, [3], () => meshes, 1 << 26)!;
    const floats = new Float32Array(words.buffer);
    expect(left).toEqual([]);
    expect(words[core("BAKE_HEADER_MAGIC")]).toBe(core("BAKE_MAGIC"));
    expect(words[core("BAKE_HEADER_ROWS")]).toBe(4); // archetype 0 is row 3 of the core's table
    expect(words[core("BAKE_HEADER_CLIPS")]).toBe(2);

    // the walk is the archetype's second clip
    const clip = words[core("BAKE_HEADER_CLIPS_AT")]! + core("BAKE_CLIP_WORDS");
    const walk = bakes.clips.palettes.clips[0]!, bones = bakes.clips.palettes.bones;
    expect([words[clip + core("BAKE_CLIP_FRAMES")], words[clip + core("BAKE_CLIP_JOINTS")]]).toEqual([walk.frames, bones]);
    const rowsAt = words[clip + core("BAKE_CLIP_ROWS_AT")]!;
    expect(floats.slice(rowsAt, rowsAt + bones * 12)).toEqual(bakes.clips.palettes.rows.slice(walk.firstRow * 12, (walk.firstRow + bones) * 12));
    expect([words[clip + core("BAKE_CLIP_VAT_FIRST")], words[clip + core("BAKE_CLIP_VAT_FRAMES")], words[clip + core("BAKE_CLIP_CARD")]]).toEqual([0, bakes.vat!.frames, 0]);
    // the clip nothing baked has no card
    expect(words[words[core("BAKE_HEADER_CLIPS_AT")]! + core("BAKE_CLIP_CARD")]).toBe(core("CROWD_NONE"));

    const row = words[core("BAKE_HEADER_ROWS_AT")]! + 3 * core("BAKE_ROW_WORDS");
    const part = (slot: number): number => words[row + core("BAKE_ROW_PARTS") + slot]!;
    const data = meshes[0]!.data, corners = data.indices.length, vertices = data.positions.length / 3;
    const near = part(CROWD_LOD_LOD0);
    expect([words[near + core("BAKE_PART_CORNERS")], words[near + core("BAKE_PART_VERTICES")]]).toEqual([corners, vertices]);
    const indicesAt = words[near + core("BAKE_PART_INDICES_AT")]!, verticesAt = words[near + core("BAKE_PART_VERTICES_AT")]!, stride = words[near + core("BAKE_PART_STRIDE")]!;
    expect(Array.from(words.subarray(indicesAt, indicesAt + corners))).toEqual(Array.from(data.indices));
    const influences = words[near + core("BAKE_PART_INFLUENCES")]!, skin = meshes[0]!.skin!;
    expect(influences).toBe(skin.influences);
    for (const v of [0, 25, vertices - 1]) {
      const at = verticesAt + v * stride;
      expect(floats.slice(at, at + 3)).toEqual(Float32Array.from(data.positions.slice(v * 3, v * 3 + 3)));
      expect(floats.slice(at + core("BAKE_VERTEX_NORMAL"), at + core("BAKE_VERTEX_NORMAL") + 3)).toEqual(Float32Array.from(data.normals!.slice(v * 3, v * 3 + 3)));
      expect(words[at + core("BAKE_VERTEX_JOINTS")]! & 0xffff).toBe(skin.joints[v * influences]);
      expect(floats[at + core("BAKE_VERTEX_JOINTS") + influences / 2]).toBe(skin.weights[v * influences]);
    }

    const vat = bakes.vat!, animated = part(CROWD_LOD_VAT), texelsAt = words[animated + core("BAKE_PART_VAT_AT")]!;
    for (const [frame, v] of [[0, 0], [3, 100], [vat.frames - 1, vertices - 1]] as const) {
      const at = texelsAt + (frame * vertices + v) * core("BAKE_TEXEL_WORDS");
      const from = ((frame * vat.rowsPerFrame + Math.floor(v / vat.width)) * vat.width + (v % vat.width)) * 4;
      expect(floats.slice(at, at + 3)).toEqual(Float32Array.from(vat.positions.slice(from, from + 3)));
      expect(floats.slice(at + 3, at + 6)).toEqual(Float32Array.from(vat.normals.slice(from, from + 3)));
    }

    const imp = bakes.impostor!, card = part(CROWD_LOD_IMPOSTOR);
    expect(["CORNERS", "COLUMNS", "ROWS", "DIRECTIONS", "FRAMES"].map((k) => words[card + core(`BAKE_PART_${k}`)])).toEqual([6, imp.columns, imp.rows, imp.directions, imp.frames]);
    expect(["HALF_WIDTH", "BOTTOM", "TOP"].map((k) => floats[card + core(`BAKE_PART_${k}`)])).toEqual([imp.halfWidth, imp.bottom, imp.top].map(Math.fround));

    const joints = core("MESH_JOINTS_SHIFT");
    expect([slots[0]![CROWD_LOD_LOD0], slots[0]![CROWD_LOD_VAT], slots[0]![CROWD_LOD_IMPOSTOR]]).toEqual([(corners | (bones << joints)) >>> 0, corners, 6]);
  });

  it("holds a mesh's tangents after a skinned vertex's weights, where the core's skinned tier reads them (K18)", () => {
    const near = (words: Uint32Array): number => words[words[core("BAKE_HEADER_ROWS_AT")]! + core("BAKE_ROW_WORDS") + core("BAKE_ROW_PARTS") + CROWD_LOD_LOD0]!;
    // the walker has none: no word of a vertex is a tangent's, and the part says so
    const plain = encodeCrowdBake(table([archetype]), [1], () => meshes, 1 << 26)!.words;
    const influences = plain[near(plain) + core("BAKE_PART_INFLUENCES")]!, skinned = core("BAKE_VERTEX_JOINTS") + influences / 2 + influences;
    expect([plain[near(plain) + core("BAKE_PART_TANGENT")], plain[near(plain) + core("BAKE_PART_STRIDE")]]).toEqual([0, skinned]);

    const count = meshes[0]!.data.positions.length / 3, tangents = new Float32Array(count * 4);
    for (let v = 0; v < count; v++) tangents.set([v, 0.5, -v, v % 2 ? -1 : 1], v * 4);
    const tangent = meshes.map((m, i) => (i === 0 ? { ...m, tangents } : m)) as unknown as ModelMesh[];
    const { words, left } = encodeCrowdBake(table([archetype]), [1], () => tangent, 1 << 26)!, floats = new Float32Array(words.buffer);
    expect(left).toEqual([]);
    const part = near(words), stride = words[part + core("BAKE_PART_STRIDE")]!, verticesAt = words[part + core("BAKE_PART_VERTICES_AT")]!;
    expect([words[part + core("BAKE_PART_TANGENT")], stride]).toEqual([skinned, skinned + 4]);
    for (const v of [0, 25, count - 1]) {
      const at = verticesAt + v * stride;
      expect(Array.from(floats.subarray(at + skinned, at + stride))).toEqual([v, 0.5, -v, v % 2 ? -1 : 1]);
      // the words before it are what they are without the stream
      const from = plain[near(plain) + core("BAKE_PART_VERTICES_AT")]! + v * skinned;
      expect(Array.from(words.subarray(at, at + skinned))).toEqual(Array.from(plain.subarray(from, from + skinned)));
    }
    // the vertex animation reads the same vertices by the same stride, and has no tangent of its own (a texel is a position and a normal)
    const animated = words[words[core("BAKE_HEADER_ROWS_AT")]! + core("BAKE_ROW_WORDS") + core("BAKE_ROW_PARTS") + CROWD_LOD_VAT]!;
    expect([words[animated + core("BAKE_PART_STRIDE")], words[animated + core("BAKE_PART_VERTICES_AT")], words[animated + core("BAKE_PART_TANGENT")]]).toEqual([stride, verticesAt, 0]);
    // a tangent array of another length is no stream (as a mesh's own: `meshStreams`)
    const short = meshes.map((m) => ({ ...m, tangents: new Float32Array(8) })) as unknown as ModelMesh[];
    const none = encodeCrowdBake(table([archetype]), [1], () => short, 1 << 26)!.words;
    expect(Array.from(none)).toEqual(Array.from(plain));
  });

  it("holds a model's parts once for all its archetypes, each with its own tints", () => {
    // vertex colours are the tint's mask; without them nothing is tinted
    const masked = meshes.map((m) => ({ ...m, data: { ...m.data, colors: new Float32Array((m.data.positions.length / 3) * 4).fill(1) } })) as unknown as ModelMesh[];
    const other = { ...archetype, tints: Float32Array.from([0, 0, 1]), variants: 1 };
    const { words } = encodeCrowdBake(table([archetype, other]), [1, 2], () => masked, 1 << 26)!;
    const floats = new Float32Array(words.buffer), at = (row: number): number => words[core("BAKE_HEADER_ROWS_AT")]! + row * core("BAKE_ROW_WORDS");
    expect(words.slice(at(1) + 3, at(1) + 8)).toEqual(words.slice(at(2) + 3, at(2) + 8));
    expect([words[at(1) + core("BAKE_ROW_VARIANTS")], words[at(2) + core("BAKE_ROW_VARIANTS")]]).toEqual([2, 1]);
    const tints = words[at(2) + core("BAKE_ROW_TINTS_AT")]!;
    expect(Array.from(floats.subarray(tints, tints + 3))).toEqual([0, 0, 1]);
    const plain = encodeCrowdBake(table([archetype]), [1], () => meshes, 1 << 26)!.words;
    expect(plain[plain[core("BAKE_HEADER_ROWS_AT")]! + core("BAKE_ROW_WORDS") + core("BAKE_ROW_VARIANTS")]).toBe(0);
  });

  it("leaves the vertex animation out, by name, when it does not fit, and answers null when nothing does", () => {
    const t = table([archetype]), whole = encodeCrowdBake(t, [1], () => meshes, 1 << 26)!;
    const less = encodeCrowdBake(t, [1], () => meshes, whole.words.byteLength - 4)!;
    expect(less.left).toEqual([expect.stringMatching(/vertex animation of walker\.glb does not fit/)]);
    expect([less.meshes[0]![CROWD_LOD_VAT], less.meshes[0]![CROWD_LOD_IMPOSTOR]]).toEqual([0, 6]);
    expect(less.words.byteLength).toBeLessThan(whole.words.byteLength);
    expect(encodeCrowdBake(t, [1], () => meshes, 1024)).toBeNull();
  });

  it("refuses by name a model with no skinned mesh, a bake of fewer joints, and another mesh's vertex animation", () => {
    const still = meshes.map((m) => ({ ...m, skin: undefined })) as unknown as ModelMesh[];
    const none = encodeCrowdBake(table([archetype]), [1], () => still, 1 << 26)!;
    expect(none.left).toEqual(["walker.glb has no skinned mesh: its crowd is not drawn"]);
    expect(Array.from(none.meshes[0]!)).toEqual([0, 0, 0, 0, 0]);
    const few = { ...bakes, clips: { ...bakes.clips, palettes: { ...bakes.clips.palettes, bones: 2 } } };
    expect(encodeCrowdBake(table([archetype], few), [1], () => meshes, 1 << 26)!.left).toEqual([expect.stringMatching(/names joint 6 of a bake of 2/)]);
    const vat = { ...bakes, vat: { ...bakes.vat!, vertices: 7 } };
    const wrong = encodeCrowdBake(table([archetype], vat), [1], () => meshes, 1 << 26)!;
    expect(wrong.left).toEqual([expect.stringMatching(/vertex animation is of another mesh \(7 vertices, not 144/)]);
    expect(wrong.meshes[0]![CROWD_LOD_VAT]).toBe(0);
  });

  it("draws the skinned meshes that are not hidden, with their surfaces once each", () => {
    const parts = crowdParts([...meshes, { ...meshes[0]!, hidden: true } as ModelMesh]);
    expect(parts).toEqual([...meshes]);
    expect(crowdSurfaces([...parts, ...parts]).map((s) => s.name)).toEqual(["Walker"]);
  });
});
