// Task K55: skinned and morphed meshes, built again in the rows their first build held (drawables, batches, meshes,
// skin instances; the palettes' runs in the arena and the morph weights' rows), draw what they drew the first time,
// posed and posed again; made in another order, so that a skin instance's row holds a skin of another vertex count and
// another palette, the same but for where a draw's bytes are. The drawer is driven through the port the Animation
// plugin's feature is handed (`skinDrawer.test.ts`). How a row is taken again and what is compared:
// `coreReuse.testSupport.ts`.
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SLOT, type MeshData, type ModelMesh } from "../../../scene/models";
import type { PaletteId, RenderFeature, SkinHost, SkinnedDrawable } from "../../feature/host";
import { skinnedSourceOf, type SkinnedModelFields, type SkinnedMeshSource } from "../../skinning/skinData";
import { MESH, SKIN_FLAGS, SKIN_INSTANCE, TABLE_BATCH, TABLE_DRAWABLE, TABLE_MESH, TABLE_SKIN_INSTANCE } from "../abi";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { builtAgain, CoreReuse, expectSame, inOrder, type Drawn } from "./coreReuse.testSupport";
import { skinDrawer } from "./skinDrawer";

const reuse = { now: null as CoreReuse | null };
afterEach(() => {
  reuse.now?.end();
  reuse.now = null;
});

/** A strip of `quads` quads along x (two vertices a column) with a skin of four influences over three joints and `targets` morph targets. */
function strip(quads: number, targets: number): SkinnedMeshSource {
  const columns = quads + 1, vertices = columns * 2;
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), tangents = new Float32Array(vertices * 4);
  const joints: number[] = [], weights: number[] = [], indices: number[] = [];
  for (let c = 0; c < columns; c++) {
    for (let v = 0; v < 2; v++) {
      const at = c * 2 + v;
      positions.set([c / quads, v, 0], at * 3);
      normals.set([0, 0, 1], at * 3);
      tangents.set([1, 0, 0, 1], at * 4);
      joints.push(c % 3, (c + 1) % 3, 0, 0);
      weights.push(0.75, 0.25, 0, 0);
    }
    if (c < quads) indices.push(c * 2, c * 2 + 2, c * 2 + 1, c * 2 + 2, c * 2 + 3, c * 2 + 1);
  }
  const data = { positions, normals, uvs: null, indices: new Uint32Array(indices), groups: [] } as unknown as MeshData;
  const fields: SkinnedModelFields = {
    skin: { influences: 4, joints, weights },
    morphTargets: Array.from({ length: targets }, (_, t) => ({ name: `t${t}`, positions: new Float32Array(vertices * 3).fill(0.25 * (t + 1)), normals: null })),
    tangents,
  };
  return skinnedSourceOf({ name: `Strip ${quads}`, data, surfaces: [DEFAULT_SLOT], ...fields } as ModelMesh);
}

/** `n` joints, each moved `by` metres along y times its index (12 floats a joint, row-major 3 × 4). */
const posed = (n: number, by: number): Float32Array => new Float32Array(Array.from({ length: n }, (_, j) => [1, 0, 0, 0, 0, 1, 0, j * by, 0, 0, 1, 0]).flat());
const at = (x: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];

/** The live skin instance rows as what they are of: their mesh's vertices, their joints and morph weights; sorted. */
function skins(r: CoreReuse): string[] {
  const t = r.host.table(SKIN_INSTANCE), m = r.host.table(MESH), out: string[] = [];
  for (let row = 1; row < t.flags.length; row++) {
    if (t.flags[row]! & SKIN_FLAGS.LIVE) out.push(`vertices ${m.vertexCount[t.mesh[row]! & HANDLE_INDEX_MASK]} joints ${t.joints[row]} morphs ${t.morphCount[row]} palette ${t.palette[row] ? 1 : 0}`);
  }
  return out.sort();
}

