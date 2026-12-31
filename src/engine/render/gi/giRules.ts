/**
 * Dynamic GI's rules (ADR 0784 §8–§9): what a tier's `globalIllumination` and `tracedReflections` settings mean in
 * sizes, budgets and passes, and when they read as off. Pure; renderer-neutral. Internal: not public API.
 *
 * Contract (the types) written by the M6 lead before wave 1; T12 filled the table and `giRules`. The table is §9's with
 * D36's sizes (the spikes measured 192³ and 256³) and the budgets of the spikes; values the record leaves open (voxel
 * lights a face, screen-trace steps, the stash and table capacities) are first settings for wave 2 to tune.
 */
import type { ScreenEffectQuality } from "../../core/graphics";
import { ATLAS_PAGE_SIZE, BRICK_VOXELS, FIELD_CLIPMAPS, type FieldSize } from "../distanceField/layout";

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
  /**
   * Voxels per axis of each voxel-lighting clipmap: `voxelsPerBrick` a field brick (8 field voxels), so a lighting
   * voxel nests in the field's bricks and scrolls with them (48, 48, 64; ADR 0784 §9 said 48, 64, 80, wave 3 lead).
   */
  readonly voxelSize: number;
  /** Lighting voxels per field brick along an axis (3 at `low`, 2 above: 4 field voxels a lighting voxel at High). */
  readonly voxelsPerBrick: number;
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
  /**
   * How far a probe ray traces the field before the world probes answer (metres). ADR 0792: 4 m, two world-probe cells
   * (1.6 m in clipmap 0), as Lumen shortens its screen-probe traces and interpolates its world radiance cache past them
   * ("solving lighting further than two meters", Wright et al., SIGGRAPH 2022); it was 16 m, most of the gather's cost.
   */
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

/** An atlas budget in whole pages (`ATLAS_PAGE_SIZE`³ bytes, 16 MB each). */
const atlasPages = (pages: number): number => pages * ATLAS_PAGE_SIZE ** 3;

/**
 * Bricks merged a frame: half the field's bricks, so a camera cut rebuilds in two frames. D36 measured a cut over
 * 4 × 256³ at 1.8 ms on the owner's GPU, so half is about 0.9 ms a frame, inside §10's 1.0 ms; a scroll step (0.04 ms)
 * and 40 movers (0.07 ms) are far under it.
 */
const halfTheBricks = (size: FieldSize): number => (FIELD_CLIPMAPS * (size / BRICK_VOXELS) ** 3) / 2;

/** The field's rules at a size, a step cap and an atlas budget. */
const fieldRules = (fieldSize: FieldSize, steps: number, atlasBytes: number): FieldRules =>
  Object.freeze({ fieldSize, steps, atlasBytes, bricksPerFrame: halfTheBricks(fieldSize), stashBricks: fieldSize === 256 ? 16384 : 8192, instances: 65536, meshFields: 4096 });

/**
 * The table (ADR 0784 §9, sizes corrected by D36): the field is 128³ at `low`, 192³ at `medium` (the High tier) and
 * 256³ at `high` (Ultra); 64 steps, 32 at `low`.
 */
const FIELD: Readonly<Record<Exclude<GiSetting, "off">, FieldRules>> = {
  low: fieldRules(128, 32, atlasPages(2)),
  medium: fieldRules(192, 64, atlasPages(4)),
  high: fieldRules(256, 64, atlasPages(6)),
};

/** 0783's many lights alone (GI off): 4 × 128³, 64 steps (its shadow rays set the step cap), a 32 MB atlas. */
const MANY_LIGHTS_FIELD: FieldRules = fieldRules(128, 64, atlasPages(2));

const WORLD: Readonly<Record<Exclude<GiSetting, "off">, WorldLightingRules>> = {
  low: Object.freeze({ voxelSize: 48, voxelsPerBrick: 3, voxelLights: 1, probeGrid: Object.freeze([24, 12, 24] as const), probesPerFrame: 1024, probeRays: 32 }),
  medium: Object.freeze({ voxelSize: 48, voxelsPerBrick: 2, voxelLights: 2, probeGrid: Object.freeze([32, 16, 32] as const), probesPerFrame: 2048, probeRays: 32 }),
  high: Object.freeze({ voxelSize: 64, voxelsPerBrick: 2, voxelLights: 4, probeGrid: Object.freeze([32, 16, 32] as const), probesPerFrame: 4096, probeRays: 64 }),
};

