/**
 * A camera's view in GI's gather and reflections (ADR 0784 §6–§7, waves 4–5): the per-view uniform block, the view
 * group's bindings, and where each probe's words sit in the view's buffers. Shared by the view kernels
 * (`screenProbes.ts`, `probeTrace.ts`, `probeFilter.ts`, `gather.ts`, `gatherHistory.ts`, `bilateral.ts`,
 * `reflections.ts`, `reflectionDenoise.ts`, `debugKernel.ts`) and the device side (`viewResources.ts`). Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * Pixels follow 0783's convention (`manyLights/gridMath.ts`): the geometry pass's view space, +z forward, view depth
 * positive; a pixel's ray is `((px + 0.5 − jitter) / size × 2 − 1) × project`; texture row 0 is the viewport's bottom,
 * as `ViewportScale` has it, or its top where `PROJECT_Y` is below 0 (the render core's images). The frame's images are
 * read at `giImageTexel(px)`; the view's own textures at the pixel itself.
 *
 * Buffers:
 * - `records`: two halves (this frame's and last frame's, by `PARITY`) of `probes × SCREEN_PROBE.WORDS` words.
 * - `probeMaps`: per probe and half, 64 texels of two words (radiance as `giPackRadiance`, the running mean of its rays;
 *   and `pack2x16float(hit distance, source + 8 × the rays that mean holds)`); then one filtered map (64 radiance words a probe, this frame's); then each probe's irradiance
 *   map (`SCREEN_PROBE_IRRADIANCE_WORDS` words, `giPackRadiance`, from the filtered map); then per probe and half
 *   `PROBE_STATE` (floats: its world position and view depth, the sums a change of the light is found in, and the filter's
 *   answer).
 * - `adaptive`: word 0 the adaptive probes placed this frame (atomic), then one word per 8 × 8 cell: its adaptive
 *   probe's index, or `GI_NONE`.
 */
import { PROBE_OCT_SIZE, SCREEN_PROBE, SCREEN_PROBE_PIXELS } from "./layout";

/** Texels of a screen probe's octahedral map. */
export const SCREEN_PROBE_TEXELS = PROBE_OCT_SIZE * PROBE_OCT_SIZE;

/**
 * A screen probe's diffuse: an octahedral irradiance map with a one-texel border for bilinear lookups (Lumen's
 * `r.Lumen.ScreenProbeGather.IrradianceFormat` 1, its default), each texel the probe's 64 directions integrated against
 * its direction. Spherical harmonics can't hold a low sun's sky: L1 spread a golden-hour sun over the faces turned
 * away from it (a village came out flat, its shaded fronts lit), and three bands still ring. 8 × 8, the radiance map's
 * own size, where Lumen takes 6 × 6: the interpolation's error sits on the terminator's kink and shrinks with the
 * texels, and the map costs a few microseconds a frame.
 */
export const SCREEN_PROBE_IRRADIANCE_SIZE = 8;

/** Words of a screen probe's irradiance map, border included (one packed radiance a texel). */
export const SCREEN_PROBE_IRRADIANCE_WORDS = (SCREEN_PROBE_IRRADIANCE_SIZE + 2) ** 2;

/** Words a probe's raw map holds (radiance and hit, a texel). */
export const RAW_WORDS = SCREEN_PROBE_TEXELS * 2;

/**
 * A probe's own words, a half (`probeMemory.ts`), f32 but the change: its world position (3) and view depth; the light this frame's
 * rays found over the texels that remembered some, and what those remembered; the same two smoothed over frames; its
 * light, and what the pixels' histories show of it, under 0 for nothing yet (the trace writes these); how far the light
 * changed around it (`pack2x16unorm`: for the texels' memory, for the pixels' histories) and how much of its light rays
 * have told (0–1) (the filter writes these: words apart, as its neighbours read the others at the same time).
 */
export const PROBE_STATE = { WORDS: 12, POSITION: 0, DEPTH: 3, NOW: 4, MEMORY: 5, SMOOTH_NOW: 6, SMOOTH_MEMORY: 7, CHANGE: 8, KNOWN: 9, LIGHT: 10, SHOWN: 11 } as const;

/** Pixels of an adaptive probe's cell (half the grid's). */
export const ADAPTIVE_PIXELS = SCREEN_PROBE_PIXELS / 2;

/** Which source answered a gather ray (§6's order), in a raw texel's hit word and the `giTrace` view. */
export const GI_SOURCE = { NONE: 0, SCREEN: 1, FIELD: 2, WORLD_PROBE: 3, SKY: 4 } as const;

