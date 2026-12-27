/**
 * @internal WGSL's uniform layout, host half (task D5a): where each member of a struct in a uniform buffer is, and its
 * bytes. Pure: names, types and numbers in, offsets and bytes out. The core lays the same members out by the same rules
 * (`render_shader::own::layout`) and refuses a registration whose size differs, so the two cannot drift silently.
 *
 * The rules are WGSL's (memory layout, "Alignment and Size"): a member is at the next multiple of its type's alignment
 * after the one before it; the struct's size is a multiple of 16, its alignment as a member of a uniform struct.
 */
import type { UniformType } from "../../feature/slots";

/** The bytes a material's own block has at most, whoever's values it holds (`render_shader::geometry::bind::OWN_VALUES_BYTES_MOST`). */
export const MATERIAL_BLOCK_BYTES = 1024;

/** Every type, in the order the core numbers them (`render_shader::own::VALUE_TYPES`). */
export const UNIFORM_TYPES: readonly UniformType[] = ["f32", "i32", "u32", "vec2f", "vec3f", "vec4f", "vec2i", "vec4i", "vec4u", "mat3x3f", "mat4x4f"];

/** One value of a block, by name. */
export interface UniformField {
  readonly name: string;
  readonly type: UniformType;
}

/** Where the values of a struct are. */
export interface UniformLayout {
  /** Its bytes: a multiple of 16; 0 with no member. */
  readonly bytes: number;
  /** Each member's byte from the struct's first, and its type, by name. */
  readonly at: ReadonlyMap<string, { readonly offset: number; readonly type: UniformType }>;
}

/** A type's alignment and size in bytes, and how many numbers a value of it has. */
const SHAPE: Readonly<Record<UniformType, readonly [align: number, size: number, numbers: number]>> = {
  f32: [4, 4, 1],
  i32: [4, 4, 1],
  u32: [4, 4, 1],
  vec2f: [8, 8, 2],
  vec3f: [16, 12, 3],
  vec4f: [16, 16, 4],
  vec2i: [8, 8, 2],
  vec4i: [16, 16, 4],
  vec4u: [16, 16, 4],
  mat3x3f: [16, 48, 9],
  mat4x4f: [16, 64, 16],
};

const up = (n: number, to: number): number => Math.ceil(n / to) * to;

/** The layout of a struct of `fields`, in order. */
export function uniformLayout(fields: readonly UniformField[]): UniformLayout {
  const at = new Map<string, { offset: number; type: UniformType }>();
  let end = 0;
  for (const field of fields) {
    const [align, size] = SHAPE[field.type];
    const offset = up(end, align);
    at.set(field.name, { offset, type: field.type });
    end = offset + size;
  }
  return { bytes: up(end, 16), at };
}

/**
 * Writes `value` as a `type` at byte `offset` of `view`: one number for a scalar, else the type's numbers in order (a
 * matrix column by column; a `mat3x3f`'s nine, each column on 16 bytes). A number missing is 0. False, with nothing
 * written, when `value` is a lone number for a type that has more.
 */
export function writeUniform(view: DataView, offset: number, type: UniformType, value: number | ArrayLike<number>): boolean {
  const numbers = SHAPE[type][2];
  if (typeof value === "number" && numbers !== 1) return false;
  for (let i = 0; i < numbers; i++) {
    const n = typeof value === "number" ? value : (value[i] ?? 0);
    const at = offset + (type === "mat3x3f" ? Math.floor(i / 3) * 16 + (i % 3) * 4 : i * 4);
    if (type === "i32" || type === "vec2i" || type === "vec4i") view.setInt32(at, n, true);
    else if (type === "u32" || type === "vec4u") view.setUint32(at, n, true);
    else view.setFloat32(at, n, true);
  }
  return true;
}
