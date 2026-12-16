/**
 * Which light probe volumes a view samples, and how the shader is told (ADR 0687 §1). A material samples at most
 * `PROBE_VOLUMES_PER_VIEW` volumes: the ones nearest the camera (distance to their box, 0 inside). They go to the shader
 * smallest first, and the shader takes the first volume that holds a point (fading to the next, then to the
 * environment, across `blendDistance` inside each box's faces), so where volumes overlap the smaller one wins.
 *
 * Per volume the shader reads three vec4s (`PROBE_VOLUME_VEC4S`, written by `writeVolumeUniforms`):
 *   0: the box's minimum corner (xyz), the blend distance (w, metres; 0: a hard edge);
 *   1: the box's size (xyz), the normal bias (w, metres);
 *   2: probes per axis (xyz), the intensity (w).
 */
import type { Vec3 } from "./grid";

/** The most volumes one view samples. */
export const PROBE_VOLUMES_PER_VIEW = 4;
/** vec4s per volume in the shader's array. */
export const PROBE_VOLUME_VEC4S = 3;

/** A volume's box in world space: centre and size (metres). */
export interface VolumeBox {
  readonly center: Vec3;
  readonly size: Vec3;
}

/** Distance from `p` to the box (0 inside). */
function distanceTo(p: Vec3, b: VolumeBox): number {
  let d = 0;
  for (let c = 0; c < 3; c++) {
    const out = Math.abs(p[c]! - b.center[c]!) - b.size[c]! / 2;
    if (out > 0) d += out * out;
  }
  return Math.sqrt(d);
}

const volumeOf = (b: VolumeBox): number => b.size[0] * b.size[1] * b.size[2];

/**
 * The indices into `boxes` a view at `eye` samples, into `out` (cleared; returned): the `PROBE_VOLUMES_PER_VIEW`
 * nearest (ties to the smaller box, then the lower index), ordered smallest box first (ties to the lower index).
 */
export function chooseProbeVolumes(eye: Vec3, boxes: readonly VolumeBox[], out: number[]): number[] {
  out.length = 0;
  for (let i = 0; i < boxes.length; i++) out.push(i);
  sortEye = eye;
  sortBoxes = boxes;
  if (out.length > PROBE_VOLUMES_PER_VIEW) {
    out.sort(byDistance);
    out.length = PROBE_VOLUMES_PER_VIEW;
  }
  out.sort(bySize);
  sortBoxes = NO_BOXES;
  return out;
}

// The comparators read these, set per call, so a frame's choice makes no closures.
const NO_BOXES: readonly VolumeBox[] = [];
let sortEye: Vec3 = [0, 0, 0];
let sortBoxes: readonly VolumeBox[] = NO_BOXES;
const bySize = (a: number, b: number): number => volumeOf(sortBoxes[a]!) - volumeOf(sortBoxes[b]!) || a - b;
const byDistance = (a: number, b: number): number => distanceTo(sortEye, sortBoxes[a]!) - distanceTo(sortEye, sortBoxes[b]!) || bySize(a, b);

/**
 * Write volume `slot`'s three vec4s into `out` (see the module comment): its box, probes per axis, blend distance,
 * normal bias (metres along the normal the lookup moves: the component's `normalBias` × spacing) and intensity.
 * Positional, so a frame's call allocates nothing.
 */
export function writeVolumeUniforms(out: Float32Array, slot: number, box: VolumeBox, counts: Vec3, blendDistance: number, normalBias: number, intensity: number): void {
  const o = slot * PROBE_VOLUME_VEC4S * 4;
  for (let c = 0; c < 3; c++) {
    out[o + c] = box.center[c]! - box.size[c]! / 2;
    out[o + 4 + c] = Math.max(1e-4, box.size[c]!);
    out[o + 8 + c] = counts[c]!;
  }
  out[o + 3] = Math.max(0, blendDistance);
  out[o + 7] = Math.max(0, normalBias);
  out[o + 11] = Math.max(0, intensity);
}

/**
 * ADR 0784 §5: where the probe volumes a view samples come from. `baked`: the scene's `LightProbeVolume` components,
 * as today. `dynamic`: dynamic GI's world-probe clipmaps (at most `PROBE_VOLUMES_PER_VIEW`, one per clipmap), each
 * publishing its SH in 0687's packed layout, so every reader of probe volumes (blended surfaces, water, particles, fog)
 * reads dynamic light with no new shader code. Contract written by the M6 lead before wave 1; the readers switch on it
 * in wave 3 (T28).
 */
export type ProbeVolumeSourceKind = "baked" | "dynamic";

/** One volume a source publishes: its box, lattice and lookup values (what `writeVolumeUniforms` takes), and its texture. */
export interface ProbeVolumeEntry<Texture = unknown> {
  readonly box: VolumeBox;
  readonly counts: Vec3;
  readonly blendDistance: number;
  readonly normalBias: number;
  readonly intensity: number;
  /** The packed SH texture (`pack.ts`'s layout, RGBA16F 3D): the renderer's or the device's own object. */
  readonly texture: Texture;
}

/** The port the probe-volume readers take (T28): the volumes in force and a version that changes with them. */
export interface ProbeVolumeSource<Texture = unknown> {
  readonly kind: ProbeVolumeSourceKind;
  /** The volumes a view chooses from (`chooseProbeVolumes` over their boxes). */
  readonly volumes: readonly ProbeVolumeEntry<Texture>[];
  /** Bumped when a volume is added, removed, moved or its texture replaced (not when its probes relight). */
  readonly version: number;
}
