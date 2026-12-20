/**
 * Static surfaces that aren't Mesh Renderers, for baked lighting (ADR 0690 as amended, 2026-12-19): a Component that is
 * static geometry the lightmap bake should trace (a Terrain) implements `BakedSurfaceSource`, and the bake
 * (`plugins/lightmaps/editor/`) finds it on the nodes under the scene. Neither side knows the other: the terrain plugin
 * and the lightmaps plugin meet here, in core, as physics and terrain meet at `physics/heightfieldSource.ts`.
 *
 * A source hands the bake its triangles in world space and its colour as a per-vertex blend of materials (a texture
 * and a tint each: a terrain's splat layers), which the bake turns into albedo with the same texture means it gives
 * meshes. Unreal Lightmass traces landscapes this way (their geometry at a static-lighting LOD, their material's
 * diffuse); Unity's Progressive Lightmapper traces terrains that contribute GI likewise.
 *
 * A source may also receive a lightmap of its own (`BakedSurface.lightmap`, ADR 0808: a landscape's lightmap, one
 * texel per quad at Unreal's default Static Lighting Resolution): the bake gives it one chart of the size it asks for,
 * writes its placement under its node's key (`lightmapNodeKey`), and reads its materials' textures per texel there, at
 * `uv` over each material's tiling. A renderer backend draws it with `WorldLightmaps.surfaceSlot`.
 */
import type { Component } from "../../core/Component";

/** One material of a blend: a colour texture (`asset:` reference, or "" for none) times a linear tint. */
export interface BakedSurfaceMaterial {
  readonly texture: string;
  readonly tint: readonly [number, number, number];
  /** Metres one repeat of the texture covers (how its detail averages away). */
  readonly tiling: number;
}

/** A source's surface: world-space triangles and, per vertex, how much of each material it shows. */
export interface BakedSurface {
  /** 3 floats per vertex, world space. */
  readonly positions: Float32Array;
  /** 3 floats per vertex, pointing out of the side that reflects. */
  readonly normals: Float32Array;
  /** 3 per triangle. */
  readonly indices: Uint32Array;
  readonly materials: readonly BakedSurfaceMaterial[];
  /** `materials.length` weights per vertex (summing to 1). */
  readonly weights: Float32Array;
  /** 2 per vertex: where its materials' textures lie, metres (a texture repeats every `tiling` of them); absent: means only. */
  readonly uv?: Float32Array;
  /**
   * Its own lightmap, when it receives one: its lightmap UVs (2 per vertex, in [0, 1]², the chart filling the square)
   * and the texels a side of the square takes. Absent: it only shadows and bounces light, and the probes light it.
   */
  readonly lightmap?: { readonly uv: Float32Array; readonly texels: number };
}

/** A Component that is static geometry for baked lighting. */
export interface BakedSurfaceSource {
  /** Whether it takes part in baked lighting (as a Mesh Renderer's Contribute GI). */
  readonly contributeGI: boolean;
  /**
   * Changes whenever `bakedSurface()` would give a different surface, and is the same in every session for the same
   * surface (the bake's input hash, read again when a project opens). Empty while it can't be known (loading).
   */
  bakedSurfaceSignature(): string;
  /** Settles once its surface can be known (its asset loaded): a bake, which may run where no frame does, waits for it. */
  bakedSurfaceReady(): Promise<void>;
  /**
   * Its surface now, with vertices no further apart than about `spacing` metres where its own detail allows, or null
   * while it can't be known yet (an asset still loading).
   */
  bakedSurface(spacing: number): BakedSurface | null;
}

/** Whether `c` offers a baked surface. */
export function isBakedSurfaceSource(c: unknown): c is Component & BakedSurfaceSource {
  const s = c as Partial<BakedSurfaceSource> | null;
  return !!s && typeof s.bakedSurfaceSignature === "function" && typeof s.bakedSurface === "function" && typeof s.bakedSurfaceReady === "function";
}