/** `GiViewParams`' flags. */
export const GI_VIEW_FLAGS = {
  /** History is void (a cut, a resize, the view's first frame). */
  RESET: 1,
  /** `adaptiveProbes`: extra probes where the grid's interpolation fails. */
  ADAPTIVE: 2,
  /** Traced reflections run (smooth pixels' specular is theirs). */
  REFLECTIONS: 4,
  /** One reflection ray a pixel (`full`); without it, one per 2 × 2 (`quarter`). */
  REFLECTIONS_FULL: 8,
  /** Reference mode (§11): every direction traced, the filters off, history accumulated without end on a still camera. */
  REFERENCE: 16,
} as const;

/** `GiViewParams`, in words (a uniform block of 112 words). */
export const GI_VIEW = {
  WORDS: 112,
  /** World to clip this frame and last (column-major). */
  CLIP: 0,
  PREVIOUS_CLIP: 16,
  /** View to world, and world to view. */
  INVERSE_VIEW: 32,
  VIEW: 48,
  /** The internal viewport's size in pixels (f32 × 2), and the frame's jitter in pixels (f32 × 2). */
  SIZE: 64,
  JITTER: 66,
  /** `1 / |projection[0]|`, `1 / |projection[5]|`, near, far. */
  PROJECT_X: 68,
  PROJECT_Y: 69,
  NEAR: 70,
  FAR: 71,
  /** The eye (f32 × 3), the view's frame number (u32). */
  EYE: 72,
  FRAME: 75,
  /** Grid probes across and up (u32), adaptive capacity (u32), `GI_VIEW_FLAGS`. */
  GRID: 76,
  ADAPTIVE_CAPACITY: 78,
  FLAGS: 79,
  /** Rays a probe a frame (u32), screen-trace steps (u32), the field trace's reach (m), `maxRoughnessToTrace`. */
  PROBE_RAYS: 80,
  SCREEN_STEPS: 81,
  PROBE_TRACE_DISTANCE: 82,
  MAX_ROUGHNESS: 83,
  /** Reflection rays' field reach (m), the debug view (`GI_DEBUG_MODE`, u32), which half is this frame's (u32), and the
   * guide's share of a ray's choice (0: uniform). */
  REFLECTION_DISTANCE: 84,
  DEBUG_MODE: 85,
  PARITY: 86,
  GUIDE: 87,
  /** Exposure this frame over last frame's (scene colour history is last frame's pre-exposed colour). */
  EXPOSURE_RATIO: 88,
  /** Frames the temporal filter averages at most (its slowest blend is `1 / HISTORY_FRAMES`). */
  HISTORY_FRAMES: 89,
  /** Mips of the scene colour history (f32). */
  COLOR_MIPS: 90,
  PAD: 91,
  /** Where the view's rectangle starts in the frame's images (i32 × 2): they may hold several views, GI's own hold one. */
  ORIGIN: 92,
} as const;

/** Group 2: the view's resources (groups 0 and 1 are the world kernels' own and the field's trace library). */
export const GI_VIEW_GROUP = 2;

/** The view group's bindings. */
export const GI_VIEW_BINDINGS = {
  VIEW: 0,
  RECORDS: 1,
  PROBE_MAPS: 2,
  /** The adaptive buffer, atomic (placement) and read-only (the gather, the views): one buffer, two bindings. */
  ADAPTIVE: 3,
  ADAPTIVE_READ: 4,
  DEPTH: 5,
  NORMALS: 6,
  VELOCITY: 7,
  REFLECTIVITY: 8,
  SCENE_COLOR: 9,
  /** The gather's diffuse and specular this frame before the temporal filter (written, then read). */
  GATHER_DIFFUSE_OUT: 10,
  GATHER_SPECULAR_OUT: 11,
  GATHER_DIFFUSE: 12,
  GATHER_SPECULAR: 13,
  /** Last frame's outputs (read), this frame's (written): two textures each, ping-ponged by parity. */
  HISTORY_DIFFUSE: 14,
  HISTORY_SPECULAR: 15,
  DIFFUSE_OUT: 16,
  SPECULAR_OUT: 17,
  /** Reflection rays' hits (rgb radiance, a hit distance), written then read; the resolved reflections likewise (a: hit
   * distance and coverage, `giPackHit`; 0 where nothing is traced). */
  REFLECTION_OUT: 18,
  REFLECTION: 19,
  RESOLVED_OUT: 20,
  RESOLVED: 21,
  DEBUG_OUT: 22,
  /** Reflection rays' directions (octahedral xy), written then read. */
  REFLECTION_RAY_OUT: 23,
  REFLECTION_RAY: 24,
  /** This frame's specular output read back (the bilateral's input) and the bilateral's result, the view's specular. */
  SPECULAR_CURRENT: 25,
  FILTERED_OUT: 26,
  /** This frame's diffuse output read back (the diffuse's bilateral's input, `bilateral.ts`) and its result, the
   * texture the materials read: written by the bilateral while the history is new, copied into on other frames. */
  DIFFUSE_CURRENT: 27,
  DIFFUSE_FILTERED_OUT: 28,
  /** What the temporal filter keeps beside the light, last frame's (read), this frame's (written, then read by the
   * diffuse's bilateral): the diffuse's frames, the reflections' noise, the frames since the surface came into view. */
  HISTORY_STATE: 29,
  STATE_OUT: 30,
  STATE_CURRENT: 31,
} as const;

