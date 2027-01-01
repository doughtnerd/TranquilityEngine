// ADR 0783 §2: the light table, through what it uploads on a recording device. Each row as the layout says (the cone as
// Babylon's glTF scale and offset, unlimited range, area half-axes and shape, flags, the sample sphere), only the
// changed span uploaded, nothing in a steady frame, and growth by doubling with a new buffer and version.
import { describe, expect, it } from "vitest";
import { fakeGpu } from "./fakeGpu.testSupport";
import type { ManyLightDescription } from "./index";
import { LIGHT, LIGHT_FLAGS, LIGHT_TYPE, NONE, UNLIMITED_RANGE } from "./layout";
import { LightTable } from "./lightTable";

function light(over: Partial<ManyLightDescription> = {}): ManyLightDescription {
  return {
    type: "point",
    position: [1, 2, 3],
    direction: [0, 0, 1],
    axisX: [1, 0, 0],
    axisY: [0, 1, 0],
    areaShape: "rectangle",
    width: 1,
    height: 1,
    range: 10,
    color: [4, 5, 6],
    spotAngle: 60,
    spotSoftness: 0.5,
    iesRow: -1,
    castShadows: true,
    sourceRadius: 0.05,
    shadowSoftness: 0.3,
    virtualMap: -1,
    ...over,
  };
}

/** The last upload's rows, read as floats and as words. */
function lastUpload(gpu: ReturnType<typeof fakeGpu>): { f: (row: number, word: number) => number; u: (row: number, word: number) => number } {
  const w = gpu.commands.writes.at(-1)!;
  const words = new Uint32Array(w.words);
  const floats = new Float32Array(words.buffer);
  return { f: (r, i) => floats[r * LIGHT.WORDS + i]!, u: (r, i) => words[r * LIGHT.WORDS + i]! };
}

/** A half float of 1 in the flags' high half. */
const WHOLE_FOG = 0x3c00 * 2 ** LIGHT_FLAGS.FOG_SHIFT;

