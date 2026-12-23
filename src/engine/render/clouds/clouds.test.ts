// ADR 0689: volumetric clouds' maths, run as JavaScript (the KSL's third output), and their CPU frame.
import { describe, expect, it } from "vitest";
import { defaultCloudLayer, defaultSky, type SkySettings } from "../../sky/skyFormat";
import { CLOUD_KERNELS, CLOUD_VOLUME } from "./cloudShader";
import {
  CLOUD_BAKE_STEPS, CLOUD_NOISE, CLOUD_SHADOW_TRACE, CLOUD_UNIFORMS, CloudShadowFilter, CloudView, cloudAtlasSize, cloudJitter, cloudRegion, cloudTargetSize, matrixRows, wholeCloudRegion,
  packCloudUniforms, volumetricLayers,
} from "./cloudFrame";
import type { KslValue } from "../shaderSource/shaderSource";

const num = (v: KslValue) => v as number;
const vec = (v: KslValue) => v as number[];

/** A sky with one volumetric layer (and a flat one). */
function volumetricSky(patch: Partial<ReturnType<typeof defaultCloudLayer>> = {}): SkySettings {
  const sky = defaultSky();
  sky.clouds = [{ ...defaultCloudLayer(), type: "volumetric", ...patch }, { ...defaultCloudLayer(), altitude: 8 }];
  return sky;
}

/** The packed uniforms as the KSL's uniform values. */
function uniformsOf(packed: Float32Array, extra: Record<string, number[]> = {}): Record<string, KslValue> {
  const u: Record<string, KslValue> = {};
  CLOUD_UNIFORMS.forEach((name, i) => (u[name] = Array.from(packed.subarray(i * 4, i * 4 + 4))));
  return { ...u, ...extra };
}

/** Noise textures of a constant value. */
const flatNoise = (base: number[], detail: number[] = [0, 0, 0, 1]) => ({ cloudBase: () => base, cloudDetail: () => detail });

describe("cloud maths (KSL)", () => {
  const p = CLOUD_VOLUME.js({ uniforms: uniformsOf(new Float32Array(CLOUD_UNIFORMS.length * 4)), textures: flatNoise([0, 0, 0, 0]) });
  const span = p.fn("cvShellSpan");
  const hg = p.fn("cvHG");
  const beerPowder = p.fn("cvBeerPowder");
  const gradient = p.fn("cvHeightGradient");

  it("finds where a ray is inside the shell: straight up from the ground, through the curved shell at the horizon, never below it", () => {
    const up = vec(span(2, 1, 1500, 4000));
    expect(up[0]).toBeCloseTo(1498, 0);
    expect(up[1]).toBeCloseTo(3998, 0);
    // Level with the horizon, the curved shell is far away and long.
    const level = vec(span(2, 0, 1500, 4000));
    expect(level[0]).toBeGreaterThan(130000);
    expect(level[1]).toBeGreaterThan(level[0]!);
    // Below the horizon from the ground the ray meets the ground first.
    const down = vec(span(2, -0.2, 1500, 4000));
    expect(down[0]).toBeGreaterThan(down[1]!);
    // Inside the shell: from here to the top looking up, to the bottom looking down.
    expect(vec(span(2000, 1, 1500, 4000))).toEqual([0, expect.closeTo(2000, 0)]);
    expect(vec(span(2000, -1, 1500, 4000))[1]).toBeCloseTo(500, 0);
    // Above it looking down: from the top to the bottom.
    const above = vec(span(5000, -1, 1500, 4000));
    expect(above[0]).toBeCloseTo(1000, 0);
    expect(above[1]).toBeCloseTo(3500, 0);
  });

  it("scatters by Henyey–Greenstein: one over 4π when isotropic, forward when g > 0, integrating to 1", () => {
    expect(num(hg(0.3, 0))).toBeCloseTo(1 / (4 * Math.PI), 6);
    expect(num(hg(1, 0.8))).toBeGreaterThan(num(hg(-1, 0.8)) * 100);
    let sum = 0;
    const n = 2000;
    for (let i = 0; i < n; i++) {
      const mu = -1 + (2 * (i + 0.5)) / n;
      sum += num(hg(mu, 0.6)) * 2 * Math.PI * (2 / n);
    }
    expect(sum).toBeCloseTo(1, 2);
  });

  it("lets light through by Beer–Powder: dark at the thin edge, brightest a little way in, falling off deep inside", () => {
    const at = (od: number) => num(beerPowder(od));
    expect(at(0)).toBeCloseTo(0.5, 5);
    expect(at(0.5)).toBeGreaterThan(at(0));
    for (let od = 1; od < 30; od += 1) expect(at(od + 1)).toBeLessThanOrEqual(at(od));
    expect(at(40)).toBeLessThan(0.001);
  });

  it("shapes clouds over the shell's height by type: stratus low and thin, cumulus tall", () => {
    const g = (h: number, t: number) => num(gradient(h, t));
    expect(g(0, 0)).toBe(0);
    expect(g(1, 1)).toBe(0);
    expect(g(0.12, 0)).toBeGreaterThan(0.9);
    expect(g(0.5, 0)).toBe(0);
    expect(g(0.5, 1)).toBe(1);
    expect(g(0.5, 0.5)).toBeGreaterThan(0);
    expect(g(0.5, 0.5)).toBeLessThan(1);
  });

  it("puts a voxel's slice in its atlas tile, with a texel of wrapped border round each", () => {
    const n = CLOUD_NOISE.base;
    const [w, h] = cloudAtlasSize(n);
    expect([w, h]).toEqual([16 * 130, 8 * 130]);
    const uv = vec(p.fn("cvAtlasUv")([0.5 / 128, 0.5 / 128], 17, 128, 16, [w, h]));
    // Slice 17: column 1, row 1; voxel (0, 0) is texel (1, 1) of the tile, its centre 1.5 in.
    expect(uv[0]! * w).toBeCloseTo(130 + 1.5, 4);
    expect(uv[1]! * h).toBeCloseTo(130 + 1.5, 4);
    // Wrapped: x = 1 is x = 0.
    expect(vec(p.fn("cvAtlasUv")([1 + 0.5 / 128, 0.5 / 128], 17, 128, 16, [w, h]))[0]).toBeCloseTo(uv[0]!, 6);
  });
});