/** A probe's place in its buffers. */
export const recordWord = (half: number, probes: number, probe: number): number => (half * probes + probe) * SCREEN_PROBE.WORDS;
export const rawWord = (half: number, probes: number, probe: number): number => (half * probes + probe) * RAW_WORDS;
export const filteredWord = (probes: number, probe: number): number => 2 * probes * RAW_WORDS + probe * SCREEN_PROBE_TEXELS;
export const irradianceWord = (probes: number, probe: number): number => 2 * probes * RAW_WORDS + probes * SCREEN_PROBE_TEXELS + probe * SCREEN_PROBE_IRRADIANCE_WORDS;
export const positionWord = (half: number, probes: number, probe: number): number => 2 * probes * RAW_WORDS + probes * SCREEN_PROBE_TEXELS + probes * SCREEN_PROBE_IRRADIANCE_WORDS + (half * probes + probe) * PROBE_STATE.WORDS;
/** Words of `probeMaps` for `probes` probes. */
export const probeMapWords = (probes: number): number => 2 * probes * RAW_WORDS + probes * SCREEN_PROBE_TEXELS + probes * SCREEN_PROBE_IRRADIANCE_WORDS + 2 * probes * PROBE_STATE.WORDS;

/** The probe grid of a `width × height` view: one probe a 16 × 16 cell; at `adaptive`, up to half as many again. */
export function screenProbeGrid(width: number, height: number, adaptive: boolean): { readonly x: number; readonly y: number; readonly grid: number; readonly adaptive: number; readonly probes: number } {
  const x = Math.max(1, Math.ceil(width / SCREEN_PROBE_PIXELS));
  const y = Math.max(1, Math.ceil(height / SCREEN_PROBE_PIXELS));
  const grid = x * y;
  const extra = adaptive ? Math.ceil(grid / 2) : 0;
  return { x, y, grid, adaptive: extra, probes: grid + extra };
}