describe("rows", () => {
  it("a point light: position, range, colour, no cone, its sample sphere, shadows", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    table.set([light()], 1);
    const { f, u } = lastUpload(gpu);
    expect([f(0, 0), f(0, 1), f(0, 2)]).toEqual([1, 2, 3]);
    expect(f(0, LIGHT.RANGE)).toBe(10);
    expect([f(0, 4), f(0, 5), f(0, 6)]).toEqual([4, 5, 6]);
    expect(u(0, LIGHT.TYPE)).toBe(LIGHT_TYPE.POINT);
    expect(f(0, LIGHT.CONE_SCALE)).toBe(0);
    expect(f(0, LIGHT.CONE_OFFSET)).toBe(1);
    expect(f(0, LIGHT.SOURCE_RADIUS)).toBeCloseTo(0.05, 7);
    expect(u(0, LIGHT.FLAGS)).toBe(LIGHT_FLAGS.CASTS_SHADOWS | WHOLE_FOG);
    expect([u(0, LIGHT.IES), u(0, LIGHT.COOKIE), u(0, LIGHT.VIRTUAL_MAP)]).toEqual([NONE, NONE, NONE]);
    expect(table.count).toBe(1);
  });
  it("no range is unlimited; softer shadows widen the sphere", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    table.set([light({ range: 0, shadowSoftness: 0.6, castShadows: false })], 1);
    const { f, u } = lastUpload(gpu);
    expect(f(0, LIGHT.RANGE)).toBe(UNLIMITED_RANGE);
    expect(f(0, LIGHT.SOURCE_RADIUS)).toBeCloseTo(0.1, 7);
    expect(u(0, LIGHT.FLAGS)).toBe(WHOLE_FOG);
  });
  it("its share of the fog is a half float in the flags' high half: 1 when nobody says, never below 0", () => {
    for (const [share, bits] of [[undefined, 0x3c00], [0, 0], [-1, 0], [0.5, 0x3800], [3, 0x4200]] as const) {
      const gpu = fakeGpu();
      const table = new LightTable(gpu.device, gpu.commands);
      table.set([light(share === undefined ? {} : { fogShare: share })], 1);
      const flags = lastUpload(gpu).u(0, LIGHT.FLAGS);
      expect(flags >>> LIGHT_FLAGS.FOG_SHIFT).toBe(bits);
      expect(flags & 0xffff).toBe(LIGHT_FLAGS.CASTS_SHADOWS);
    }
  });
  it("a spot: Babylon's glTF cone, 0 at the outer edge and 1 inside the inner", () => {
    for (const [angle, softness] of [[60, 0.5], [30, 0], [120, 1], [0.5, 0.2], [200, 0.3]] as const) {
      const gpu = fakeGpu();
      const table = new LightTable(gpu.device, gpu.commands);
      table.set([light({ type: "spot", spotAngle: angle, spotSoftness: softness, iesRow: 3 })], 1);
      const { f, u } = lastUpload(gpu);
      const a = (Math.min(Math.max(angle, 1), 179) * Math.PI) / 180;
      const inner = a * (1 - softness);
      const cone = (cos: number) => Math.min(Math.max(cos * f(0, LIGHT.CONE_SCALE) + f(0, LIGHT.CONE_OFFSET), 0), 1);
      expect(cone(Math.cos(a / 2))).toBeCloseTo(0, 4);
      // Babylon floors the cone's width at 0.001 in cosine, as the table does (a 1° spot never reaches 1).
      if (Math.cos(inner / 2) - Math.cos(a / 2) > 0.001) {
        expect(cone(Math.cos(inner / 2))).toBeCloseTo(1, 3);
        expect(cone(1)).toBe(1);
      }
      expect(u(0, LIGHT.TYPE)).toBe(LIGHT_TYPE.SPOT);
      expect(u(0, LIGHT.IES)).toBe(3);
    }
  });
  it("an area light: half-axes, shape, no sample sphere, its virtual map", () => {
    for (const shape of ["rectangle", "disc", "tube"] as const) {
      const gpu = fakeGpu();
      const table = new LightTable(gpu.device, gpu.commands);
      table.set([light({ type: "area", areaShape: shape, width: 4, height: 2, axisX: [0, 0, 1], axisY: [1, 0, 0], virtualMap: 7 })], 1);
      const { f, u } = lastUpload(gpu);
      expect([f(0, 12), f(0, 13), f(0, 14)]).toEqual([0, 0, 2]);
      expect([f(0, 16), f(0, 17), f(0, 18)]).toEqual([1, 0, 0]);
      expect(f(0, LIGHT.SOURCE_RADIUS)).toBe(0);
      const flags = u(0, LIGHT.FLAGS);
      expect((flags >> LIGHT_FLAGS.SHAPE_SHIFT) & LIGHT_FLAGS.SHAPE_MASK).toBe({ rectangle: 0, disc: 1, tube: 2 }[shape]);
      expect(flags & LIGHT_FLAGS.VIRTUAL_MAP).toBe(LIGHT_FLAGS.VIRTUAL_MAP);
      expect(u(0, LIGHT.VIRTUAL_MAP)).toBe(7);
    }
  });
});

describe("uploads", () => {
  it("uploads nothing in a steady frame, and only the changed span after a change", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    const lights = Array.from({ length: 10 }, (_, i) => light({ position: [i, 0, 0] }));
    table.set(lights, 10);
    expect(gpu.commands.writes).toHaveLength(1);
    table.set(lights, 10);
    expect(gpu.commands.writes).toHaveLength(1);
    lights[3] = light({ position: [3, 1, 0] });
    lights[6] = light({ position: [6, 1, 0] });
    table.set(lights, 10);
    expect(gpu.commands.writes).toHaveLength(2);
    expect(gpu.commands.writes[1]!.words).toHaveLength(4 * LIGHT.WORDS);
    expect(new Float32Array(new Uint32Array(gpu.commands.writes[1]!.words).buffer)[1]).toBe(1);
  });
  it("uses only the first count lights, and fewer rows upload nothing", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    const lights = Array.from({ length: 10 }, (_, i) => light({ position: [i, 0, 0] }));
    table.set(lights, 4);
    expect(gpu.commands.writes[0]!.words).toHaveLength(4 * LIGHT.WORDS);
    table.set(lights, 2);
    expect(table.count).toBe(2);
    expect(gpu.commands.writes).toHaveLength(1);
  });
  it("grows by doubling into a new buffer, uploads every row and counts a version", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands, 4);
    const first = table.buffer;
    const lights = Array.from({ length: 9 }, (_, i) => light({ position: [i, 0, 0] }));
    table.set(lights, 3);
    expect(table.version).toBe(0);
    table.set(lights, 9);
    expect(table.capacity).toBe(16);
    expect(table.version).toBe(1);
    expect(table.buffer).not.toBe(first);
    expect((first as { destroyed?: boolean }).destroyed).toBe(true);
    expect(gpu.commands.writes.at(-1)!.words).toHaveLength(9 * LIGHT.WORDS);
    expect(gpu.buffers.at(-1)).toMatchObject({ size: 16 * LIGHT.WORDS * 4, label: "many lights table" });
  });
});

