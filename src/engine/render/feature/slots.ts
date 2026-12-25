/**
 * @internal The shader half of the render interface (ADR 0827, `api-and-models.md` §2.4, §6.2): a plugin's shader code
 * as data, one contribution per plugin, each targeting named slots of the engine's templates. The composer puts each
 * contribution in its own function, in owner order. Task A11 adds the slots' `half` column and `shadingModel` here.
 */

/** A slot of a template (§6.3): `worldPosition`, `albedoBlock`, `lightShadow`, … */
export type SlotName = string;

/** A vertex-stage insertion point (Babylon's four vertex `CUSTOM_*` points, §6.3). */
export type VertexSlot = "vertex.definitions" | "vertex.position" | "vertex.world" | "vertex.end";

/** A WGSL type a contribution's uniform or view value has. */
export type UniformType = "f32" | "i32" | "u32" | "vec2f" | "vec3f" | "vec4f" | "vec2i" | "vec4i" | "vec4u" | "mat3x3f" | "mat4x4f";

/** One plugin's shader contribution. */
export interface SlotContribution {
  /** Plugin name; also the sort key (plugin order, ADR 0130 `after`). */
  readonly owner: string;
  readonly slots: readonly { readonly slot: SlotName; readonly wgsl: string; readonly reads?: readonly string[] }[];
  /** Feature-mask names it turns on (§3.4). */
  readonly features?: readonly string[];
  /** Appear in the `plugin.<owner>` struct, bind group 1. */
  readonly uniforms?: readonly { readonly name: string; readonly type: UniformType }[];
  readonly textures?: readonly { readonly name: string; readonly dim: "2d" | "3d" | "cube" | "2darray" }[];
  /** Written once a view (today's view values, `viewValues.ts`). */
  readonly viewValues?: readonly { readonly name: string; readonly type: UniformType }[];
  readonly vertex?: readonly { readonly slot: VertexSlot; readonly wgsl: string }[];
}

/** Where plugins register their shader contributions. */
export interface SlotRegistry {
  /** Returns what takes the contribution back out. */
  register(contribution: SlotContribution): () => void;
}