const GATHER: Readonly<Record<"medium" | "high", GatherRules>> = {
  medium: Object.freeze({ mode: "screenProbes", directionShare: 0.5, screenSteps: 16, probeTraceDistance: 4 }),
  high: Object.freeze({ mode: "adaptiveProbes", directionShare: 1, screenSteps: 32, probeTraceDistance: 4 }),
};

const REFLECTIONS: Readonly<Record<"quarter" | "full", ReflectionRules>> = {
  quarter: Object.freeze({ rays: "quarter", maxRoughnessToTrace: 0.4, traceDistance: 60 }),
  full: Object.freeze({ rays: "full", maxRoughnessToTrace: 0.4, traceDistance: 60 }),
};

const SETTINGS: readonly GiSetting[] = ["off", "low", "medium", "high"];
/** Every answer, made once: `giRules` allocates nothing. */
const answers: (GiRules | undefined)[] = [];

/**
 * The rules for a tier's settings in `context`. On WebGL2 both read off and nothing runs. A scene set to `baked` turns
 * GI off (its lightmaps and baked probes stay); traced reflections need GI on. With GI off, 0783's many lights still get
 * a 128³ field without lighting. The answer is a frozen object shared by every caller with the same inputs, and with
 * GI on the same one whether many lights are on or not: nothing in it depends on them, and another object remakes GI
 * (`giWorldTask.ts`).
 */
export function giRules(globalIllumination: GiSetting, tracedReflections: GiSetting, context: GiContext): GiRules {
  const lit = globalIllumination !== "off" && context.webgpu && context.indirectLighting !== "baked";
  const index = ((SETTINGS.indexOf(globalIllumination) * 4 + SETTINGS.indexOf(tracedReflections)) * 2 + (context.webgpu ? 1 : 0)) * 4 + (context.manyLights && !lit ? 2 : 0) + (context.indirectLighting === "baked" ? 1 : 0);
  return (answers[index] ??= compute(globalIllumination, tracedReflections, context));
}

function compute(setting: GiSetting, reflectionSetting: GiSetting, context: GiContext): GiRules {
  const gi: GiSetting = !context.webgpu || context.indirectLighting === "baked" ? "off" : setting;
  const traced: GiSetting = context.webgpu && gi !== "off" ? reflectionSetting : "off";
  const field = gi !== "off" ? FIELD[gi] : context.webgpu && context.manyLights ? MANY_LIGHTS_FIELD : null;
  const rays: ReflectionRays = traced === "off" ? "off" : traced === "high" ? "full" : "quarter";
  return Object.freeze({
    globalIllumination: gi,
    tracedReflections: traced,
    field,
    world: gi !== "off" ? WORLD[gi] : null,
    gather: gi === "medium" || gi === "high" ? GATHER[gi] : null,
    reflections: rays === "off" ? null : REFLECTIONS[rays],
    bakedLightingInactive: gi !== "off",
    ssgiReplaced: gi === "medium" || gi === "high",
    ssrReplaced: rays !== "off",
  });
}

/** A camera's GI passes (`passPlan.ts`' `GiPassPlan`): the gather's mode and the reflections' ray rate. */
export interface GiCameraPlan {
  readonly gather: Exclude<GatherMode, "worldProbes">;
  readonly reflections: ReflectionRays;
}

/** The plans `giCameraPlan` returns, kept (a frame graph asks every frame and must not allocate). */
const CAMERA_PLANS: Readonly<Record<string, GiCameraPlan>> = Object.freeze(
  Object.fromEntries((["screenProbes", "adaptiveProbes"] as const).flatMap((gather) => (["off", "quarter", "full"] as const).map((reflections) => [`${gather}:${reflections}`, Object.freeze({ gather, reflections })]))),
);

/**
 * §6–§8: the passes a camera runs under `rules`, or null: none. The gather needs the world's lighting, the gather's
 * rules (`medium`, `high`), `taa` (the upscaler finishes its noise) and an eligible camera (perspective, drawn to the
 * screen, not the overdraw view). `worldDebug`: the camera shows a world debug view (`giScene`, `giWorldProbes`), which at
 * `low` asks for the pass to draw its image with no gather.
 */
export function giCameraPlan(rules: GiRules | null, antialias: string, eligibleCamera: boolean, worldDebug: boolean): GiCameraPlan | null {
  if (!rules?.world || antialias !== "taa" || !eligibleCamera) return null;
  if (!rules.gather || rules.gather.mode === "worldProbes") return worldDebug ? CAMERA_PLANS["screenProbes:off"]! : null;
  return CAMERA_PLANS[`${rules.gather.mode}:${rules.reflections?.rays ?? "off"}`]!;
}
