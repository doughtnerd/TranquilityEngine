// WGSL's uniform layout, host half (`uniformBlock.ts`): offsets worked out by hand from the specification's alignment
// rules. That the core lays every type out the same is held by a registration of all of them (`shaderRegistry.test.ts`).
import { describe, expect, it } from "vitest";
import type { UniformType } from "../../feature/slots";
import { uniformLayout, writeUniform } from "./uniformBlock";

describe("a uniform struct's layout", () => {
  it("puts each member at its alignment and ends on 16 bytes", () => {
    const types: UniformType[] = ["f32", "vec3f", "f32", "vec2f", "mat3x3f", "u32"];
    const { bytes, at } = uniformLayout(types.map((type, i) => ({ name: `m${i}`, type })));
    expect([...at.values()].map((member) => member.offset)).toEqual([0, 16, 28, 32, 48, 96]);
    expect(bytes).toBe(112);
    expect(uniformLayout([]).bytes).toBe(0);
  });

  it("writes a value of each kind where the shader reads it, and refuses a lone number for a vector", () => {
    const view = new DataView(new ArrayBuffer(64));
    const words = (from: number, to: number): number[] => Array.from({ length: (to - from) / 4 }, (_, i) => view.getFloat32(from + i * 4, true));
    expect(writeUniform(view, 0, "mat3x3f", [1, 2, 3, 4, 5, 6, 7, 8, 9])).toBe(true);
    expect(words(0, 48)).toEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]);
    expect(writeUniform(view, 0, "vec3f", 1)).toBe(false);
    expect(view.getFloat32(0, true)).toBe(1);
    expect(writeUniform(view, 0, "vec4f", [5, 6])).toBe(true);
    expect(words(0, 16)).toEqual([5, 6, 0, 0]);
    expect([writeUniform(view, 48, "i32", -2), writeUniform(view, 52, "u32", 0xffffffff), writeUniform(view, 56, "f32", 0.5)]).toEqual([true, true, true]);
    expect([view.getInt32(48, true), view.getUint32(52, true), view.getFloat32(56, true)]).toEqual([-2, 0xffffffff, 0.5]);
  });
});
