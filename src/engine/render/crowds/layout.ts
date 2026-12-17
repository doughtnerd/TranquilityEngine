/**
 * Every GPU record of the crowd path (ADR 0786 §4.3, §4.5): the agent row the game thread uploads each frame, the baked
 * clip palettes' bone rows and clip records, the bins and their indirect draw arguments, and the agents' view for
 * other passes (`CrowdAgentsView`, §4.6). As word offsets with the WGSL structs and constants generated from them
 * (`gpuKernels/wgslRecords.ts`), so the CPU writer (`writeAgentRow`), the palette and culling kernels (wave 2, T18) and
 * the crowd draws' vertex fill (T19) read one definition. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1.
 *
 * References: Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2 (bone matrices per frame in a buffer, instanced
 * skinning); 0370's `mycoSkin` palette rows (`render/skinning/skinKernel.ts`, `PALETTE_FLOATS`).
 */
import { PALETTE_FLOATS } from "../skinning/skinKernel";
import { wgslConstant, wgslStruct, wgslWordConstants, type GpuRecord, type WgslConstant } from "../gpuKernels/wgslRecords";

/**
 * One agent, 32 bytes (§4.3 "Upload"), render space.
 * - `position` (vec3f): the agent's feet, render space (`world − O`, `core/renderOrigin.ts`).
 * - `heading` (f32): yaw, radians, about +Y.
 * - `clips` (u32): clip A (bits 0–15) and clip B (bits 16–31), indices into the clip table.
 * - `phases` (u32): clip A's and B's phase as unorm16 fractions of the clip (bits 0–15, 16–31).
 * - `look` (u32): blend toward B (unorm8, bits 0–7), material variant (8–15), tier (16–23), fade (unorm8, 24–31).
 * - `archetype` (u32): the archetype (bits 0–15) and `AGENT_FLAGS` (16–31).
 */
export const AGENT: GpuRecord = {
  name: "CrowdAgent",
  words: 8,
  fields: [
    { name: "position", word: 0, type: "vec3f" },
    { name: "heading", word: 3, type: "f32" },
    { name: "clips", word: 4, type: "u32" },
    { name: "phases", word: 5, type: "u32" },
    { name: "look", word: 6, type: "u32" },
    { name: "archetype", word: 7, type: "u32" },
  ],
};
export const AGENT_WORDS = { WORDS: 8, POSITION: 0, HEADING: 3, CLIPS: 4, PHASES: 5, LOOK: 6, ARCHETYPE: 7 } as const;

/** `archetype`'s flag bits (after the shift by 16). */
export const AGENT_FLAGS = {
  /** The agent is promoted (a pooled entity draws it); its row is skipped. */
  HIDDEN: 1,
  /** Casts into the virtual shadow maps (tiers 0–1, or 2 with `crowdShadows: "all"`). */
  CASTS: 2,
  /**
   * The row's agent is not the one this row held last frame (its slot was freed and reused): no history, so the fill
   * reads it still rather than drawing a motion vector from another agent's place.
   */
  NEW: 4,
} as const;

/** The tiers (§4.4). */
export const CROWD_TIER = { PROMOTED: 0, SKINNED: 1, SKINNED_FAR: 2, VERTEX_ANIMATED: 3, IMPOSTOR: 4 } as const;
export const CROWD_TIERS = 5;

/** One bone of a palette: a row-major 3 × 4 matrix, model × inverse bind (`mycoSkin`'s rows, D10). */
export const BONE: GpuRecord = {
  name: "CrowdBone",
  words: PALETTE_FLOATS,
  fields: [
    { name: "row0", word: 0, type: "vec4f" },
    { name: "row1", word: 4, type: "vec4f" },
    { name: "row2", word: 8, type: "vec4f" },
  ],
};

/**
 * A baked clip (§4.2): its frames in the clip palette buffer, frame-major (`firstBone + frame × bones + bone`).
 * - `firstBone` (u32): the bone row of frame 0, bone 0.
 * - `frames` (u32), `bones` (u32): its frame and bone counts.
 * - `rate` (f32): frames a second (30).
 */
