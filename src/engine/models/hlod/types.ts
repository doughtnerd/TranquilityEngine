/**
 * HLOD's shared types (ADR 0786 §2): the HLOD description (`*.hlod.json`) and its layers, the builders, what a builder
 * takes (a cell's static meshes placed relative to the HLOD cell's origin) and the built proxy. Builders run in the
 * editor's import worker (`models/lod/worker.ts`, an `hlod` request); games read built proxies as `.mycomesh` (0090).
 * Pure; renderer-free. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1.
 */
import type { VertexStreams } from "../lod/streams";

/** How a layer makes its proxies (§2.2; Unreal's HLOD layer builders). */
export type HlodBuilder = "merged" | "approximate" | "instanced" | "impostor";

/** One HLOD layer (§2.1). Layers are listed fine to coarse. */
export interface HlodLayer {
  readonly name: string;
  readonly builder: HlodBuilder;
  /** An HLOD cell covers `cells × cells` partition cells. */
  readonly cells: number;
  /** Metres from a source within which its cells load, or "always" (loaded with the scene). */
  readonly loadRange: number | "always";
  /** `merged`: the simplification target, metres. */
  readonly error?: number;
  /** `approximate`: metres a texel (and the simplification target). */
  readonly texel?: number;
  /** Import the proxy as a cluster mesh (0781) when the project uses them. */
  readonly clusters?: boolean;
}

/** `*.hlod.json`. */
export interface HlodDescription {
  readonly layers: readonly HlodLayer[];
}

/** The crossfade between a proxy and its cells, frames (§2.1, `hlodFadeFrames`). */
export const HLOD_FADE_FRAMES = 8;

/** One mesh placed in an HLOD cell: a static draw row's mesh with its streams, its surfaces and its matrix. */
export interface HlodSourceMesh {
  readonly streams: VertexStreams;
  readonly indices: Uint32Array;
  /** Index ranges by surface; each surface's material is `materials[group.materialIndex]`. Empty: one surface, material 0. */
  readonly groups: readonly { readonly start: number; readonly count: number; readonly materialIndex: number }[];
  /** The mesh's materials by slot, as asset references (`MeshRenderer`'s resolved materials). */
  readonly materials: readonly string[];
  /** Column-major 4 × 4, mesh space → HLOD cell space (relative to `HlodBuildRequest.origin`). */
  readonly matrix: Float64Array;
}

/** What a builder takes: one HLOD cell's static meshes, at the LOD level that matches the layer's switch distance. */
export interface HlodBuildRequest {
  readonly layer: HlodLayer;
  /** The HLOD cell's key text, `"L,x,z"` in the layer's grid. */
  readonly cell: string;
  /** The HLOD cell's origin, world space (positions in the proxy are relative to it). */
  readonly origin: readonly [number, number, number];
  readonly meshes: readonly HlodSourceMesh[];
}

/** One mesh of a built proxy: every source surface with this material, merged. */
export interface HlodProxyMesh {
  /** The material, as an asset reference (merged keeps materials; approximate has one baked). */
  readonly material: string;
  /** Positions, normals, UVs (the sources' first set) and colours when every source had them; no skin, no morphs. */
  readonly streams: VertexStreams;
  readonly indices: Uint32Array;
}

/** A built proxy (§2.3): its meshes (one per material), and what the build measured. */
export interface HlodProxy {
  readonly cell: string;
  readonly layer: string;
  readonly origin: readonly [number, number, number];
  readonly meshes: readonly HlodProxyMesh[];
  /** Triangles in the sources and in the proxy. */
  readonly sourceTriangles: number;
  readonly triangles: number;
  /** min x, y, z, max x, y, z, cell space. */
  readonly bounds: readonly [number, number, number, number, number, number];
}
