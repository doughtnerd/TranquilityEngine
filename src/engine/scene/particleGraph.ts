/**
 * Particle effect graphs (ADR 0060): `*.particles.json` in format `myco.particles@2`, a VFX-Graph-
 * style document of systems (Spawn, Initialize, Update and Output contexts holding blocks), value
 * and operator nodes wired into block inputs, and events between systems. It's the asset: the
 * editor edits it, and `compileParticleGraph` compiles it for the kernel executors (ADR 0094, 0251).
 * `myco.particles@1` files (ADR 0057) are read and migrated (see `particleGraphFormat.ts`).
 *
 * Block types live in `particleBlocks.ts`, node types in `particleNodes.ts`.
 */
import type { ParticleColor, ParticleNumber } from "./particles";

export const PARTICLE_GRAPH_FORMAT = "myco.particles@2";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/**
 * A block or node input's inline value: a number or colour value in 0057's forms (constant,
 * random, curve, random curves; colour, random, gradient, random gradients), a vector, a flag, or
 * a string (enum choices, asset references).
 */
export type GraphInputValue = ParticleNumber | ParticleColor | number[] | boolean | string;

export interface GraphBlock {
  /** Unique within the document. */
  id: string;
  /** A block type from `particleBlocks.ts` (`spawn.rate`, `update.colorOverLife`…). Unknown types are kept and reported. */
  type: string;
  /** Default true. */
  enabled?: boolean;
  /** Inline values by input name; an input wired from a node ignores its inline value. Missing inputs take the block's default. */
  inputs: Record<string, GraphInputValue>;
}

export interface SpawnSettings {
  /** Seconds per cycle. */
  duration: number;
  looping: boolean;
  /** Seconds before spawning starts. */
  startDelay: number;
  /** Start as if a full cycle had already run (looping systems). */
  prewarm: boolean;
}

/**
 * How an Output context shows its particles. `volumetricFog` (ADR 0675) draws nothing itself: each particle is a
 * sphere of density (radius = its size) fed into the volumetric fog's froxel grid, with `density` and `falloff`.
 */
export type OutputType = "quad" | "stretched" | "horizontal" | "vertical" | "mesh" | "trail" | "volumetricFog";
export const OUTPUT_TYPES: readonly OutputType[] = ["quad", "stretched", "horizontal", "vertical", "mesh", "trail", "volumetricFog"];

/** Whether an output type is drawn as a mesh: every type but `volumetricFog`, which feeds the volumetric fog (ADR 0675). */
export function outputDraws(type: OutputType): boolean {
  return type !== "volumetricFog";
}

export interface OutputSettings {
  /** A material asset. Empty: an unlit material with `texture` and `blending`. */
  material: string;
  /** The particle texture (no material). Empty: a soft round dot. */
  texture: string;
  blending: "additive" | "alpha" | "premultiplied";
  /** Higher draws later. */
  renderOrder: number;
  /** Mesh: a built-in mesh (`builtin:cube`…) or a model asset. */
  mesh: string;
  /** Stretched: stretch by speed, and by size. */
  speedScale: number;
  lengthScale: number;
  /** Trail: length in points. */
  trailLength: number;
  /**
   * Soft particles (ADR 0096): fade out over this many metres in front of the scene's surfaces, so
   * quads don't cut hard lines where they cross geometry. 0 or absent: off. Needs the scene's depth
   * texture (made on first use).
   */
  softness?: number;
  /**
   * Kernel outputs (ADR 0126): draw back to front by view depth. "auto" (the default, not written)
   * sorts alpha-blended outputs and leaves additive and premultiplied ones unsorted.
   */
  sort?: OutputSort;
  /**
   * Cutout quads (ADR 0670 §1): a textured quad output draws each particle as a convex polygon fitted to its
   * texture's opaque area. "auto" (the default, not written) fits one; "off" draws the full quad. Meshes, trails,
   * material-asset outputs and 2D layered particles always draw full quads.
   */
  cutout?: OutputCutout;
  /** The cutout polygon's most vertices, 4 or 8 (default 8, not written). */
  cutoutVertices?: 4 | 8;
  /** The alpha (0–1) a texel must exceed to be inside the cutout (default 0.02, not written). */
  cutoutThreshold?: number;
  /**
   * Camera fade (ADR 0670 §4): `[near, far]` metres from the camera; a particle's alpha is multiplied by
   * smoothstep(near, far, distance), and one faded to 0 shades nothing. Absent: off.
   */
  cameraFade?: [number, number];
  /**
   * Screen-size cap (ADR 0670 §5): the most of the viewport's height one particle may cover (a fraction, e.g. 0.5);
   * its size is clamped to it. Absent: off.
   */
  maxScreenSize?: number;
  /**
   * Half resolution (ADR 0673): "half" draws a quad or stretched output without a material asset at half the camera's
   * resolution, composited with a depth-aware upsample, where the quality tier allows (`halfResParticles`). "full"
   * (the default) is not written.
   */
  resolution?: OutputResolution;
  /**
   * Lighting (ADR 0706): "lit" multiplies a material-less output's colour by the light reaching it (the sky's ambient
   * light and each directional light, as a lit Fog's colour, ADR 0701), like Unreal's translucent particle lighting; for
   * smoke, spray and mist in scenes lit in physical units, where an unlit colour of 1 is all but black. "unlit" (the
   * default) is not written.
   */
  lighting?: OutputLighting;
  /** Multiplies a material-less output's colour (ADR 0706), lit or not: an emissive flame's brightness, in nits when unlit in a physically lit scene (default 1, not written). */
  intensity?: number;
  /**
   * Volumetric Fog outputs (ADR 0675): extinction per metre at a particle's centre, multiplied by its colour's alpha
   * (default 1, not written).
   */
  density?: number;
  /**
   * Volumetric Fog outputs (ADR 0675): how density falls toward the sphere's edge, `(1 − (r/R)²)^falloff`
   * (default 1, not written; 0: even throughout).
   */
  falloff?: number;
}