describe("cloud noise generators (KSL)", () => {
  const voxel = CLOUD_KERNELS.noiseBase.source.js().fn("cvVoxel");
  const worley = CLOUD_KERNELS.noiseBase.source.js().fn("cvWorley");
  const perlin = CLOUD_KERNELS.noiseBase.source.js().fn("cvPerlin");

  it("map each atlas texel to the voxel the sampler expects there, border texels to the wrapped voxel", () => {
    const n = CLOUD_NOISE.base;
    const [w, h] = cloudAtlasSize(n);
    const at = (x: number, y: number) => vec(voxel([(x + 0.5) / w, (y + 0.5) / h], 128, 16, [w, h]));
    expect(at(1, 1)).toEqual([0.5 / 128, 0.5 / 128, 0.5 / 128, 1]);
    expect(at(0, 1)[0]).toBeCloseTo(127.5 / 128, 6); // the left border repeats the last column
    expect(at(129, 1)[0]).toBeCloseTo(0.5 / 128, 6); // the right border the first
    expect(at(130 + 1, 130 + 1)[2]).toBeCloseTo(17.5 / 128, 6); // tile (1, 1) is slice 17
  });

  it("tile: Worley and Perlin noise repeat over [0, 1) at whole frequencies, Worley in 0–1", () => {
    for (const q of [[0.13, 0.71, 0.4], [0.9, 0.05, 0.66]]) {
      const shifted = [q[0]! + 1, q[1]!, q[2]! + 1];
      expect(num(worley(shifted, 4))).toBeCloseTo(num(worley(q, 4)), 5);
      expect(num(perlin(shifted, 4))).toBeCloseTo(num(perlin(q, 4)), 5);
      const v = num(worley(q, 8));
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe("the cloud march (KSL)", () => {
  const run = (sky: SkySettings, base: number[], camera = [0, 2, 0]) => {
    const packed = packCloudUniforms({ settings: sky, time: 12, seconds: 0, rotation: 0, camera, quality: "low" });
    return CLOUD_VOLUME.js({ uniforms: uniformsOf(packed), textures: flatNoise(base) }).fn("cloudMarch");
  };
  const up = [0, 1, 0];

  it("lets everything through with no coverage, and along rays that never reach the shell", () => {
    expect(vec(run(volumetricSky({ coverage: 0 }), [1, 1, 1, 1])(up, 0.5))).toEqual([0, 0, 0, 1]);
    expect(vec(run(volumetricSky({ coverage: 1 }), [1, 1, 1, 1])([0, -0.5, Math.sqrt(0.75)], 0.5))).toEqual([0, 0, 0, 1]);
  });

  it("blocks and lights the view through a dense, covered shell", () => {
    const out = vec(run(volumetricSky({ coverage: 1, density: 1 }), [1, 1, 1, 1])(up, 0.5));
    expect(out[3]).toBeLessThan(0.05);
    expect(out[0]).toBeGreaterThan(0.05);
  });

  it("marches nothing for flat layers or on the off tier", () => {
    const flat = defaultSky();
    flat.clouds = [{ ...defaultCloudLayer(), coverage: 1, density: 1 }];
    expect(vec(run(flat, [1, 1, 1, 1])(up, 0.5))).toEqual([0, 0, 0, 1]);
    expect(volumetricLayers(volumetricSky(), "off")).toEqual([]);
  });

  /** The light let through at the camera, with the sun at `elevation` degrees (manual placement) or the sky's noon. */
  const shadow = (sky: SkySettings, elevation?: number) => {
    if (elevation !== undefined) sky.sun = { ...sky.sun, placement: "manual", elevation, azimuth: 270 };
    const packed = packCloudUniforms({ settings: sky, time: 12, seconds: 0, rotation: 0, camera: [0, 2, 0], quality: "medium" });
    return vec(CLOUD_KERNELS.shadow.source.js({ uniforms: uniformsOf(packed, { cvShadow: [16000, CLOUD_SHADOW_TRACE, 0, 0] }), textures: flatNoise([1, 1, 1, 1]) }).fn("cloudShadowKernel")([0.5, 0.5]))[0]!;
  };

  it("shadows the ground under a covered shell and not under a clear one", () => {
    expect(shadow(volumetricSky({ coverage: 0 }))).toBe(1);
    expect(shadow(volumetricSky({ coverage: 1, density: 1 }))).toBeLessThan(0.01);
  });

  it("dims a sinking sun smoothly: the trace starts where the ray enters the shell, so a far shell still shadows", () => {
    const sky = () => volumetricSky({ coverage: 0.5, density: 0.02, bottom: 1500, top: 4000 });
    const at = [30, 15, 11, 8, 6, 4, 2].map((e) => shadow(sky(), e));
    // No cliff between neighbouring elevations (the 15 km trace reaches less of the shell's denser middle once it is
    // capped, so the light may rise a little, as in Unreal), and a low sun is dimmer than a high one.
    for (let i = 1; i < at.length; i++) expect(Math.abs(at[i - 1]! - at[i]!)).toBeLessThan(0.35);
    expect(at[at.length - 1]).toBeLessThan(at[0]!);
    expect(at[at.length - 1]).toBeLessThan(1);
    // A solid overcast hides even a sun near the horizon, whose ray reaches the shell 40 km away.
    expect(shadow(volumetricSky({ coverage: 1, density: 1, bottom: 1500, top: 4000 }), 2)).toBeLessThan(0.01);
  });

  it("lets forward-scattered sunlight through a thin cloud: more than Beer–Lambert alone", () => {
    const thin = volumetricSky({ coverage: 0.5, density: 0.02, bottom: 1500, top: 4000 });
    const t = shadow(thin);
    const od = -Math.log(Math.max(t, 1e-9)); // the depth Beer–Lambert would need for the same light
    expect(t).toBeGreaterThan(0.05);
    expect(t).toBeLessThan(1);
    const sunT = num(CLOUD_VOLUME.js({ uniforms: uniformsOf(new Float32Array(CLOUD_UNIFORMS.length * 4)), textures: flatNoise([0, 0, 0, 0]) }).fn("cvSunTransmittance")(4));
    expect(sunT).toBeGreaterThan(Math.exp(-4) * 10);
    expect(od).toBeGreaterThan(0);
  });
});

describe("cloud coverage over the generated noise (KSL)", () => {
  /** An atlas the generator kernel writes, read texel by texel (nearest) and kept once computed. */
  const generated = (kernel: "noiseBase" | "noiseDetail", layout: (typeof CLOUD_NOISE)[keyof typeof CLOUD_NOISE]) => {
    const write = CLOUD_KERNELS[kernel].source.js().fn(CLOUD_KERNELS[kernel].entry);
    const [w, h] = cloudAtlasSize(layout);
    const texels = new Map<number, number[]>();
    return (uv: KslValue) => {
      const [u, v] = vec(uv);
      const x = Math.min(w - 1, Math.max(0, Math.floor(u! * w))), y = Math.min(h - 1, Math.max(0, Math.floor(v! * h)));
      let t = texels.get(y * w + x);
      if (!t) texels.set(y * w + x, (t = vec(write([(x + 0.5) / w, (y + 0.5) / h]))));
      return t;
    };
  };
  const textures = { cloudBase: generated("noiseBase", CLOUD_NOISE.base), cloudDetail: generated("noiseDetail", CLOUD_NOISE.detail) };
  const density = CLOUD_VOLUME.js({ uniforms: uniformsOf(new Float32Array(CLOUD_UNIFORMS.length * 4)), textures }).fn("cvDensity");

  it("is about the share of the shell holding cloud (ADR 0774): a fifth of it at 0.2, most of it at 0.7", () => {
    // Points across one noise period at the middle of a cumulus shell, where the height gradient is 1.
    const period = 12000;
    const shape = [1 / period, 8 / period, 1, 1];
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const points = Array.from({ length: 400 }, () => [rnd() * period, 2750, rnd() * period]);
    const share = (coverage: number) => points.filter((p) => num(density(p, [1500, 4000, coverage, 0.02], shape, false)) > 0).length / points.length;
    expect(share(0)).toBe(0);
    for (const coverage of [0.2, 0.45, 0.7]) expect(Math.abs(share(coverage) - coverage)).toBeLessThan(0.1);
    // How dense a cloud's core is follows the layer's density, not its coverage.
    const core = (coverage: number) => Math.max(...points.map((p) => num(density(p, [1500, 4000, coverage, 0.02], shape, false))));
    expect(core(0.2)).toBeGreaterThan(0.5 * core(0.7));
  }, 30000);
});

describe("cloud kernels' shader texts", () => {
  it("bind exactly the uniforms and textures each kernel declares, in WGSL and GLSL", () => {
    for (const k of Object.values(CLOUD_KERNELS)) {
      const wgsl = k.source.text("wgsl");
      const glsl = k.source.text("glsl");
      const uniforms = [...wgsl.matchAll(/uniform (\w+): vec4f;/g)].map((m) => m[1]);
      const textures = [...wgsl.matchAll(/var (\w+): texture_2d<f32>;/g)].map((m) => m[1]);
      expect(new Set(uniforms)).toEqual(new Set(k.uniforms));
      expect(new Set(textures)).toEqual(new Set(k.samplers));
      for (const t of k.samplers) expect(glsl).toContain(`uniform sampler2D ${t};`);
      expect(wgsl).toContain(`fn ${k.entry}(uv: vec2f) -> vec4f`);
      expect(glsl).toContain(`vec4 ${k.entry}(vec2 uv)`);
    }
  });
});

describe("the cloud frame", () => {
  it("packs the lower volumetric layer first, the tier's steps, and the bake's fewer", () => {
    const sky = defaultSky();
    sky.clouds = [{ ...defaultCloudLayer(), type: "volumetric", bottom: 5000, top: 7000 }, { ...defaultCloudLayer(), type: "volumetric", bottom: 1000, top: 2000 }];
    const packed = packCloudUniforms({ settings: sky, time: 12, seconds: 0, rotation: 0, camera: [0, 10, 0], quality: "high" });
    const u = uniformsOf(packed);
    expect(vec(u.cvShellA!).slice(0, 2)).toEqual([1000, 2000]);
    expect(vec(u.cvShellB!).slice(0, 2)).toEqual([5000, 7000]);
    expect(vec(u.cvMarch!)[0]).toBe(96);
    expect(vec(u.cvCam!)[1]).toBe(10);
    const bake = uniformsOf(packCloudUniforms({ settings: sky, time: 12, seconds: 0, rotation: 0, camera: [0, 10, 0], quality: "high", bake: true }));
    expect(vec(bake.cvMarch!)[0]).toBe(CLOUD_BAKE_STEPS);
  });

  it("drifts with the wind towards its direction (north +Z), wrapped to the noise period", () => {
    const at = (seconds: number) => vec(uniformsOf(packCloudUniforms({ settings: volumetricSky({ direction: 0, speed: 1 }), time: 12, seconds, rotation: 0, camera: [0, 2, 0], quality: "low" })).cvWindA!);
    const a = at(0), b = at(10);
    // The noise frame moves north, so the camera's place in it moves south by 100 m.
    expect(b[0]).toBeCloseTo(a[0]!, 2);
    expect(((a[1]! - b[1]! + 12000) % 12000)).toBeCloseTo(100, 1);
    expect(b[1]).toBeGreaterThanOrEqual(0);
    expect(b[1]).toBeLessThan(12000);
  });

  it("sizes the march target at a quarter of the view's pixels and jitters each frame", () => {
    expect(cloudTargetSize(1920, 1080)).toEqual([960, 540]);
    expect(cloudTargetSize(1, 1)).toEqual([1, 1]);
    const j = [0, 1, 2, 3].map(cloudJitter);
    expect(new Set(j).size).toBe(4);
    for (const x of j) expect(x).toBeGreaterThanOrEqual(0);
  });

  it("marches a part of targets made for the largest size, a quarter of the pixels the frame draws (ADR 0821 gap 38)", () => {
    const largest = { width: 1920, height: 1080 };
    const region = wholeCloudRegion();
    // At the largest size it is the whole target.
    expect(cloudRegion(largest, largest, region)).toMatchObject({ width: 960, height: 540, shareX: 1, shareY: 1 });
    // At dynamic resolution's floor (half each way) it marches a quarter of the target, the same fraction of what is drawn.
    cloudRegion(largest, { width: 960, height: 540 }, region);
    expect(region).toMatchObject({ width: 480, height: 270, shareX: 0.5, shareY: 0.5 });
    expect([region.width, region.height]).toEqual(cloudTargetSize(960, 540));
    // A read may reach half a texel short of the part, where the stale texels beyond it begin.
    expect(region.maxU).toBeCloseTo(0.5 - 0.5 / 960, 9);
    expect(region.maxV).toBeCloseTo(0.5 - 0.5 / 540, 9);
    // Never more than the targets hold, and never none.
    cloudRegion(largest, { width: 4000, height: 3000 }, region);
    expect(region).toMatchObject({ width: 960, height: 540, shareX: 1, shareY: 1 });
    cloudRegion(largest, { width: 1, height: 1 }, region);
    expect(region).toMatchObject({ width: 1, height: 1 });
  });

  it("sends a ray through each texel and finds it again last frame (temporal reprojection), keeping history only without a cut", () => {
    // A left-handed perspective (Babylon's, column-major): 90° vertical, aspect 2.
    const f = 1, aspect = 2, near = 0.1, far = 1000;
    const proj = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (far - near), 1, 0, 0, (-near * far) / (far - near), 0];
    const yaw = (deg: number, tx = 0) => {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      // A view turned `deg` about Y (world to view), translated (translation must not matter).
      return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, tx, -5, 7, 1];
    };
    const view = new CloudView();
    expect(view.update(yaw(0), proj)).toBe(false); // first frame
    expect(view.update(yaw(5, 300), proj)).toBe(true);
    expect(view.update(yaw(60), proj)).toBe(false); // a cut
    expect(view.update(yaw(62), proj)).toBe(true);

    const rows = new Float32Array(32);
    matrixRows(view.inverse, rows, 0);
    matrixRows(view.previous, rows, 16);
    const kernel = CLOUD_KERNELS.resolve.source;
    const u: Record<string, KslValue> = {};
    for (let i = 0; i < 4; i++) {
      u[`cvInv${i}`] = Array.from(rows.subarray(i * 4, i * 4 + 4));
      u[`cvPrev${i}`] = Array.from(rows.subarray(16 + i * 4, 20 + i * 4));
    }
    const js = kernel.js({ uniforms: u, textures: { cloudCurrent: () => [0, 0, 0, 1], cloudHistory: () => [0, 0, 0, 1] } });
    // The centre ray looks along the view's forward axis (62° yaw).
    const d = vec(js.fn("cvRayDir")([0.5, 0.5]));
    expect(d[0]).toBeCloseTo(Math.sin((62 * Math.PI) / 180), 4);
    expect(d[1]).toBeCloseTo(0, 5);
    expect(d[2]).toBeCloseTo(Math.cos((62 * Math.PI) / 180), 4);
    // Last frame (60°) saw it right of centre, level: x = tan(2°) / tan(45°) / aspect in NDC.
    const ndcX = Math.tan((2 * Math.PI) / 180) / aspect;
    const prev = [0, 1, 2, 3].map((r) => (u[`cvPrev${r}`] as number[]).reduce((s, m, k) => s + m * [...d, 1][k]!, 0));
    expect(prev[0]! / prev[3]!).toBeCloseTo(ndcX, 4);
    expect(prev[1]! / prev[3]!).toBeCloseTo(0, 5);
  });

  it("blends the history it may use, clamped to the new march's neighbourhood", () => {
    const u: Record<string, KslValue> = {};
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const proj = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -0.1, 0];
    const view = new CloudView();
    view.update(id, proj);
    view.update(id, proj);
    const rows = new Float32Array(32);
    matrixRows(view.inverse, rows, 0);
    matrixRows(view.previous, rows, 16);
    for (let i = 0; i < 4; i++) {
      u[`cvInv${i}`] = Array.from(rows.subarray(i * 4, i * 4 + 4));
      u[`cvPrev${i}`] = Array.from(rows.subarray(16 + i * 4, 20 + i * 4));
    }
    const resolve = (history: number[], use: number) =>
      vec(CLOUD_KERNELS.resolve.source.js({ uniforms: { ...u, cvResolve: [0.25, use, 0.01, 0.01], cvRegion: [1, 1, 1, 1] }, textures: { cloudCurrent: () => [0.4, 0.4, 0.4, 0.5], cloudHistory: () => history } }).fn("cloudResolveKernel")([0.5, 0.5]));
    expect(resolve([0.4, 0.4, 0.4, 0.5], 1)).toEqual([0.4, 0.4, 0.4, 0.5].map((x) => expect.closeTo(x, 6)));
    expect(resolve([0, 0, 0, 1], 0)).toEqual([0.4, 0.4, 0.4, 0.5]); // no history
    // A history outside the (flat) neighbourhood is clamped to it.
    expect(resolve([0, 0, 0, 1], 1)[3]).toBeCloseTo(0.5, 6);
  });

  it("reads the march and the history inside the part of the targets each was written in (ADR 0821 gap 38)", () => {
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const proj = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -0.1, 0];
    const view = new CloudView();
    view.update(id, proj);
    view.update(id, proj);
    const rows = new Float32Array(32);
    matrixRows(view.inverse, rows, 0);
    matrixRows(view.previous, rows, 16);
    const u: Record<string, KslValue> = { cvResolve: [0.25, 1, 0.001, 0.002] };
    for (let i = 0; i < 4; i++) {
      u[`cvInv${i}`] = Array.from(rows.subarray(i * 4, i * 4 + 4));
      u[`cvPrev${i}`] = Array.from(rows.subarray(16 + i * 4, 20 + i * 4));
    }
    // This frame's march covers half of each target, last frame's history three quarters of it.
    u.cvRegion = [0.5, 0.5, 0.75, 0.75];
    const current: number[][] = [], history: number[][] = [];
    const pixel = [0.4, 0.4, 0.4, 0.5];
    const run = (at: number[]) => CLOUD_KERNELS.resolve.source.js({ uniforms: u, textures: { cloudCurrent: (uv: number[]) => (current.push(uv), pixel), cloudHistory: (uv: number[]) => (history.push(uv), pixel) } }).fn("cloudResolveKernel")(at);
    run([1, 1]); // the view's far corner
    for (const uv of current) {
      expect(uv[0]).toBeLessThanOrEqual(0.5 - 0.0005 + 1e-9);
      expect(uv[1]).toBeLessThanOrEqual(0.5 - 0.001 + 1e-9);
    }
    expect(history.length).toBeGreaterThan(0);
    for (const uv of history) {
      expect(uv[0]).toBeLessThanOrEqual(0.75);
      expect(uv[1]).toBeLessThanOrEqual(0.75);
    }
    current.length = history.length = 0;
    run([0, 0]); // the near corner stays inside the targets too
    for (const uv of [...current, ...history]) {
      expect(uv[0]).toBeGreaterThanOrEqual(0);
      expect(uv[1]).toBeGreaterThanOrEqual(0);
    }
  });

  it("eases the read-back shadow towards each sample", () => {
    const f = new CloudShadowFilter();
    expect(f.value).toBe(1);
    f.sample(0.2);
    const a = f.step(0.1);
    expect(a).toBeLessThan(1);
    expect(a).toBeGreaterThan(0.2);
    for (let i = 0; i < 100; i++) f.step(0.1);
    expect(f.value).toBeCloseTo(0.2, 3);
  });
});