/** The view block and its buffer helpers, as WGSL (after `giWgsl()`). */
export function giViewWgsl(): string {
  return /* wgsl */ `
struct GiViewParams {
  clip: mat4x4f,
  previousClip: mat4x4f,
  inverseView: mat4x4f,
  view: mat4x4f,
  size: vec2f,
  jitter: vec2f,
  projectX: f32,
  projectY: f32,
  near: f32,
  far: f32,
  eye: vec3f,
  frame: u32,
  grid: vec2u,
  adaptiveCapacity: u32,
  flags: u32,
  probeRays: u32,
  screenSteps: u32,
  probeTraceDistance: f32,
  maxRoughness: f32,
  reflectionDistance: f32,
  debugMode: u32,
  parity: u32,
  guide: f32,
  exposureRatio: f32,
  historyFrames: f32,
  colorMips: f32,
  pad0: u32,
  origin: vec2i,
  pad1: vec2u,
  pad2: vec4u,
  pad3: vec4u,
  pad4: vec4u,
  pad5: vec4u,
}

const GI_SCREEN_TEXELS: u32 = ${SCREEN_PROBE_TEXELS}u;
const GI_RAW_WORDS: u32 = ${RAW_WORDS}u;
const GI_IRRADIANCE_SIZE: u32 = ${SCREEN_PROBE_IRRADIANCE_SIZE}u;
const GI_IRRADIANCE_WORDS: u32 = ${SCREEN_PROBE_IRRADIANCE_WORDS}u;
const GI_ADAPTIVE_PIXELS: u32 = ${ADAPTIVE_PIXELS}u;
const GI_SOURCE_NONE: u32 = ${GI_SOURCE.NONE}u;
const GI_SOURCE_SCREEN: u32 = ${GI_SOURCE.SCREEN}u;
const GI_SOURCE_FIELD: u32 = ${GI_SOURCE.FIELD}u;
const GI_SOURCE_WORLD_PROBE: u32 = ${GI_SOURCE.WORLD_PROBE}u;
const GI_SOURCE_SKY: u32 = ${GI_SOURCE.SKY}u;
const GI_STATE_NOW: u32 = ${PROBE_STATE.NOW}u;
const GI_STATE_MEMORY: u32 = ${PROBE_STATE.MEMORY}u;
const GI_STATE_SMOOTH_NOW: u32 = ${PROBE_STATE.SMOOTH_NOW}u;
const GI_STATE_SMOOTH_MEMORY: u32 = ${PROBE_STATE.SMOOTH_MEMORY}u;
const GI_STATE_LIGHT: u32 = ${PROBE_STATE.LIGHT}u;
const GI_STATE_SHOWN: u32 = ${PROBE_STATE.SHOWN}u;
const GI_STATE_CHANGE: u32 = ${PROBE_STATE.CHANGE}u;
const GI_STATE_KNOWN: u32 = ${PROBE_STATE.KNOWN}u;
const GI_VIEW_RESET: u32 = ${GI_VIEW_FLAGS.RESET}u;
const GI_VIEW_ADAPTIVE: u32 = ${GI_VIEW_FLAGS.ADAPTIVE}u;
const GI_VIEW_REFLECTIONS: u32 = ${GI_VIEW_FLAGS.REFLECTIONS}u;
const GI_VIEW_REFLECTIONS_FULL: u32 = ${GI_VIEW_FLAGS.REFLECTIONS_FULL}u;
const GI_VIEW_REFERENCE: u32 = ${GI_VIEW_FLAGS.REFERENCE}u;

// The texel of the frame's images (the depth, the geometry pass's) that is the view's pixel px.
fn giImageTexel(px: vec2i) -> vec2i {
  return px + view.origin;
}

fn giProbeCount() -> u32 {
  return view.grid.x * view.grid.y + view.adaptiveCapacity;
}

fn giRecordAt(half: u32, probe: u32) -> u32 {
  return (half * giProbeCount() + probe) * ${SCREEN_PROBE.WORDS}u;
}

fn giRawAt(half: u32, probe: u32) -> u32 {
  return (half * giProbeCount() + probe) * GI_RAW_WORDS;
}

fn giFilteredAt(probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + probe * GI_SCREEN_TEXELS;
}

fn giIrradianceAt(probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + giProbeCount() * GI_SCREEN_TEXELS + probe * GI_IRRADIANCE_WORDS;
}

fn giPositionAt(half: u32, probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + giProbeCount() * (GI_SCREEN_TEXELS + GI_IRRADIANCE_WORDS) + (half * giProbeCount() + probe) * ${PROBE_STATE.WORDS}u;
}

fn giThisHalf() -> u32 {
  return view.parity & 1u;
}

fn giLastHalf() -> u32 {
  return 1u - (view.parity & 1u);
}

fn giIsSkyDepth(d: f32) -> bool {
  return d <= 0.0 || (view.far > 0.0 && d >= view.far * 0.9999);
}

// A pixel's view-space position from its view depth (0783's mlPixelPosition), and a view point's pixel.
fn giPixelPosition(px: vec2f, depth: f32) -> vec3f {
  let ndc = (px + vec2f(0.5) - view.jitter) / view.size * 2.0 - vec2f(1.0);
  return vec3f(ndc.x * view.projectX, ndc.y * view.projectY, 1.0) * depth;
}

fn giViewPixel(p: vec3f) -> vec2f {
  let z = max(p.z, 1e-6);
  return vec2f((p.x / (z * view.projectX) * 0.5 + 0.5) * view.size.x + view.jitter.x, (p.y / (z * view.projectY) * 0.5 + 0.5) * view.size.y + view.jitter.y);
}

fn giToWorld(p: vec3f) -> vec3f {
  return (view.inverseView * vec4f(p, 1.0)).xyz;
}

fn giToView(p: vec3f) -> vec3f {
  return (view.view * vec4f(p, 1.0)).xyz;
}

fn giNormalToWorld(n: vec3f) -> vec3f {
  return normalize((view.inverseView * vec4f(n, 0.0)).xyz);
}

// Last frame's pixel of a world point (z: 1 on screen, 0 off it).
fn giPreviousPixel(p: vec3f) -> vec3f {
  let c = view.previousClip * vec4f(p, 1.0);
  if (c.w <= 1e-6) {
    return vec3f(0.0);
  }
  let x = (c.x / c.w * 0.5 + 0.5) * view.size.x;
  let y = (c.y / c.w * 0.5 + 0.5) * view.size.y;
  let inside = x >= 0.0 && y >= 0.0 && x < view.size.x && y < view.size.y;
  return vec3f(x, y, select(0.0, 1.0, inside));
}

fn giPackNormal(n: vec3f) -> u32 {
  return pack2x16snorm(giOctEncode(n));
}

fn giUnpackNormal(w: u32) -> vec3f {
  return giOctDecode(unpack2x16snorm(w));
}
`;
}