/** A Volumetric Fog output's defaults (ADR 0675), not written to files. */
export const DEFAULT_FOG_DENSITY = 1;
export const DEFAULT_FOG_FALLOFF = 1;

export type OutputCutout = "auto" | "off";

/** An output's drawing resolution (ADR 0673). */
export type OutputResolution = "full" | "half";
/** Whether a material-less output is lit by the scene (ADR 0706). */
export type OutputLighting = "unlit" | "lit";

/**
 * Whether a kernel output draws at half resolution when the tier allows it (ADR 0673): set to "half", a quad or
 * stretched output, and no material asset (2D layered particles never do; the draw factory knows those).
 */
export function outputHalfRes(type: OutputType, settings: Pick<OutputSettings, "resolution" | "material">): boolean {
  return settings.resolution === "half" && !settings.material && (type === "quad" || type === "stretched");
}

/** The cutout settings' defaults (ADR 0670 §1), not written to files. */
export const DEFAULT_CUTOUT_VERTICES = 8;
export const DEFAULT_CUTOUT_THRESHOLD = 0.02;

/**
 * The cutout a kernel output's draw fits (ADR 0670 §1), or null for the full quad: textured or dotted quads and the
 * other billboard types, never meshes, trails, Volumetric Fog outputs (no draw) or material-asset outputs.
 */
export function outputCutout(type: OutputType, settings: Pick<OutputSettings, "cutout" | "cutoutVertices" | "cutoutThreshold" | "material">): { vertices: 4 | 8; threshold: number } | null {
  if ((settings.cutout ?? "auto") === "off" || settings.material || type === "mesh" || type === "trail" || type === "volumetricFog") return null;
  return { vertices: settings.cutoutVertices ?? DEFAULT_CUTOUT_VERTICES, threshold: settings.cutoutThreshold ?? DEFAULT_CUTOUT_THRESHOLD };
}

/** A system's fixed bounds (ADR 0670 §3, 0753): a box around its node, turned and scaled with it in either space: its centre and full size. */
export interface SystemBounds {
  center: Vec3;
  size: Vec3;
}

export type OutputSort = "auto" | "on" | "off";

/** Whether a kernel output sorts its particles (ADR 0126). */
export function outputSorts(settings: Pick<OutputSettings, "sort" | "blending">): boolean {
  const s = settings.sort ?? "auto";
  return s === "on" || (s === "auto" && settings.blending === "alpha");
}

export interface BlockContext {
  blocks: GraphBlock[];
}
export interface SpawnContext extends BlockContext {
  settings: SpawnSettings;
}
export interface OutputContext extends BlockContext {
  type: OutputType;
  settings: OutputSettings;
}

export type ContextKind = "spawn" | "initialize" | "update" | "output";
export const CONTEXT_KINDS: readonly ContextKind[] = ["spawn", "initialize", "update", "output"];