export const CLIP: GpuRecord = {
  name: "CrowdClip",
  words: 4,
  fields: [
    { name: "firstBone", word: 0, type: "u32" },
    { name: "frames", word: 1, type: "u32" },
    { name: "bones", word: 2, type: "u32" },
    { name: "rate", word: 3, type: "f32" },
  ],
};

/**
 * A bin (§4.5 step 2): the agents drawn with one `drawIndexedIndirect` (archetype, tier, LOD, material, winding).
 * - `count` (atomic u32): agents culled into it this frame.
 * - `first` (u32): its first slot in the visible-agent list (the prefix sum of the counts).
 * - `args` (u32): its `DRAW_ARGS` record.
 */
export const BIN: GpuRecord = {
  name: "CrowdBin",
  words: 8,
  fields: [
    { name: "archetype", word: 0, type: "u32" },
    { name: "tier", word: 1, type: "u32" },
    { name: "lod", word: 2, type: "u32" },
    { name: "material", word: 3, type: "u32" },
    { name: "winding", word: 4, type: "u32" },
    { name: "count", word: 5, type: "u32", atomic: true },
    { name: "first", word: 6, type: "u32" },
    { name: "args", word: 7, type: "u32" },
  ],
};

/** WebGPU's `drawIndexedIndirect` arguments (5 words; `baseVertex` is signed). */
export const DRAW_ARGS: GpuRecord = {
  name: "CrowdDrawArgs",
  words: 5,
  fields: [
    { name: "indexCount", word: 0, type: "u32" },
    { name: "instanceCount", word: 1, type: "u32", atomic: true },
    { name: "firstIndex", word: 2, type: "u32" },
    { name: "baseVertex", word: 3, type: "i32" },
    { name: "firstInstance", word: 4, type: "u32" },
  ],
};

/** An agent as other passes read it (`CrowdAgentsView`, §4.6): render-space position and capsule radius. */
export const AGENT_VIEW: GpuRecord = {
  name: "CrowdAgentView",
  words: 4,
  fields: [
    { name: "position", word: 0, type: "vec3f" },
    { name: "radius", word: 3, type: "f32" },
  ],
};

/** Every record, in the order the WGSL prelude declares them. */
export const CROWD_RECORDS: readonly GpuRecord[] = [AGENT, BONE, CLIP, BIN, DRAW_ARGS, AGENT_VIEW];

/** The constants the kernels share with the CPU. */
const CONSTANTS: readonly WgslConstant[] = [
  ["CROWD_TIERS", CROWD_TIERS, "u32"],
  ["CROWD_FLAG_HIDDEN", AGENT_FLAGS.HIDDEN, "u32"],
  ["CROWD_FLAG_CASTS", AGENT_FLAGS.CASTS, "u32"],
  ["CROWD_FLAG_NEW", AGENT_FLAGS.NEW, "u32"],
];

/** The WGSL helpers that unpack an agent row, the inverse of `writeAgentRow`. */
const UNPACK = `fn crowdClipA(a: CrowdAgent) -> u32 { return a.clips & 0xffffu; }
fn crowdClipB(a: CrowdAgent) -> u32 { return a.clips >> 16u; }
fn crowdPhaseA(a: CrowdAgent) -> f32 { return f32(a.phases & 0xffffu) / 65536.0; }
fn crowdPhaseB(a: CrowdAgent) -> f32 { return f32(a.phases >> 16u) / 65536.0; }
fn crowdBlend(a: CrowdAgent) -> f32 { return f32(a.look & 0xffu) / 255.0; }
fn crowdVariant(a: CrowdAgent) -> u32 { return (a.look >> 8u) & 0xffu; }
fn crowdTier(a: CrowdAgent) -> u32 { return (a.look >> 16u) & 0xffu; }
fn crowdFade(a: CrowdAgent) -> f32 { return f32(a.look >> 24u) / 255.0; }
fn crowdArchetype(a: CrowdAgent) -> u32 { return a.archetype & 0xffffu; }
fn crowdFlags(a: CrowdAgent) -> u32 { return a.archetype >> 16u; }`;

