// ADR 0786 §4.2 (T24): the crowd bakes' container, clip palettes files, vertex animation and animated impostors, on
// tiny synthetic meshes (a quad on two bones) so nothing heavy runs here.
import { describe, expect, it } from "vitest";
import { CROWD_FAR_RULES } from "../../render/crowds/impostor";
import { decodeCrowdClips, encodeCrowdClips, selectBones } from "./clipsFile";
import { decodeCrowdFile, encodeCrowdFile } from "./crowdFile";
import { bakeImpostor, decodeImpostor, encodeImpostor } from "./impostor";
import type { ClipPalettes } from "./palettes";
import { bakeVat, decodeVat, encodeVat } from "./vat";

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const lift = (y: number) => [1, 0, 0, 0, 0, 1, 0, y, 0, 0, 1, 0];

/** Two bones; "walk" has 3 frames lifting bone 1 by 0, 0.1, 0.2 m; "idle" 1 frame at rest. */
function palettes(): ClipPalettes {
  const rows = [...identity, ...lift(0), ...identity, ...lift(0.1), ...identity, ...lift(0.2), ...identity, ...identity];
  return {
    rate: 30,
    bones: 2,
    clips: [
      { name: "walk", frames: 3, firstRow: 0, duration: 2 / 30, speed: 1.4 },
      { name: "idle", frames: 1, firstRow: 6, duration: 0, speed: 0 },
    ],
    rows: new Float32Array(rows),
  };
}

/** A 1 m × 2 m quad facing +Z, its bottom two vertices on bone 0 and its top two on bone 1. */
const quad = {
  positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 2, 0, -0.5, 2, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  joints: new Uint16Array([0, 0, 0, 0, 1, 0, 1, 0]),
  weights: new Float32Array([1, 0, 1, 0, 1, 0, 1, 0]),
  influences: 2,
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};

describe("the crowd file container", () => {
  it("round-trips a header and aligned sections, and refuses another magic, a version or a short file", () => {
    const bytes = encodeCrowdFile("MYCOTEST", { a: 1 }, [new Uint8Array([1, 2, 3]), new Float32Array([1.5, -2])]);
    const f = decodeCrowdFile<{ a: number }>("MYCOTEST", bytes)!;
    expect(f.header.a).toBe(1);
    expect([...f.sections[0]!]).toEqual([1, 2, 3]);
    expect(f.sections[1]!.byteOffset % 4).toBe(0);
    expect([...new Float32Array(f.sections[1]!.slice().buffer)]).toEqual([1.5, -2]);
    expect(decodeCrowdFile("MYCOELSE", bytes)).toBeNull();
    expect(decodeCrowdFile("MYCOTEST", bytes.subarray(0, 20))).toBeNull();
    const v2 = bytes.slice();
    v2[8] = 2;
    expect(decodeCrowdFile("MYCOTEST", v2)).toBeNull();
    expect(() => encodeCrowdFile("SHORT", {}, [])).toThrow();
  });
});

describe("crowd clips files", () => {
  it("round-trip the palettes and the reduced skeleton's, which are the kept bones' rows", () => {
    const p = palettes();
    const kept = Int32Array.of(1);
    const reduced = selectBones(p, kept);
    expect(reduced.bones).toBe(1);
    expect(reduced.clips.map((c) => [c.name, c.firstRow, c.frames])).toEqual([["walk", 0, 3], ["idle", 3, 1]]);
    expect([...reduced.rows.subarray(12, 24)]).toEqual(lift(0.1).map(Math.fround));
    const back = decodeCrowdClips(encodeCrowdClips({ palettes: p, reduced: { palettes: reduced, kept } }))!;
    expect(back.palettes.clips).toEqual(p.clips);
    expect([...back.palettes.rows]).toEqual([...p.rows]);
    expect([...back.reduced!.kept]).toEqual([1]);
    expect([...back.reduced!.palettes.rows]).toEqual([...reduced.rows]);
    expect(decodeCrowdClips(encodeCrowdClips({ palettes: p, reduced: null }))!.reduced).toBeNull();
  });
});