describe("the lights that went and came (K129)", () => {
  const at = (x: number, over: Partial<ManyLightDescription> = {}) => light({ position: [x, 0, 0], ...over });
  const four = [at(0), at(1), at(2), at(3)];
  /** A table that held `was` when a view was lit, then `now`; the x of the rows told. */
  function told(was: ManyLightDescription[], now: ManyLightDescription[]): { gone: number[]; came: number[] } {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    table.set(was, was.length);
    const seen = table.changesSince(-1).state;
    table.set(now, now.length);
    gpu.commands.writes.length = 0;
    const { gone, came } = table.changesSince(seen);
    const spans = gpu.commands.writes.map((w) => new Float32Array(new Uint32Array(w.words).buffer));
    const places = (span: Float32Array | undefined, count: number) => Array.from({ length: count }, (_, i) => span![i * LIGHT.WORDS]!).sort((a, b) => a - b);
    return { gone: places(spans[0], gone), came: places(gone > 0 ? spans[1] : spans[0], came) };
  }

  it("are told wherever they stood, though the rows after them moved", () => {
    expect(told(four, [four[0]!, four[2]!])).toEqual({ gone: [1, 3], came: [] });
    expect(told([four[1]!], four)).toEqual({ gone: [], came: [0, 2, 3] });
    expect(told(four, [])).toEqual({ gone: [0, 1, 2, 3], came: [] });
    expect(told(four, [four[3]!, four[1]!, four[0]!, four[2]!])).toEqual({ gone: [], came: [] });
  });
  it("are both where a light changed, and one of two alike where one went", () => {
    expect(told(four, [four[0]!, at(1, { color: [1, 1, 1] }), at(7), four[3]!])).toEqual({ gone: [1, 2], came: [1, 7] });
    expect(told([at(5), at(5), at(6)], [at(5), at(6)])).toEqual({ gone: [5], came: [] });
  });
  it("leave out a light whose map's row or fog share alone changed", () => {
    expect(told(four, [at(0, { virtualMap: 3 }), at(1, { fogShare: 0.5 }), four[2]!, four[3]!])).toEqual({ gone: [], came: [] });
  });
  it("are told to every view lit before and now, once, and to none that missed a state", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands);
    table.set(four, 4);
    const first = table.changesSince(-1);
    expect([first.gone, first.came]).toEqual([0, 0]);
    const seen = first.state;
    table.set(four, 3);
    for (let view = 0; view < 2; view++) expect(table.changesSince(seen)).toMatchObject({ gone: 1, came: 0 });
    const next = table.changesSince(seen).state;
    expect(table.changesSince(next)).toMatchObject({ gone: 0, came: 0 });
    table.set(four, 2);
    expect(table.changesSince(next)).toMatchObject({ gone: 1, came: 0 });
    expect(table.changesSince(seen)).toMatchObject({ gone: 0, came: 0 });
  });
  it("write and make nothing while the lights stay, and have room for 256 that went and 256 that came", () => {
    const gpu = fakeGpu();
    const table = new LightTable(gpu.device, gpu.commands, 512);
    const many = Array.from({ length: 400 }, (_, i) => at(i)), others = many.map((_, i) => at(1000 + i));
    table.set(many, 400);
    let seen = table.changesSince(-1).state;
    table.set(others, 400);
    const all = table.changesSince(seen);
    expect([all.gone, all.came]).toEqual([256, 256]);
    seen = all.state;
    gpu.commands.writes.length = gpu.made.length = 0;
    for (let f = 0; f < 3; f++) {
      table.set(others, 400);
      seen = table.changesSince(seen).state;
    }
    expect(gpu.commands.writes).toEqual([]);
    expect(gpu.made).toEqual([]);
  });
});
