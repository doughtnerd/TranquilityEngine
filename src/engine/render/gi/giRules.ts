/**
 * Dynamic GI's rules (ADR 0784 §8–§9): what a tier's `globalIllumination` and `tracedReflections` settings mean in
 * sizes, budgets and passes, and when they read as off. Pure; renderer-neutral. Internal: not public API.
 *
 * Contract (the types) written by the M6 lead before wave 1; T12 fills the table and `giRules`.
 */
import type { ScreenEffectQuality } from "../../core/graphics";
import type { FieldSize } from "../distanceField/layout";

/** A tier's `globalIllumination` or `tracedReflections` (`core/graphics.ts`). */
export type GiSetting = ScreenEffectQuality;

/** How the final gather runs (§6): world probes only (`low`), or screen probes on the grid, or with adaptive ones. */
export type GatherMode = "worldProbes" | "screenProbes" | "adaptiveProbes";

/** Reflection rays (§7): none, one per 2 × 2 pixels, or one a pixel. */
export type ReflectionRays = "off" | "quarter" | "full";

/** The distance field's sizes and budgets (§2, §3, §9). */
export interface FieldRules {
  /** Voxels per axis of each clipmap (D36: 128 at `low` and for 0783 alone, 192 at `medium` (High), 256 at `high` (Ultra)). */
  readonly fieldSize: FieldSize;
  /** The most steps a ray takes (64; 32 at `low`). */
  readonly steps: number;
  /** The mesh-field atlas budget in bytes (32, 64, 96 MB), in whole 16 MB pages. */
  readonly atlasBytes: number;
  /** Bricks merged a frame at most. */
  readonly bricksPerFrame: number;
  /** Bricks the stash pool holds. */
  readonly stashBricks: number;
  /** Instance rows. */
  readonly instances: number;
  /** Mesh fields registered at once. */
  readonly meshFields: number;
}

/** The world's lighting (§4–§5): voxel lighting and world probes, once a frame. */
export interface WorldLightingRules {
  /** Voxels per axis of each voxel-lighting clipmap (48, 64, 80). */
  readonly voxelSize: number;
  /** Sampled local lights a face takes a frame (`voxelLights`). */
  readonly voxelLights: number;
  /** World probes per clipmap per axis (x, y, z). */
  readonly probeGrid: readonly [number, number, number];
  /** Probes traced a frame, and rays a probe. */
  readonly probesPerFrame: number;
  readonly probeRays: number;
}

/** The per-camera gather (§6), `medium` and `high` only. */
export interface GatherRules {
  readonly mode: GatherMode;
  /** The share of each screen probe's 64 directions traced a frame (½ at `medium`, 1 at `high`). */
  readonly directionShare: number;
  /** Screen-trace steps before the field takes over. */
  readonly screenSteps: number;
  /** How far a probe ray traces the field before the world probes answer (metres; Lumen's 2–16 m). */
  readonly probeTraceDistance: number;
}

/** Traced reflections (§7). */
export interface ReflectionRules {
  readonly rays: ReflectionRays;
  /** Pixels rougher than this take the gather's maps, no ray (0.4, the performance guide's). */
  readonly maxRoughnessToTrace: number;
  /** How far a reflection ray traces the field before the world probes answer (metres). */
  readonly traceDistance: number;
}

/** What a tier's two settings come to on a device (null parts are off). */
export interface GiRules {
  /** The setting in force: `off` on WebGL2, for a scene set to `baked`, or as stored. */
  readonly globalIllumination: GiSetting;
  readonly tracedReflections: GiSetting;
  /** The distance field, or null with nothing needing it. */
  readonly field: FieldRules | null;
  /** The world's lighting, or null with GI off (0783's field alone has none). */
  readonly world: WorldLightingRules | null;
  /** The per-camera gather, or null at `low` and off. */
  readonly gather: GatherRules | null;
  /** Traced reflections, or null. */
  readonly reflections: ReflectionRules | null;
  /** Lightmaps and baked probe volumes are not read (§8: GI on). */
  readonly bakedLightingInactive: boolean;
  /** The plan's SSGI pass is left out (§8: `medium` and `high`). */
  readonly ssgiReplaced: boolean;
  /** Babylon's SSR task is left out (§7: traced reflections on). */
  readonly ssrReplaced: boolean;
}

/** What `giRules` reads besides the tier. */
export interface GiContext {
  /** The device is WebGPU (on WebGL2 both settings read `off`). */
  readonly webgpu: boolean;
  /** 0783's many lights are on (they need the field even with GI off: 4 × 128³, no lighting). */
  readonly manyLights: boolean;
  /** The scene's `Environment.indirectLighting` (§8; wave 3): `baked` turns dynamic GI off for that scene. */
  readonly indirectLighting: "auto" | "baked";
}

/** The rules for a tier's settings in `context` (T12). */
export function giRules(globalIllumination: GiSetting, tracedReflections: GiSetting, context: GiContext): GiRules {
  void globalIllumination;
  void tracedReflections;
  void context;
  throw new Error("giRules: T12");
}
