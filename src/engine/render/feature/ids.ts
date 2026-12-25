/**
 * @internal The render interface's handles (ADR 0827, `api-and-models.md` §2.2 and §3.2): plain `u32`s the render core
 * allocates, typed by kind so a mesh's handle can't be passed where a drawable's goes. Stable across wasm and native.
 *
 * A handle is `index | generation << 22`: the row index in the low 22 bits, a 10-bit generation in the high bits. Index 0
 * is the null handle. The core owns the free lists and bumps the generation when a row is freed, so a stale handle never
 * names a live row: a write through one is skipped and counted (`Diagnostics.staleWrites`).
 *
 * This folder imports no backend: no Babylon, nothing from `render/babylon/` (`renderFeatureImports.test.ts`).
 */

/** A handle of kind `K`: index (22 bits) | generation (10 bits) << 22, as the core allocates them. */
export type Handle<K extends string> = number & { readonly __kind: K };

/** A drawn object or batched instance source: a row of the drawable table (§3.3). */
export type DrawableId = Handle<"drawable">;
/** A mesh asset: a row of the mesh table (§3.3), its vertex and index bytes copied into the core once. */
export type MeshId = Handle<"mesh">;
/** A material: a row of the material table (§3.3), made by the material library (`MaterialHost`). */
export type MaterialId = Handle<"material">;
/** A texture asset or a texture a feature made (`TextureHost`). */
export type TextureId = Handle<"texture">;
/** A planned view (`ViewInfo`): allocated by the core's view planner from the frame's view requests. */
export type ViewId = Handle<"view">;
/** A custom pass a feature declared (`PassHost.declare`). */
export type PassId = Handle<"pass">;
/** A light: a row of the light table (§3.3), written by the lighting writer. */
export type LightId = Handle<"light">;
/** A LOD group (ADR 0542): what a drawable's `lodGroup` column names; `0` is none. */
export type LodGroupId = Handle<"lodGroup">;

/** The null handle of every kind (index 0, generation 0). */
export const NULL_HANDLE = 0;