export interface SystemSettings {
  /** World: particles stay where they were born as the node moves. Local: they move with it. */
  space: "local" | "world";
  /** The most particles alive at once. */
  capacity: number;
  /**
   * Which kernel executor runs the system (ADR 0094, 0251). "auto" (the default, not written): a GPU
   * executor when the system wants one (per-particle operators, Set Attribute, several outputs, GPU
   * events, depth collision) or holds 4096 particles or more, else the JavaScript executor on the CPU.
   * "cpu": always the JavaScript executor. "gpu": the best executor (WebGPU compute, else WebGL2
   * textures, else JavaScript).
   */
  simulation?: SimulationChoice;
  /**
   * Optional random seed for this system alone (an integer). Absent or null: the system uses the
   * ParticleSystem component's `seed`. The compiler carries it as `ParticleProgram.seeds`.
   */
  seed?: number | null;
  /**
   * Bounds for camera culling (ADR 0670 §3). Absent (the default, "auto"): on the JavaScript executor the live
   * particles' box, padded by their size; on a GPU executor not culled. A fixed box culls the system wherever it runs.
   */
  bounds?: SystemBounds;
}

export type SimulationChoice = "auto" | "cpu" | "gpu";

export interface ParticleGraphSystem {
  /** Unique within the document (systems, blocks and nodes share one id space). */
  id: string;
  name: string;
  /** Default true. */
  enabled?: boolean;
  /** Top-left of the system's frame on the canvas. */
  position: Vec2;
  settings: SystemSettings;
  spawn: SpawnContext;
  initialize: BlockContext;
  update: BlockContext;
  output: OutputContext;
  /** More outputs, each drawn from the same particles (ADR 0094). */
  extraOutputs?: OutputContext[];
}

export interface GraphNode {
  /** Unique within the document. */
  id: string;
  /** A node type from `particleNodes.ts` (`gradient`, `multiply`, `time`, `property`, `event.custom`…). Unknown types are kept and reported. */
  type: string;
  position: Vec2;
  /** The node's own settings (a curve's keys, a property's name, an event's name…). */
  settings?: Record<string, unknown>;
  /** Inline values of unwired inputs, by input name. */
  inputs?: Record<string, GraphInputValue>;
}

/**
 * A value wire: from a node's output port (`"<nodeId>.<port>"`) to a node's input
 * (`"<nodeId>.<port>"`) or a block's input (`"<systemId>.<blockId>.<input>"`). An input has at
 * most one wire.
 */
export interface GraphEdge {
  from: string;
  to: string;
}

/**
 * An event wire. `from` is an event node (`"<nodeId>"`: On Play, On Stop, Custom) or a Trigger
 * Event block (`"<systemId>.<blockId>"`); `to` is a system's spawn start or stop
 * (`"<systemId>.start"`, `"<systemId>.stop"`). A trigger block wired to a start makes that system
 * spawn from each triggering particle (a sub-emitter).
 */
export interface GraphEvent {
  from: string;
  to: string;
}

export type GraphPropertyType = "number" | "vector2" | "vector3" | "color" | "curve" | "gradient" | "texture";
export const GRAPH_PROPERTY_TYPES: readonly GraphPropertyType[] = ["number", "vector2", "vector3", "color", "curve", "gradient", "texture"];

export interface GraphProperty {
  /** Unique within the document; what `ParticleSystem.setProperty` takes. */
  name: string;
  type: GraphPropertyType;
  value: GraphInputValue;
  /** Shown on ParticleSystems as a per-instance override. */
  exposed: boolean;
}

export interface GraphNote {
  id: string;
  position: Vec2;
  size: Vec2;
  text: string;
}
export interface GraphGroup {
  id: string;
  title: string;
  /** Ids of the systems and nodes in it. */
  members: string[];
}

/** An effect's own settings, beside its systems (ADR 0671). */
export interface EffectSettings {
  /** The effect type asset (`asset:fx/ambient.effecttype.json`) or built-in (`builtin:effecttype/…`) it plays under; absent or "": the default type. */
  effectType?: string;
}

export interface ParticleGraph {
  properties: GraphProperty[];
  systems: ParticleGraphSystem[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  events: GraphEvent[];
  notes: GraphNote[];
  groups: GraphGroup[];
  /** Effect-wide settings (ADR 0671); absent: all defaults. */
  settings?: EffectSettings;
  /** Editor-only data (view position and zoom…), kept as it is and ignored by the engine. */
  editor?: Record<string, unknown>;
}

/** Something wrong in a graph: a parse issue, an unknown type, a wire the backend can't run. `at` is the id path it's about. */
export interface GraphProblem {
  message: string;
  severity: "error" | "warning";
  at?: string;
}