describe("vertex animation (tier 3)", () => {
  it("skins the far mesh at every baked frame into texels the far-tier rules address", () => {
    const vat = bakeVat(palettes(), quad, ["walk"]);
    expect([vat.vertices, vat.width, vat.rowsPerFrame, vat.frames]).toEqual([4, 4, 1, 3]);
    expect(vat.clips).toEqual([{ name: "walk", firstFrame: 0, frames: 3, duration: 2 / 30, speed: 1.4 }]);
    const texel = CROWD_FAR_RULES.js().fn("crowdVatTexel") as unknown as (v: number, f: number, w: number, r: number) => number[];
    const at = (v: number, f: number) => {
      const [x, y] = texel(v, f, vat.width, vat.rowsPerFrame);
      const o = (y! * vat.width + x!) * 4;
      return [...vat.positions.subarray(o, o + 4)].map((n) => Math.round(n * 1000) / 1000);
    };
    expect(at(0, 2)).toEqual([-0.5, 0, 0, 1]); // on bone 0: still
    expect(at(2, 0)).toEqual([0.5, 2, 0, 1]);
    expect(at(2, 2)).toEqual([0.5, 2.2, 0, 1]); // on bone 1: lifted 0.2 m at frame 2
    expect([...vat.normals.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    const back = decodeVat(encodeVat(vat))!;
    expect(back.clips).toEqual(vat.clips);
    expect([...back.positions]).toEqual([...vat.positions]);
  });

  it("refuses a clip that wasn't baked and joints past the skeleton", () => {
    expect(() => bakeVat(palettes(), quad, ["run"])).toThrow(/run/);
    expect(() => bakeVat(palettes(), { ...quad, joints: new Uint16Array([5, 0, 0, 0, 0, 0, 0, 0]) })).toThrow(/bone 5/);
  });
});

describe("animated impostors (tier 4)", () => {
  const options = { directions: 4, frames: 2, tileWidth: 8, tileHeight: 16, baseColor: [1, 0.5, 0] as const };

  it("lays out clip × view × frame tiles with one card for every pose", () => {
    const imp = bakeImpostor(palettes(), quad, ["walk", "idle"], options);
    expect(imp.clips.map((c) => c.name)).toEqual(["walk", "idle"]);
    expect(imp.columns * imp.rows).toBeGreaterThanOrEqual(2 * 4 * 2);
    expect([imp.width, imp.height]).toEqual([imp.columns * 8, imp.rows * 16]);
    expect(imp.bottom).toBe(0);
    expect(imp.top).toBeCloseTo(2.1, 5); // phases 0 and 0.5: baked frames 0 and 1
    expect(imp.halfWidth).toBeCloseTo(0.5, 5);
  });

  it("covers the quad seen from the front and back, and nothing edge-on", () => {
    const imp = bakeImpostor(palettes(), quad, ["walk"], options);
    const tile = CROWD_FAR_RULES.js().fn("crowdImpostorTile") as unknown as (c: number, d: number, f: number, nd: number, nf: number) => number;
    const covered = (d: number, f: number) => {
      const t = tile(0, d, f, 4, 2);
      const ox = (t % imp.columns) * 8, oy = Math.floor(t / imp.columns) * 16;
      let n = 0;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) if (imp.color[((oy + y) * imp.width + ox + x) * 4 + 3] === 255) n++;
      return n;
    };
    // From the front (view 0) and behind (view 2) the 1 m quad spans the whole card width; edge-on (views 1, 3), none.
    expect(covered(0, 0)).toBeGreaterThan(8 * 12);
    expect(covered(2, 0)).toBe(covered(0, 0));
    expect(covered(1, 0)).toBe(0);
    expect(covered(3, 0)).toBe(0);
    // Its colour is the base colour; its normal faces the eye from the front (z up) and away from behind.
    const t0 = tile(0, 0, 0, 4, 2), o0 = (Math.floor(t0 / imp.columns) * 16 * imp.width + (t0 % imp.columns) * 8 + 10 * imp.width + 4) * 4;
    expect([...imp.color.subarray(o0, o0 + 4)]).toEqual([255, 128, 0, 255]);
    expect(imp.normal[o0 + 2]).toBe(255);
    const t2 = tile(0, 2, 0, 4, 2), o2 = (Math.floor(t2 / imp.columns) * 16 * imp.width + (t2 % imp.columns) * 8 + 10 * imp.width + 4) * 4;
    expect(imp.normal[o2 + 2]).toBe(0);
    const back = decodeImpostor(encodeImpostor(imp))!;
    expect({ ...back, color: null, normal: null }).toEqual({ ...imp, color: null, normal: null });
    expect([...back.color]).toEqual([...imp.color]);
  });
});
