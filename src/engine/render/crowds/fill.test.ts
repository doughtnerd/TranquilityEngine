// ADR 0786 §4.5 step 3 (T19): the crowd vertex fill's rules, run as the JavaScript of the KSL its WGSL compiles, and the
// statements the Babylon patch puts in a crowd variant's `main`. The whole fill is naga-validated in a stand-in vertex stage
// (the coordinator's check list); the material's own stage is checked in `babylon/crowdVertexPull.test.ts`.
import { describe, expect, it } from "vitest";
import { AGENT_FLAGS } from "./layout";
import { CROWD_FILL_BINDINGS, CROWD_FILL_KSL, CROWD_FILL_RULES, crowdAfter, crowdAttribute, crowdFillWgsl, crowdMain } from "./fill";

const ksl = CROWD_FILL_KSL.js();
const f = <T>(name: string) => ksl.fn(name) as unknown as T;
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 5));

describe("crowd vertex fill (T19)", () => {
  it("builds an agent's world matrix from its feet and heading, facing +Z at heading 0 as the simulation walks", () => {
    const column = f<(h: number, p: number[], c: number) => number[]>("crowdWorldColumn");
    // Heading 0: identity rotation, translation the feet.
    close(column(0, [3, 1, -2], 0), [1, 0, 0, 0]);
    close(column(0, [3, 1, -2], 2), [0, 0, 1, 0]);
    close(column(0, [3, 1, -2], 3), [3, 1, -2, 1]);
    // The simulation's forward is (sin h, 0, cos h): the model's +Z goes there.
    const h = 0.7;
    close(column(h, [0, 0, 0], 2), [Math.sin(h), 0, Math.cos(h), 0]);
    close(column(h, [0, 0, 0], 0), [Math.cos(h), 0, -Math.sin(h), 0]);
    close(column(h, [0, 0, 0], 1), [0, 1, 0, 0]);
  });

  it("turns a card to the eye, picks tint slots by the mask and addresses VAT texels", () => {
    const yaw = f<(p: number[], e: number[]) => number>("crowdCardYaw");
    const column = f<(h: number, p: number[], c: number) => number[]>("crowdWorldColumn");
    const y = yaw([1, 0, 1], [4, 2, 5]);
    // The card's +Z points along the ground toward the eye.
    const z = column(y, [0, 0, 0], 2);
    close([z[0]!, z[2]!], [3 / 5, 4 / 5]);
    const slot = f<(m: number, s: number) => number>("crowdTintSlot");
    expect([slot(0, 3), slot(0.34, 3), slot(0.67, 3), slot(1, 3), slot(0.5, 0), slot(-1, 2)]).toEqual([0, 1, 2, 2, 0, 0]);
    const vat = f<(v: number, fr: number, w: number, rows: number) => number>("crowdVatIndex");
    // 10,000 vertices, rows of 4,096: three rows a frame; vertex 9,000 of frame 2.
    expect(vat(9000, 2, 4096, 3)).toBe((2 * 3 + 2) * 4096 + (9000 - 8192));
    expect(vat(5, 0, 300, 1)).toBe(5);
  });

  it("places a card's four corners and their atlas UVs, the tile's first row at the card's top", () => {
    const corner = f<(v: number) => number[]>("crowdCardCorner");
    const point = f<(c: number[], hw: number, b: number, t: number) => number[]>("crowdCardPoint");
    const uv = f<(c: number[], r: number[]) => number[]>("crowdCardUv");
    expect([0, 1, 2, 3].map(corner)).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
    close(point([0, 0], 0.4, -0.1, 1.9), [-0.4, -0.1, 0]);
    close(point([1, 1], 0.4, -0.1, 1.9), [0.4, 1.9, 0]);
    close(uv([0, 1], [0.25, 0.5, 0.25, 0.5]), [0.25, 0.5]);
    close(uv([1, 0], [0.25, 0.5, 0.25, 0.5]), [0.5, 1]);
  });

  it("folds where a vertex was into the previous matrix's translation (motion vectors)", () => {
    const fold = f<(t: number[], now: number[], before: number[]) => number[]>("crowdPreviousTranslation");
    // A vertex now at (5, 1, 0) of an agent at (4, 0, 0) was at (4.9, 1.2, -0.1): the same rotation with the translation
    // moved by the difference takes the vertex's local point to where it was.
    const t = fold([4, 0, 0], [5, 1, 0], [4.9, 1.2, -0.1]);
    close(t, [3.9, 0.2, -0.1]);
    close([t[0]! + 1, t[1]! + 1, t[2]!], [4.9, 1.2, -0.1]);
  });

  it("reads history only from last frame's same agent: within its count, not a reused slot, not hidden last frame", () => {
    const has = f<(row: number, count: number, flags: number, previous: number) => boolean>("crowdHasHistory");
    expect(has(3, 4, AGENT_FLAGS.CASTS, AGENT_FLAGS.CASTS)).toBe(true);
    expect(has(4, 4, 0, 0)).toBe(false);
    expect(has(3, 4, AGENT_FLAGS.NEW, 0)).toBe(false);
    expect(has(3, 4, 0, AGENT_FLAGS.HIDDEN)).toBe(false);
    expect(crowdFillWgsl(3)).toContain("crowdHasHistory(row, u32(crowdTable[1].z), crowdFlags(a), crowdFlags(crowdPrevious[row]))");
    expect(CROWD_FILL_RULES.text("glsl")).toContain("bool crowdHasHistory(uint row, uint previousCount, uint flags, uint previousFlags)");
  });

  it("fills the agent's matrices and the skinned position, normal and tangent; other inputs keep their buffers", () => {
    expect(crowdAttribute("position", "vec3<f32>")).toBe("vertexInputs.position = crowdPulled.position;");
    expect(crowdAttribute("world3", "vec4<f32>")).toBe("vertexInputs.world3 = crowdPulled.world[3];");
    expect(crowdAttribute("previousWorld0", "vec4<f32>")).toBe("vertexInputs.previousWorld0 = crowdPulled.previous[0];");
    expect(crowdAttribute("uv", "vec2<f32>")).toBeNull();
    expect(crowdAttribute("color", "vec4<f32>")).toBeNull();
    // The previous matrix is folded only when the stage reads it (the geometry pass's velocity).
    expect(crowdMain({ position: "vec3<f32>" })).toBe("crowdFill(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex, false);");
    expect(crowdMain({ position: "vec3<f32>", previousWorld0: "vec4<f32>" })).toContain(", true);");
    expect(crowdAfter({ color: "vec4<f32>", uv: "vec2<f32>" })).toBe("vertexInputs.color = crowdTint(vertexInputs.color);\nvertexInputs.uv = crowdUv(vertexInputs.uv);");
    expect(crowdAfter({ position: "vec3<f32>" })).toBe("");
  });

  it("declares its six buffers read-only in its group and compiles its rules to both languages", () => {
    const code = crowdFillWgsl(3);
    for (const b of CROWD_FILL_BINDINGS) expect(code).toContain(`@group(3) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    expect(code).toContain("fn mycoSkin(");
    expect(code).toContain("fn crowdImpostorRect(");
    expect(code).toContain("fn crowdFrame0(");
    expect(CROWD_FILL_RULES.text("glsl")).toContain("vec4 crowdWorldColumn(float heading, vec3 position, int column)");
    expect(CROWD_FILL_RULES.text("wgsl")).toContain("fn crowdWorldColumn(heading: f32, position: vec3f, column: i32) -> vec4f");
  });
});
