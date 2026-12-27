/**
 * What a surface compile (`compile.ts` for graphs, `shaderAsset.ts` for hand-written shader assets) asks of the renderer
 * it writes WGSL for: how built-in values read, and how the module-scope text (uniforms, textures, varyings, helpers) is
 * declared. The node walk, the output ports and the expressions are the same for every dialect. Two are written:
 * Babylon's PBR material (`BABYLON_DIALECT` in `compile.ts`, the default; its table is `wgsl.ts`) and the render core's
 * slots (`CORE_DIALECT` in `coreWgsl.ts`).
 */
import type { ShaderKeyword } from "../../scene/shaderKeywords";
import type { CompiledUniform, GraphLanguage, WalkStage } from "./graphWalk";

/** A walked graph, as a dialect declares it. */
export interface GraphCode {
  readonly keywords: readonly ShaderKeyword[];
  readonly uniforms: readonly CompiledUniform[];
  readonly vertex: WalkStage;
  readonly fragment: WalkStage;
  /** The fragment stage's statements and custom functions, for what they read. */
  readonly fragmentText: string;
  /** The vertex stage's statements and custom functions. */
  readonly vertexText: string;
  /** The surface's normal needs a tangent frame, so the UV. */
  readonly tangentFrame: boolean;
  /** The object-space offset's expression, or null. */
  readonly offset: string | null;
}

/** A shader asset's code, as a dialect declares it. */
export interface AssetCode {
  readonly keywords: readonly ShaderKeyword[];
  readonly uniforms: readonly CompiledUniform[];
  /** The contract's structs (`MycoVertex`, `MycoSurfaceInput`, `MycoSurface`). */
  readonly structs: string;
  readonly code: string;
  /** The code defines `surface`; without it only the vertex half is declared. */
  readonly surface: boolean;
  /** The code defines `vertexOffset`. */
  readonly vertexOffset: boolean;
}

/** Each stage's module-scope text, and the vertex statements that fill the varyings once the position is final. */
export interface SurfaceDeclarations {
  readonly vertex: string;
  readonly fragment: string;
  readonly varyings: string;
}

/** See the file's header. */
export interface SurfaceDialect {
  readonly language: GraphLanguage;
  graph(code: GraphCode): SurfaceDeclarations;
  asset(code: AssetCode): SurfaceDeclarations;
  /** `MycoVertex`'s and `MycoSurfaceInput`'s arguments, and the function a shader asset's `surface` is called through. */
  readonly assetVertex: string;
  readonly assetSurface: string;
  readonly assetCall: string;
}