describe("a World built again in the rows it held draws as it did (K55): skinned and morphed meshes", () => {
  for (const tier of ["High", "Direct"]) {
    it(`three skinned drawables of two meshes and two palettes, posed and posed again (${tier})`, async () => {
      const r = (reuse.now = await new CoreReuse().start(tier, {}));
      let skin!: SkinHost;
      const own = { dispose() {} } as unknown as RenderFeature;
      skinDrawer(r.context, { feature: (port) => ((skin = port), own) });
      const small = strip(1, 1), large = strip(4, 2);
      let made: SkinnedDrawable[] = [], palettes: PaletteId[] = [];
      /** After the second pose: the skin rows, the vertices the kernel wrote in each of four frames, and the record. */
      const moved: { skins: string[]; wrote: number[]; drawn: Drawn }[] = [];
      const built = await builtAgain(
        r,
        async (order) => {
          // the two palettes change places with the order too: a palette's run in the arena is then another's
          const [three, four] = order === 0 ? [skin.palette("three"), skin.palette("four")] : (([b, a]) => [a, b])([skin.palette("four"), skin.palette("three")]);
          palettes = [three!, four!];
          skin.writePalette(three!, posed(3, 0.1));
          skin.writePalette(four!, posed(4, -0.05));
          const create = (source: SkinnedMeshSource, name: string, palette: PaletteId, weights: number[], x: number) => (): void => {
            const drawn = skin.create(source, name);
            drawn.setPalette(palette);
            drawn.setMorphWeights(weights);
            drawn.setWorldMatrix(at(x), 0);
            drawn.setEnabled(true);
            drawn.setShadows(true, true);
            drawn.setLayer(0);
            made.push(drawn);
          };
          await inOrder(order, [create(small, "small", three!, [0.5], -1.5), create(large, "large", four!, [0.25, 1], 0), create(small, "small again", four!, [1], 1.5)]);
        },
        () => {
          for (const drawn of made) drawn.dispose();
          for (const palette of palettes) skin.freePalette(palette);
          made = [];
        },
        async () => {
          // posed again: the kernel deforms each from its own palette, and each one's bounds follow
          skin.writePalette(palettes[0]!, posed(3, 0.4));
          skin.writePalette(palettes[1]!, posed(4, -0.3));
          const wrote: number[] = [];
          for (let i = 0; i < 4; i++) {
            await r.frames(1);
            wrote.push(r.host.diagnostics().skinnedVertices);
          }
          moved.push({ skins: skins(r), wrote, drawn: r.drawn() });
        },
        () => skins(r).length === 3 && r.drew("geometry", "colour", "shadow0", "shadow1", "shadow2"),
      );
      for (const table of [TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_SKIN_INSTANCE]) expect(built.held.get(table)?.length ?? 0, `rows held of table ${table}`).toBeGreaterThan(0);
      expect(moved[0]!.skins).toEqual(["vertices 10 joints 4 morphs 2 palette 1", "vertices 4 joints 3 morphs 1 palette 1", "vertices 4 joints 4 morphs 1 palette 1"]);
      expect(built.first.drawables).toHaveLength(3);
      // posed again, the kernel wrote every skin's vertices (4 + 10 + 4), from each one's own range: in every build
      expect(Math.max(...moved[0]!.wrote)).toBe(18);
      expect(built.first.counters.skinnedVertices).toBeGreaterThan(0);
      for (const later of [moved[1]!, moved[2]!]) {
        expect(later.skins).toEqual(moved[0]!.skins);
        expect(later.wrote).toEqual(moved[0]!.wrote);
        expect(later.drawn.drawables).toEqual(moved[0]!.drawn.drawables);
        expect(later.drawn.counters).toEqual(moved[0]!.drawn.counters);
      }
      // (the first skin of a World finds table 21 with no room, which the next frame's reserve mends: its rows are
      // made a frame after the others', so a later build's batches stand in another order)
      expectSame(built, false,(line) => line.startsWith("createRefused ") || line.includes("table 21 is full"));
    });
  }
});