/** The WGSL prelude: every record's struct (and atomic form where it has atomics), word constants, constants, unpack helpers. */
export function crowdWgsl(): string {
  const parts: string[] = [];
  for (const r of CROWD_RECORDS) {
    parts.push(wgslStruct(r));
    if (r.fields.some((f) => f.atomic)) parts.push(wgslStruct(r, { atomics: true }));
    parts.push(wgslWordConstants(r));
  }
  parts.push(CONSTANTS.map(wgslConstant).join("\n"));
  parts.push(UNPACK);
  return parts.join("\n\n");
}

/** An agent row's values (what `readAgentRow` fills; the WebGL2 path culls on the CPU from them). */
export interface AgentRowValues {
  x: number;
  y: number;
  z: number;
  heading: number;
  clipA: number;
  clipB: number;
  phaseA: number;
  phaseB: number;
  blend: number;
  variant: number;
  tier: number;
  fade: number;
  archetype: number;
  flags: number;
}

const unorm8 = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
/** A phase in [0, 1) (wrapped) as a 16-bit fraction. */
const phase16 = (v: number): number => Math.floor((v - Math.floor(v)) * 65536) & 0xffff;

/**
 * Writes agent `i`'s row into a buffer's f32 and u32 views (the same memory). `x`, `y`, `z` are render space. Clips,
 * variant, tier and archetype are truncated to their bits; phases wrap into [0, 1); blend and fade clamp to [0, 1].
 */
export function writeAgentRow(
  f32: Float32Array,
  u32: Uint32Array,
  i: number,
  x: number,
  y: number,
  z: number,
  heading: number,
  clipA: number,
  clipB: number,
  phaseA: number,
  phaseB: number,
  blend: number,
  variant: number,
  tier: number,
  fade: number,
  archetype: number,
  flags: number,
): void {
  const o = i * AGENT_WORDS.WORDS;
  f32[o] = x;
  f32[o + 1] = y;
  f32[o + 2] = z;
  f32[o + AGENT_WORDS.HEADING] = heading;
  u32[o + AGENT_WORDS.CLIPS] = ((clipA & 0xffff) | ((clipB & 0xffff) << 16)) >>> 0;
  u32[o + AGENT_WORDS.PHASES] = (phase16(phaseA) | (phase16(phaseB) << 16)) >>> 0;
  u32[o + AGENT_WORDS.LOOK] = (unorm8(blend) | ((variant & 0xff) << 8) | ((tier & 0xff) << 16) | (unorm8(fade) << 24)) >>> 0;
  u32[o + AGENT_WORDS.ARCHETYPE] = ((archetype & 0xffff) | ((flags & 0xffff) << 16)) >>> 0;
}

/** Reads agent `i`'s row into `out` (as the WGSL helpers unpack it). */
export function readAgentRow(f32: Float32Array, u32: Uint32Array, i: number, out: AgentRowValues): AgentRowValues {
  const o = i * AGENT_WORDS.WORDS;
  out.x = f32[o]!;
  out.y = f32[o + 1]!;
  out.z = f32[o + 2]!;
  out.heading = f32[o + AGENT_WORDS.HEADING]!;
  const clips = u32[o + AGENT_WORDS.CLIPS]!, phases = u32[o + AGENT_WORDS.PHASES]!, look = u32[o + AGENT_WORDS.LOOK]!, arch = u32[o + AGENT_WORDS.ARCHETYPE]!;
  out.clipA = clips & 0xffff;
  out.clipB = clips >>> 16;
  out.phaseA = (phases & 0xffff) / 65536;
  out.phaseB = (phases >>> 16) / 65536;
  out.blend = (look & 0xff) / 255;
  out.variant = (look >>> 8) & 0xff;
  out.tier = (look >>> 16) & 0xff;
  out.fade = (look >>> 24) / 255;
  out.archetype = arch & 0xffff;
  out.flags = arch >>> 16;
  return out;
}
