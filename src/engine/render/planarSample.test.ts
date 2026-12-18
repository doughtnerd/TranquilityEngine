// ADR 0785 §1.3: how a receiver reads the planar views, through the KSL it compiles (as JavaScript) and the packer the
// renderer fills its uniforms with.
import { describe, expect, it } from "vitest";
import { mirrorMatrix, planarMip, type Plane } from "./planarReflection";
import {
  packPlanarProbe,
  PLANAR_EDGE_FADE,
  PLANAR_GAUSSIAN_TAP,
  PLANAR_MAX_PROBES,
  PLANAR_MIP_DISTANCE,
  PLANAR_SAMPLE_KSL,
  PLANAR_VEC4S,
  type PlanarProbeUniforms,
} from "./planarSample";

type V3 = [number, number, number];

/** `a × b` in row-vector maths (apply `a` first). */
function mul(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return o;
}

function clipOf(p: V3, m: ArrayLike<number>): number[] {
  return [0, 1, 2, 3].map((j) => p[0] * m[j] + p[1] * m[4 + j] + p[2] * m[8 + j] + m[12 + j]);
}

/** A left-handed look-at view (Babylon's `LookAtLH`). */
function lookAt(eye: V3, target: V3): Float32Array {
  const z = norm([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const x = norm(cross([0, 1, 0], z));
  const y = cross(z, x);
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // prettier-ignore
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}
function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const t = 1 / Math.tan(fovY / 2);
  const p = new Float32Array(16);
  p[0] = t / aspect;
  p[5] = t;
  p[11] = 1;
  p[10] = far / (far - near);
  p[14] = (-near * far) / (far - near);
  return p;
}

const eye: V3 = [0, 2, -5];
const view = lookAt(eye, [0, 0, 2]);
const projection = perspective(1, 16 / 9, 0.1, 100);
const viewProjection = mul(view, projection);

/** A floor mirror at height `y`: the node's +Z is world +Y (local x = world x, local y = −world z), centred at `cz`. */
function floorProbe(y: number, over: Partial<PlanarProbeUniforms> = {}, cz = 0): PlanarProbeUniforms {
  const plane: Plane = [0, 1, 0, -y];
  // prettier-ignore
  const worldToLocal = [1, 0, 0, 0,  0, 0, 1, 0,  0, -1, 0, 0,  0, cz, -y, 1];
  return {
    plane,
    worldToLocal,
    halfWidth: 5,
    halfHeight: 5,
    influenceDepth: 0.5,
    intensity: 1,
    viewProjection: mul(mul(mirrorMatrix(plane, new Float32Array(16)), view), projection),
    slot: [0, 0, 1, 1],
    maxRoughness: 0.6,
    mipK: 400,
    maxMip: 6,
    ...over,
  };
}

/** The lookup as JavaScript with `probes` packed as the renderer packs them, an atlas of `w × h` pixels. */
function lookup(probes: PlanarProbeUniforms[], w = 1024, h = 1024) {
  const flat = new Float32Array(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4);
  probes.forEach((p, k) => packPlanarProbe(flat, k, p));
  const rows: number[][] = [];
  for (let i = 0; i < PLANAR_MAX_PROBES * PLANAR_VEC4S; i++) rows.push(Array.from(flat.subarray(i * 4, i * 4 + 4)));
  const program = PLANAR_SAMPLE_KSL.js({ uniforms: { mycoPlanarInfo: [probes.length, 1 / w, 1 / h, 0], mycoPlanar: rows } });
  const fn = program.fn("mycoPlanarLookup");
  return {
    at: (p: V3, n: V3 = [0, 1, 0], roughness = 0) => fn(p, n, eye, roughness) as number[],
    gain: () => program.global("mycoPlanarGain") as number,
  };
}

/** Where `p` is on the main camera's screen, as UV (`ndc · 0.5 + 0.5`, as the receivers read). */
function screenUv(p: V3): [number, number] {
  const c = clipOf(p, viewProjection);
  return [(c[0] / c[3]) * 0.5 + 0.5, (c[1] / c[3]) * 0.5 + 0.5];
}

describe("the planar receivers' lookup (ADR 0785 §1.3)", () => {
  it("a flat mirror reads its pixel's own screen position, at full weight, mip 0 for a smooth surface", () => {
    const l = lookup([floorProbe(0)]);
    for (const p of [[0, 0, 0], [1, 0, 2], [-2, 0, 1]] as V3[]) {
      const [u, v, lod, weight] = l.at(p);
      const [su, sv] = screenUv(p);
      expect(u).toBeCloseTo(su, 4);
      expect(v).toBeCloseTo(sv, 4);
      expect(lod).toBe(0);
      expect(weight).toBe(1);
    }
    expect(l.gain()).toBe(1);
  });

  it("a bent normal (ripples, a normal map) moves the read along the reflected ray", () => {
    const l = lookup([floorProbe(0)]);
    const flat = l.at([0, 0, 1]);
    const bent = l.at([0, 0, 1], norm([0.2, 1, 0]));
    expect(Math.abs(bent[0] - flat[0])).toBeGreaterThan(0.01);
  });

  it("takes no probe outside the rectangle, past influenceDepth, above maxRoughness, or facing away", () => {
    const l = lookup([floorProbe(0)]);
    expect(l.at([6, 0, 0])[3]).toBe(0); // past half width 5
    expect(l.at([0, 0, 6])[3]).toBe(0); // past half height 5
    expect(l.at([0, 0.6, 0])[3]).toBe(0); // 0.6 off the plane, depth 0.5
    expect(l.at([0, 0.4, 0])[3]).toBeGreaterThan(0); // within it
    expect(l.at([0, 0, 0], [0, 1, 0], 0.7)[3]).toBe(0); // rougher than 0.6
    expect(l.at([0, 0, 0], [0, 1, 0], 0.6)[3]).toBeGreaterThan(0); // at it
    expect(l.at([0, 0, 0], [0, -1, 0])[3]).toBe(0); // normal facing away
    expect(l.at([0, 0, 0], [1, 0, 0])[3]).toBe(0); // perpendicular: dot 0
  });

  it("takes none with no probes, and only the first `count` probes", () => {
    expect(lookup([]).at([0, 0, 0])[3]).toBe(0);
    const flat = new Float32Array(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4);
    packPlanarProbe(flat, 0, floorProbe(0));
    const rows: number[][] = [];
    for (let i = 0; i < PLANAR_MAX_PROBES * PLANAR_VEC4S; i++) rows.push(Array.from(flat.subarray(i * 4, i * 4 + 4)));
    const none = PLANAR_SAMPLE_KSL.js({ uniforms: { mycoPlanarInfo: [0, 1, 1, 0], mycoPlanar: rows } }).fn("mycoPlanarLookup");
    expect((none([0, 0, 0], [0, 1, 0], eye, 0) as number[])[3]).toBe(0);
  });

  it("of overlapping slabs takes the nearest plane, with its intensity", () => {
    const low = floorProbe(0, { intensity: 0.5, slot: [0, 0, 1, 0.5] });
    const high = floorProbe(0.3, { intensity: 2, slot: [0, 0.5, 1, 0.5] });
    for (const order of [[low, high], [high, low]]) {
      const l = lookup(order);
      const a = l.at([0, 0.05, 0]);
      expect(a[1]).toBeLessThan(0.5); // the low probe's slot
      expect(l.gain()).toBe(0.5);
      const b = l.at([0, 0.25, 0]);
      expect(b[1]).toBeGreaterThan(0.5); // the high one's
      expect(l.gain()).toBe(2);
    }
  });

  it("reads the mip planarMip(roughness, PLANAR_MIP_DISTANCE, k, maxMip) gives", () => {
    const l = lookup([floorProbe(0)]);
    for (const r of [0, 0.1, 0.3, 0.5]) expect(l.at([0, 0, 0], [0, 1, 0], r)[2]).toBeCloseTo(planarMip(r, PLANAR_MIP_DISTANCE, 400, 6), 4);
    const capped = lookup([floorProbe(0, { maxMip: 1, maxRoughness: 1 })]);
    expect(capped.at([0, 0, 0], [0, 1, 0], 1)[2]).toBe(1);
    const mirror = lookup([floorProbe(0, { maxMip: 0, maxRoughness: 1 })]); // roughReflections off
    expect(mirror.at([0, 0, 0], [0, 1, 0], 1)[2]).toBe(0);
  });

  it("fades to the probe or environment over PLANAR_EDGE_FADE at the view's edge, and is 0 off the view", () => {
    // A mirror bigger than the screen: points near the screen's bottom edge.
    const l = lookup([floorProbe(0, { halfWidth: 50, halfHeight: 50 })]);
    // Walk toward the camera to the floor point a fade's half from the screen's bottom edge.
    let z = 0;
    while (screenUv([0, 0, z])[1] > PLANAR_EDGE_FADE * 0.5) z -= 0.001;
    const [, sv] = screenUv([0, 0, z]);
    expect(sv).toBeGreaterThan(0);
    expect(l.at([0, 0, z])[3]).toBeCloseTo(sv / PLANAR_EDGE_FADE, 3);
    expect(l.at([0, 0, 0])[3]).toBe(1);
    while (screenUv([0, 0, z])[1] > -0.01) z -= 0.001;
    expect(l.at([0, 0, z])[3]).toBe(0); // below the screen
  });

  it("puts the UV in the probe's slot, held half a texel of its mip inside", () => {
    const slot = [0.5, 0.25, 0.5, 0.25];
    const l = lookup([floorProbe(0, { slot, maxRoughness: 1 })], 512, 256);
    const [su, sv] = screenUv([1, 0, 2]);
    const [u, v] = l.at([1, 0, 2]);
    expect(u).toBeCloseTo(0.5 + su * 0.5, 4);
    expect(v).toBeCloseTo(0.25 + sv * 0.25, 4);
    // At the slot's edge, rough: held inside by half a texel of the coarser mip.
    const edge = lookup([floorProbe(0, { slot, halfWidth: 50, halfHeight: 50, maxRoughness: 1 })], 512, 256);
    let z = 0;
    while (screenUv([0, 0, z])[1] > 0.001) z -= 0.001;
    const r = edge.at([0, 0, z], [0, 1, 0], 0.5);
    expect(r[3]).toBeGreaterThan(0);
    const texel = 2 ** Math.ceil(r[2]) * 0.5;
    expect(r[1]).toBeGreaterThanOrEqual(0.25 + texel / 256 - 1e-6);
  });

  it("blurs a rough read with a Gaussian: four taps ±PLANAR_GAUSSIAN_TAP texels of the level under the mip, one point for a mirror, inside the slot", () => {
    const slot = [0.5, 0.25, 0.5, 0.25];
    const flat = new Float32Array(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4);
    packPlanarProbe(flat, 0, floorProbe(0, { slot, maxRoughness: 1, halfWidth: 50, halfHeight: 50 }));
    const rows: number[][] = [];
    for (let i = 0; i < PLANAR_MAX_PROBES * PLANAR_VEC4S; i++) rows.push(Array.from(flat.subarray(i * 4, i * 4 + 4)));
    const program = PLANAR_SAMPLE_KSL.js({ uniforms: { mycoPlanarInfo: [1, 1 / 512, 1 / 256, 0], mycoPlanar: rows } });
    const at = program.fn("mycoPlanarLookup") as (...a: unknown[]) => number[];
    const tap = program.fn("mycoPlanarTap") as (l: number[], sx: number, sy: number) => number[];
    // A mirror: the four taps are the lookup's own point, at level 0.
    const sharp = at([1, 0, 2], [0, 1, 0], eye, 0);
    expect([sharp[2], sharp[3]]).toEqual([0, 1]);
    for (const [sx, sy] of [[-1, -1], [1, 1]]) expect(tap(sharp, sx!, sy!)).toEqual([sharp[0], sharp[1], 0]);
    // Rough: mip 3 asked, read on level 2, the taps 0.75 × 4 level-0 texels off on each axis.
    const rough = [sharp[0]!, sharp[1]!, 3, 1];
    const [u, v, level] = tap(rough, 1, -1);
    expect(level).toBe(2);
    expect(u).toBeCloseTo(sharp[0]! + (PLANAR_GAUSSIAN_TAP * 4) / 512, 6);
    expect(v).toBeCloseTo(sharp[1]! - (PLANAR_GAUSSIAN_TAP * 4) / 256, 6);
    // Halfway to level 1: still level 0, the taps halfway out.
    expect(tap([sharp[0]!, sharp[1]!, 0.5, 1], 1, 1)[0]).toBeCloseTo(sharp[0]! + (PLANAR_GAUSSIAN_TAP * 0.5) / 512, 6);
    // At the slot's edge a tap is held inside it, as the lookup's point is.
    let z = 0;
    while (screenUv([0, 0, z])[1] > 0.001) z -= 0.001;
    const edge = at([0, 0, z], [0, 1, 0], eye, 0.5);
    expect(edge[3]).toBeGreaterThan(0);
    expect(tap(edge, -1, -1)[1]).toBeCloseTo(edge[1]!, 6);
  });
});

describe("packPlanarProbe", () => {
  it("writes probe k's vec4s at k × PLANAR_VEC4S and nothing else", () => {
    const out = new Float32Array(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4).fill(-7);
    const p = floorProbe(1, { intensity: 3, slot: [0.1, 0.2, 0.3, 0.4], maxRoughness: 0.4, mipK: 12, maxMip: 5 });
    packPlanarProbe(out, 2, p);
    const o = 2 * PLANAR_VEC4S * 4;
    expect(Array.from(out.subarray(o, o + 4))).toEqual([0, 1, 0, -1]);
    expect(Array.from(out.subarray(o + 12, o + 16))).toEqual([5, 5, 0.5, 3]);
    expect(Array.from(out.subarray(o + 32, o + 36)).map((x) => Math.round(x * 10) / 10)).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(Array.from(out.subarray(o + 36, o + 40))).toEqual([Math.fround(0.4), 12, 5, 0]);
    expect(out.subarray(0, o).every((x) => x === -7)).toBe(true);
    expect(out.subarray(o + PLANAR_VEC4S * 4).every((x) => x === -7)).toBe(true);
  });
});
