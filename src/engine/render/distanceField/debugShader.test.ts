// ADR 0784 §11 (T20): the debug views' module: its params struct laid out where the host writes it, its bindings after
// the trace library's, both entry points. (Naga validates the module in the wave's build log.)
import { describe, expect, it } from "vitest";
import { FIELD_DEBUG_BINDINGS, FIELD_DEBUG_PARAMS, fieldDebugWgsl } from "./debugShader";
import { FIELD_TRACE_BINDING_COUNT } from "./traceShader";

/** WGSL's uniform layout of a struct of the scalar, vector and matrix types the params use: each member's word offset. */
function wordOffsets(body: string): Record<string, number> {
  const SIZE: Record<string, [number, number]> = { "mat4x4f": [16, 4], vec4f: [4, 4], vec3f: [3, 4], vec2f: [2, 2], f32: [1, 1], u32: [1, 1] };
  const out: Record<string, number> = {};
  let at = 0;
  for (const m of body.matchAll(/(\w+):\s*(\w+),/g)) {
    const [size, align] = SIZE[m[2]!]!;
    at = Math.ceil(at / align) * align;
    out[m[1]!] = at;
    at += size;
  }
  out.WORDS = Math.ceil(at / 4) * 4;
  return out;
}

describe("the distance field debug views' shader (ADR 0784 §11, T20)", () => {
  const code = fieldDebugWgsl();

  it("lays the params out where the host writes them", () => {
    const body = /struct FieldDebugParams \{([^}]*)\}/.exec(code)![1]!;
    const at = wordOffsets(body);
    expect([at.invViewProjection, at.eye, at.mode, at.view, at.grid, at.maxT, at.bricksPerAxis, at.WORDS]).toEqual([
      FIELD_DEBUG_PARAMS.INV_VIEW_PROJECTION,
      FIELD_DEBUG_PARAMS.EYE,
      FIELD_DEBUG_PARAMS.MODE,
      FIELD_DEBUG_PARAMS.VIEW,
      FIELD_DEBUG_PARAMS.GRID,
      FIELD_DEBUG_PARAMS.MAX_T,
      FIELD_DEBUG_PARAMS.BRICKS_PER_AXIS,
      FIELD_DEBUG_PARAMS.WORDS,
    ]);
  });

  it("binds the trace library first, then its own four, each once", () => {
    const bindings = [...code.matchAll(/@group\(0\) @binding\((\d+)\)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
    expect(bindings).toEqual([...Array(FIELD_DEBUG_BINDINGS.COUNT).keys()]);
    expect(FIELD_DEBUG_BINDINGS.PARAMS).toBe(FIELD_TRACE_BINDING_COUNT);
  });

  it("has a full-screen vertex entry and a fragment entry that marches the field", () => {
    expect(code).toMatch(/@vertex\s+fn vertexMain/);
    expect(code).toMatch(/@fragment\s+fn fragmentMain/);
    expect(code).toContain("fieldMarchHit(");
  });
});
