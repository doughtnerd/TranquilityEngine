/**
 * GPU records described as 32-bit words, and the WGSL generated from them (ADR 0784 §2, after 0781 §3's cluster
 * records): a record names its WGSL struct, its stride in words and its fields at their words, so CPU tables, kernels
 * and tests read one definition. `wgslStruct` lays the fields out by WGSL's own rules and throws when one isn't at its
 * word (misaligned, overlapping, a gap), so no struct has hidden padding. Pure; renderer-neutral. Internal: not public
 * API.
 *
 * Two address spaces: `storage` (WGSL §"Memory layout") and `uniform`, where an array's stride rounds up to 16 bytes and
 * a nested struct's alignment to 16 too; a record meant for a uniform block is checked under those rules with
 * `wgslStruct(record, { space: "uniform" })`.
 */

/** The WGSL types a record's field can have. */
export type WgslType =
  | "f32"
  | "u32"
  | "i32"
  | "vec2f"
  | "vec2u"
  | "vec3f"
  | "vec3u"
  | "vec3i"
  | "vec4f"
  | "vec4u"
  | "vec4i"
  | "mat4x4f"
  | `array<${"f32" | "u32" | "vec4f" | "vec4u"}, ${number}>`;

/** One field of a record: its name in WGSL, its first word, its type, and whether kernels update it atomically. */
export interface RecordField {
  readonly name: string;
  readonly word: number;
  readonly type: WgslType;
  /** A `u32` field kernels add to or compare-exchange: `atomic<u32>` in the struct's atomic form. */
  readonly atomic?: boolean;
}

/** A GPU record: its WGSL struct name, its stride in words, and its fields in word order, covering every word. */
export interface GpuRecord {
  readonly name: string;
  readonly words: number;
  readonly fields: readonly RecordField[];
}

/** Where a struct lives: storage buffers, or a uniform block (16-byte array strides). */
export type AddressSpace = "storage" | "uniform";

/** Size and alignment in bytes of `type` in `space`. */
export function wgslSizeAndAlign(type: WgslType, space: AddressSpace = "storage"): { size: number; align: number } {
  const array = /^array<(\w+), (\d+)>$/.exec(type);
  if (array) {
    const element = wgslSizeAndAlign(array[1] as WgslType, space);
    const align = space === "uniform" ? Math.max(16, element.align) : element.align;
    const stride = Math.ceil(element.size / align) * align;
    return { size: stride * Number(array[2]), align };
  }
  switch (type) {
    case "f32":
    case "u32":
    case "i32":
      return { size: 4, align: 4 };
    case "vec2f":
    case "vec2u":
      return { size: 8, align: 8 };
    case "vec3f":
    case "vec3u":
    case "vec3i":
      return { size: 12, align: 16 };
    case "vec4f":
    case "vec4u":
    case "vec4i":
      return { size: 16, align: 16 };
    case "mat4x4f":
      return { size: 64, align: 16 };
  }
  throw new Error(`wgsl records: unknown WGSL type ${type as string}`);
}

/** `FOO_BAR` from `fooBar`. */
export const upperSnake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

/** What `wgslStruct` makes. */
export interface WgslStructOptions {
  /** `atomic<u32>` for atomic fields; the struct is then named `<name>Atomic`. */
  readonly atomics?: boolean;
  /** Check the layout under this address space's rules (default `storage`). */
  readonly space?: AddressSpace;
}

/**
 * `record` as a WGSL struct whose fields WGSL lays out at exactly their words. Throws when a field's word isn't where
 * WGSL would put it, an atomic field isn't `u32`, or the struct's size isn't `words × 4`.
 */
export function wgslStruct(record: GpuRecord, options: WgslStructOptions = {}): string {
  const space = options.space ?? "storage";
  const atomics = options.atomics ?? false;
  let end = 0;
  let align = 4;
  const lines: string[] = [];
  for (const field of record.fields) {
    const { size, align: a } = wgslSizeAndAlign(field.type, space);
    const at = Math.ceil(end / a) * a;
    if (at !== field.word * 4) throw new Error(`wgsl records: ${record.name}.${field.name} is at word ${field.word}, where WGSL puts byte ${at}`);
    if (field.atomic && field.type !== "u32") throw new Error(`wgsl records: ${record.name}.${field.name} is atomic but not u32`);
    end = at + size;
    align = Math.max(align, a);
    lines.push(`  ${field.name}: ${atomics && field.atomic ? "atomic<u32>" : field.type},`);
  }
  if (space === "uniform") align = Math.max(align, 16);
  const size = Math.ceil(end / align) * align;
  if (size !== record.words * 4) throw new Error(`wgsl records: ${record.name} is ${size} bytes in WGSL (${space}), not ${record.words} words`);
  return `struct ${record.name}${atomics ? "Atomic" : ""} {\n${lines.join("\n")}\n}`;
}

/** `record`'s stride and word offsets as WGSL constants: `<PREFIX>_WORDS` and `<PREFIX>_<FIELD>` (u32 words). */
export function wgslWordConstants(record: GpuRecord, prefix = upperSnake(record.name)): string {
  return [`const ${prefix}_WORDS: u32 = ${record.words}u;`, ...record.fields.map((f) => `const ${prefix}_${upperSnake(f.name)}: u32 = ${f.word}u;`)].join("\n");
}

/** A named constant for the WGSL prelude. */
export type WgslConstant = readonly [name: string, value: number, type: "u32" | "f32" | "i32"];

/** `const NAME: type = value;` (u32 in hex, f32 in exponent form so it's always a float literal). */
export function wgslConstant([name, value, type]: WgslConstant): string {
  if (type === "u32") return `const ${name}: u32 = 0x${(value >>> 0).toString(16)}u;`;
  if (type === "i32") return `const ${name}: i32 = ${Math.trunc(value)}i;`;
  return `const ${name}: f32 = ${value.toExponential()};`;
}
