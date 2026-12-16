// ADR 0691 §2: skin's subsurface scattering. The renderer-neutral profile maths (Burley's normalised diffusion, the disk
// samples, the rotation, the profile table, the pre-integrated lookup), the subsurface pass's shader run as JavaScript
// (the KSL the GPU compiles), and the hook a skin material writes the diffuse target through, pinned to Babylon's PBR.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
import { SUBSURFACE_COMMON, SUBSURFACE_PASSES, SUBSURFACE_SAMPLERS, SUBSURFACE_UNIFORMS, subsurfacePass } from "../render/babylon/subsurfaceShaders";
import { SUBSURFACE_DEFINE, subsurfaceFragmentOutput } from "../render/babylon/subsurfaceOutput";
import {
  anonymousDiffusionProfile,
  bakePreintegratedSkin,
  burleyCdf,
  burleyDistances,
  burleyFilterRadius,
  burleyProfile,
  burleyRadius,
  diffusionProfileOf,
  iorF0,
  packDiffusionProfileRow,
  PREINTEGRATED_MAX_CURVATURE,
  preintegratedSkin,
  SUBSURFACE_ENERGY,
  SUBSURFACE_ID_BASE,
  SUBSURFACE_MASK_RANGE,
  SUBSURFACE_MAX_PROFILES,
  SUBSURFACE_PROFILE_ROW_FLOATS,
  SUBSURFACE_SAMPLES,
  SubsurfaceProfileTable,
  subsurfaceRotation,
  subsurfaceSampleCount,
  type SubsurfaceProfile,
} from "../render/subsurface";
import type { PbrLanguage } from "../render/babylon/pbrInjection";
import { builtinDiffusionProfile, WAX_DIFFUSION_PROFILE } from "../scene/diffusionProfile";
import { srgbToLinear } from "../core/colorSpace";
import { nullEngine, shaderText } from "./pbrShaderSource";

type V = number[];

/** ADR 0691's default skin: `#d1593a` (linear) and 3 mm. */
const SKIN: SubsurfaceProfile = { color: [0.637, 0.1, 0.0423], radius: 3 };

describe("Burley's normalised diffusion (ADR 0691 §2)", () => {
  it("integrates to 1 over the plane: the CDF's slope is 2πr R(r), from 0 at the centre towards 1", () => {
    for (const d of [0.5, 1, 3]) {
      expect(burleyCdf(0, d)).toBe(0);
      expect(burleyCdf(1000 * d, d)).toBeCloseTo(1, 9);
      for (const r of [0.1 * d, d, 4 * d]) {
        const h = 1e-5 * d;
        expect((burleyCdf(r + h, d) - burleyCdf(r - h, d)) / (2 * h)).toBeCloseTo(2 * Math.PI * r * burleyProfile(r, d), 6);
      }
      // A midpoint sum of 2πr R(r) out to 40 d.
      let sum = 0;
      const steps = 200000;
      const dr = (40 * d) / steps;
      for (let k = 0; k < steps; k++) {
        const r = (k + 0.5) * dr;
        sum += 2 * Math.PI * r * burleyProfile(r, d) * dr;
      }
      expect(sum).toBeCloseTo(1, 4);
    }
  });

  it("falls with distance and scales with the shape distance", () => {
    expect(burleyProfile(1, 1)).toBeGreaterThan(burleyProfile(2, 1));
    expect(burleyProfile(2, 2)).toBeCloseTo(burleyProfile(1, 1) / 4, 12); // R_d(r) = R_1(r/d)/d²
    expect(burleyCdf(3, 3)).toBeCloseTo(burleyCdf(1, 1), 12);
  });

  it("inverts the CDF, in proportion to the shape distance", () => {
    for (const u of [0.001, 0.1, 0.5, 0.9, 0.997]) {
      expect(burleyCdf(burleyRadius(u, 1), 1)).toBeCloseTo(u, 9);
      expect(burleyRadius(u, 2.5)).toBeCloseTo(2.5 * burleyRadius(u, 1), 9);
    }
    expect(burleyRadius(0, 1)).toBe(0);
  });

  it("reaches the filter radius at 99.7% of the energy", () => {
    expect(burleyCdf(burleyFilterRadius(1), 1)).toBeCloseTo(SUBSURFACE_ENERGY, 9);
    expect(burleyFilterRadius(3)).toBeCloseTo(3 * burleyFilterRadius(1), 9);
    expect(burleyFilterRadius(1)).toBeGreaterThan(15); // the e^(-r/3d) tail: about 16.6 d
    expect(burleyFilterRadius(1)).toBeLessThan(18);
  });

  it("gives each channel radius × colour (mm), red widest for skin, never zero", () => {
    const d = [0, 0, 0];
    const widest = burleyDistances(SKIN, d);
    expect(d[0]).toBeCloseTo(1.911, 6);
    expect(d[1]).toBeCloseTo(0.3, 6);
    expect(d[2]).toBeCloseTo(0.1269, 6);
    expect(widest).toBe(d[0]);
    burleyDistances({ color: [0, 1, Number.NaN], radius: 2 }, d);
    expect(d[0]).toBeGreaterThan(0);
    expect(d[1]).toBe(2);
    expect(d[2]).toBeGreaterThan(0);
  });
});

describe("the subsurface pass's disk samples and rotation (ADR 0691 §2)", () => {
  // ADR 0785 §5.3: the shader draws each pixel's radii itself, for however many samples it takes.
  const radius = SUBSURFACE_COMMON.js().fn("mycoSssRadius") as (u: number) => number;

  it("invert the CDF in closed form: each radius holds its share of the energy, as Newton's inverse says", () => {
    for (const u of [0, 1e-4, 0.01, 0.25, 0.5, 0.75, 0.9, 0.99, 0.997, 0.9999]) {
      expect(radius(u)).toBeCloseTo(burleyRadius(u, 1), 5);
      expect(burleyCdf(radius(u), 1)).toBeCloseTo(u, 6);
    }
  });

  it("stratify the widest profile's energy, one equal share a sample, for every count", () => {
    for (const n of [1, 2, 5, 11, 21, 32]) {
      let prev = -1;
      for (let i = 0; i < n; i++) {
        const r = radius((i + 0.5) / n);
        expect(burleyCdf(r, 1)).toBeCloseTo((i + 0.5) / n, 6);
        expect(r).toBeGreaterThan(prev);
        prev = r;
      }
    }
  });

  it("weigh each channel so its samples average its whole profile's energy (1), the widest exactly 1 each", () => {
    const weight = SUBSURFACE_COMMON.js().fn("mycoSssWeight");
    const d = [0, 0, 0];
    const dm = burleyDistances(SKIN, d);
    for (const n of [21, 32]) {
      const mean = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        const rp = radius((i + 0.5) / n) * dm;
        const w = weight(rp, rp, d, dm) as V;
        expect(w[0]).toBeCloseTo(1, 5);
        for (let c = 0; c < 3; c++) mean[c] += w[c]! / n;
        // The shader's weight is the profile over the density the sample was drawn with.
        expect(w[1]).toBeCloseTo(burleyProfile(rp, d[1]!) / burleyProfile(rp, dm), 3);
      }
      expect(mean[0]).toBeCloseTo(1, 5);
      expect(mean[1]).toBeGreaterThan(0.85);
      expect(mean[1]).toBeLessThan(1.15);
      expect(mean[2]).toBeGreaterThan(0.75);
      expect(mean[2]).toBeLessThan(1.25);
    }
  });

  it("weigh a sample across a depth difference by the profile at its true distance", () => {
    const weight = SUBSURFACE_COMMON.js().fn("mycoSssWeight");
    const d = [2, 1, 0.5];
    const flat = weight(1, 1, d, 2) as V;
    const step = weight(Math.hypot(1, 3), 1, d, 2) as V;
    const far = weight(Math.hypot(1, 100), 1, d, 2) as V;
    for (let c = 0; c < 3; c++) {
      expect(step[c]).toBeLessThan(flat[c]!);
      expect(far[c]).toBeLessThan(1e-9);
    }
  });

  it("turn the disk to a new angle in [0, 2π) each frame, the same for the same frame", () => {
    const seen = new Set<number>();
    for (let f = 0; f < 64; f++) {
      const a = subsurfaceRotation(f);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThan(2 * Math.PI);
      seen.add(Math.round(a * 1e6));
    }
    expect(seen.size).toBe(64);
    expect(subsurfaceRotation(7)).toBe(subsurfaceRotation(7));
    expect(subsurfaceRotation(-1)).toBeGreaterThanOrEqual(0);
  });
});

describe("the frame's profile table (ADR 0691 §2, ADR 0785 §5.3)", () => {
  const profile = (r: number) => anonymousDiffusionProfile({ color: [1, 0.5, 0.25], radius: r });
  const R = SUBSURFACE_PROFILE_ROW_FLOATS;

  it("shares an id between equal profiles and lays each out as its row: shape distances (mm) and filter radius first", () => {
    const table = new SubsurfaceProfileTable(() => {});
    expect(table.add(anonymousDiffusionProfile(SKIN))).toBe(0);
    expect(table.add(profile(1))).toBe(1);
    expect(table.add(anonymousDiffusionProfile({ color: [...SKIN.color], radius: 3 }))).toBe(0);
    expect(table.count).toBe(2);
    expect(Array.from(table.data.slice(R, R + 3))).toEqual([1, 0.5, 0.25]);
    expect(table.data[R + 3]).toBeCloseTo(burleyFilterRadius(1), 5);
    expect(table.data[0]).toBeCloseTo(1.911, 5);
    const row = new Float32Array(R);
    packDiffusionProfileRow(profile(1), row, 0);
    expect(Array.from(table.data.slice(R, 2 * R))).toEqual(Array.from(row));
    expect(Array.from(table.data.slice(2 * R))).toEqual(new Array(SUBSURFACE_MAX_PROFILES * R - 2 * R).fill(0));
    expect(table.data.length).toBe(16 * 16);
  });

  it("gives profiles with equal distances but another border, texturing or transmission their own ids", () => {
    const table = new SubsurfaceProfileTable(() => {});
    const base = profile(2);
    expect(table.add(base)).toBe(0);
    expect(table.add({ ...base, borderColor: [1, 1, 1] })).toBe(1);
    expect(table.add({ ...base, texturingMode: "prePostScatter" })).toBe(2);
    expect(table.add({ ...base, transmission: "thin" })).toBe(3);
    expect(table.add({ ...base, diffuseShadingPower: 2 })).toBe(4);
    expect(table.add({ ...base })).toBe(0);
    expect(table.data[2 * R + 7]).toBe(1); // prePostScatter
    expect(table.data[3 * R + 11]).toBe(1); // thin
  });

  it("holds SUBSURFACE_MAX_PROFILES (16), then gives the nearest one's id with a warning, once", () => {
    expect(SUBSURFACE_MAX_PROFILES).toBe(16);
    const warn = vi.fn();
    const table = new SubsurfaceProfileTable(warn);
    for (let k = 0; k < SUBSURFACE_MAX_PROFILES; k++) expect(table.add(profile(k + 1))).toBe(k);
    expect(table.add(profile(3.1))).toBe(2);
    expect(table.add(profile(7.8))).toBe(7);
    expect(table.add(profile(15.9))).toBe(15);
    expect(table.count).toBe(SUBSURFACE_MAX_PROFILES);
    expect(warn).toHaveBeenCalledTimes(3); // the warner keeps it to once per key
    expect(warn.mock.calls[0]![0]).toBe(warn.mock.calls[1]![0]);
    expect(warn.mock.calls[0]![1]).toContain("more than 16 distinct diffusion profiles");
  });

  it("counts changes, and starts again when cleared", () => {
    const table = new SubsurfaceProfileTable(() => {});
    const v0 = table.version;
    table.add(anonymousDiffusionProfile(SKIN));
    const v1 = table.version;
    table.add(anonymousDiffusionProfile(SKIN));
    expect(v1).toBe(v0 + 1);
    expect(table.version).toBe(v1);
    table.clear();
    expect(table.version).toBe(v1 + 1);
    expect(table.count).toBe(0);
    expect(table.add(profile(2))).toBe(0);
  });
});

describe("diffusion profile rows and adaptive sampling (ADR 0785 §5.3)", () => {
  it("anonymousDiffusionProfile keeps a skin material's inline colour and radius, with skin's defaults for the rest", () => {
    const p = anonymousDiffusionProfile(SKIN);
    expect(p).toEqual({
      color: SKIN.color,
      multiplier: 3,
      worldScale: 1,
      texturingMode: "postScatter",
      diffuseShadingPower: 1,
      borderColor: [0, 0, 0],
      transmission: "thick",
      transmissionTint: [1, 1, 1],
      thicknessRange: [0.2, 5],
    });
    // Its distances are the ones ADR 0691's table lays out, so a skin material without a profile renders as before.
    const row = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);
    const d = [0, 0, 0];
    const widest = burleyDistances(SKIN, d);
    expect(packDiffusionProfileRow(p, row, 0)).toBeCloseTo(widest, 6);
    for (let c = 0; c < 3; c++) expect(row[c]).toBeCloseTo(d[c], 6);
  });

  it("packs a row as the layout says: distances × multiplier ÷ world scale and the filter radius; border and texturing; tint and transmission; thickness and power", () => {
    const base = { color: [1, 0.5, 0.25] as const, multiplier: 2, worldScale: 0.5, diffuseShadingPower: 1.5, borderColor: [0.1, 0.2, 0.3] as const, transmissionTint: [0.9, 0.8, 0.7] as const, thicknessRange: [0.4, 6] as const };
    const out = new Float32Array(3 * SUBSURFACE_PROFILE_ROW_FLOATS).fill(-1);
    const modes = [
      ["postScatter", "none", 0, 0],
      ["prePostScatter", "thin", 1, 1],
      ["postScatter", "thick", 0, 2],
    ] as const;
    modes.forEach(([texturingMode, transmission], i) => {
      const widest = packDiffusionProfileRow({ ...base, texturingMode, transmission }, out, i * SUBSURFACE_PROFILE_ROW_FLOATS);
      expect(widest).toBeCloseTo(4, 6); // 2 mm × 1 ÷ 0.5
    });
    modes.forEach(([, , texturing, transmission], i) => {
      const row = Array.from(out.subarray(i * SUBSURFACE_PROFILE_ROW_FLOATS, (i + 1) * SUBSURFACE_PROFILE_ROW_FLOATS));
      const expected = [4, 2, 1, burleyFilterRadius(4), 0.1, 0.2, 0.3, texturing, 0.9, 0.8, 0.7, transmission, 0.4, 6, 1.5, 0];
      row.forEach((v, k) => expect(v).toBeCloseTo(expected[k]!, 5));
    });
    // A black channel still gets the shortest distance (never zero); the row is written only where asked.
    const one = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS + 2).fill(-1);
    packDiffusionProfileRow({ ...base, color: [1, 0, 0], texturingMode: "postScatter", transmission: "none" }, one, 1);
    expect(one[0]).toBe(-1);
    expect(one[SUBSURFACE_PROFILE_ROW_FLOATS + 1]).toBe(-1);
    expect(one[2]).toBeGreaterThan(0);
  });

  it("subsurfaceSampleCount: none under one pixel; grows with the radius's area (a sample per four pixels); never past the tier's ceiling", () => {
    expect(subsurfaceSampleCount(0, 32)).toBe(0);
    expect(subsurfaceSampleCount(0.99, 32)).toBe(0);
    expect(subsurfaceSampleCount(1, 32)).toBe(1);
    expect(subsurfaceSampleCount(4, 32)).toBe(12); // π·16 / 4
    expect(subsurfaceSampleCount(4, SUBSURFACE_SAMPLES.low)).toBe(11);
    expect(subsurfaceSampleCount(1000, SUBSURFACE_SAMPLES.medium)).toBe(21);
    expect(subsurfaceSampleCount(1000, SUBSURFACE_SAMPLES.high)).toBe(32);
    expect(subsurfaceSampleCount(50, SUBSURFACE_SAMPLES.off)).toBe(0);
    let last = 0;
    for (let r = 0; r < 20; r += 0.25) {
      const n = subsurfaceSampleCount(r, SUBSURFACE_SAMPLES.high);
      expect(n).toBeGreaterThanOrEqual(last);
      expect(Number.isInteger(n)).toBe(true);
      last = n;
    }
  });

  it("the shader counts a pixel's samples as subsurfaceSampleCount does, for every tier's ceiling", () => {
    const count = SUBSURFACE_COMMON.js().fn("mycoSssCount") as (r: number, c: number) => number;
    for (const ceiling of [SUBSURFACE_SAMPLES.low, SUBSURFACE_SAMPLES.medium, SUBSURFACE_SAMPLES.high]) {
      for (let r = 0; r < 12; r += 0.125) expect(count(r, ceiling)).toBe(subsurfaceSampleCount(r, ceiling));
    }
  });

  it("diffusionProfileOf makes an asset's colours linear; iorF0 is Schlick's F0 (0.04 at 1.5, about 0.028 at skin's 1.4)", () => {
    const wax = diffusionProfileOf(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!);
    expect(wax.texturingMode).toBe("prePostScatter");
    expect(wax.multiplier).toBe(8);
    expect(wax.color[0]).toBeCloseTo(srgbToLinear(0xf0 / 255), 6);
    expect(wax.transmissionTint[2]).toBeCloseTo(srgbToLinear(0xa0 / 255), 6);
    expect(wax.thicknessRange).toEqual([1, 20]);
    expect(iorF0(1.5)).toBeCloseTo(0.04, 9);
    expect(iorF0(1.4)).toBeCloseTo(0.02778, 5);
    expect(iorF0(1)).toBe(0);
    expect(iorF0(Number.NaN)).toBeCloseTo(0.04, 9);
  });
});

describe("pre-integrated skin (ADR 0691 §2, the tier without the pass)", () => {
  const d = [0, 0, 0];
  burleyDistances(SKIN, d);

  it("is plain N·L on a flat surface", () => {
    for (const ndl of [-0.5, 0, 0.3, 1]) expect(preintegratedSkin(ndl, 0, d[0]!)).toBeCloseTo(Math.max(ndl, 0), 12);
  });

  it("rises with N·L at every curvature, and stays within 0 and 1", () => {
    for (const k of [0.05, 0.2, PREINTEGRATED_MAX_CURVATURE]) {
      for (const c of d) {
        let prev = -1;
        for (let x = -1; x <= 1.0001; x += 0.05) {
          const v = preintegratedSkin(x, k, c);
          expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
          prev = v;
        }
      }
    }
  });

  it("wraps light past the terminator, further on tighter curves and for wider channels (red over blue)", () => {
    const past = -0.2;
    expect(preintegratedSkin(past, 0.05, d[0]!)).toBeGreaterThan(0);
    expect(preintegratedSkin(past, 0.4, d[0]!)).toBeGreaterThan(preintegratedSkin(past, 0.05, d[0]!));
    expect(preintegratedSkin(past, 0.4, d[0]!)).toBeGreaterThan(preintegratedSkin(past, 0.4, d[1]!));
    expect(preintegratedSkin(past, 0.4, d[1]!)).toBeGreaterThan(preintegratedSkin(past, 0.4, d[2]!));
  });

  it("bakes N·L across and curvature down, alpha 1", () => {
    const w = 16;
    const h = 8;
    const out = new Float32Array(w * h * 4);
    bakePreintegratedSkin(SKIN, w, h, out);
    const at = (x: number, y: number) => Array.from(out.slice(4 * (y * w + x), 4 * (y * w + x) + 4));
    expect(at(w - 1, 0)[3]).toBe(1);
    expect(at(w - 1, 0)[0]).toBeCloseTo(preintegratedSkin((w - 0.5) / w * 2 - 1, (0.5 / h) * PREINTEGRATED_MAX_CURVATURE, d[0]!), 6);
    expect(at(0, h - 1)[0]).toBeGreaterThan(at(0, 0)[0]!); // the darkest column wraps more on the tightest row
  });
});

describe("the subsurface pass's shader (ADR 0691 §2, ADR 0785 §5.3)", () => {
  const n = 32;
  const table = new SubsurfaceProfileTable(() => {});
  const id = table.add(anonymousDiffusionProfile(SKIN));
  /** The same distances with a white border (1), and with `prePostScatter` texturing (2). */
  const whiteBorder = table.add({ ...anonymousDiffusionProfile(SKIN), borderColor: [1, 1, 1] });
  const prePost = table.add({ ...anonymousDiffusionProfile(SKIN), texturingMode: "prePostScatter" });
  const rows = SUBSURFACE_PROFILE_ROW_FLOATS / 4;
  const profiles = Array.from({ length: SUBSURFACE_MAX_PROFILES * rows }, (_, k) => Array.from(table.data.slice(4 * k, 4 * k + 4)));
  /** The internal viewport at full scale (ADR 0780 §2.2): the whole target. */
  const FULL: Record<string, V> = { mycoViewport: [1, 1, 1, 1], mycoViewportTexel: [1e-6, 1e-6, 1e6, 1e6] };
  const GREY = () => [0.5, 0.5, 0.5, 1];
  /** The pass at `uv` over a scene 1 m away (or `z`), a 90° view (P00 = P11 = 1), 1024 texels square. */
  const run = (diffuse: (uv: V) => V, depth: (uv: V) => V = () => [1, 0, 0, 1], uv: V = [0.5, 0.5], view: Record<string, V> = FULL, o: { samples?: number; albedo?: (uv: V) => V } = {}) =>
    subsurfacePass(o.samples ?? n)
      .source.js({
        uniforms: { sssProj: [1, 1, 0, 0.001], sssFrame: [1, 0, 1024, 1024], sssProfiles: profiles, ...view },
        textures: { sssDiffuse: diffuse, sssDepth: depth, sssAlbedo: o.albedo ?? GREY },
      })
      .fn("mycoSubsurface")(uv) as V;
  const skin = SUBSURFACE_ID_BASE + id;

  it("reads the profile id from the diffuse target's alpha: Babylon's 0 and 1 aren't skin", () => {
    const decode = SUBSURFACE_COMMON.js().fn("mycoSssProfileId");
    expect([decode(0), decode(1), decode(SUBSURFACE_ID_BASE), decode(SUBSURFACE_ID_BASE + 0.4), decode(SUBSURFACE_ID_BASE + 7), decode(99)]).toEqual([-1, -1, 0, 0, 7, SUBSURFACE_MAX_PROFILES - 1]);
  });

  it("adds nothing off skin, nor where skin's diffuse light is even", () => {
    expect(run(() => [1, 1, 1, 1])).toEqual([0, 0, 0, 0]);
    const even = run(() => [0.4, 0.3, 0.2, skin]);
    for (let c = 0; c < 4; c++) expect(Math.abs(even[c]!)).toBeLessThan(1e-9);
  });

  it("carries light across an edge in the diffuse light, red furthest, times albedo", () => {
    const edge = (uv: V): V => (uv[0]! < 0.5 ? [1, 1, 1, skin] : [0, 0, 0, skin]);
    const dark = run(edge, undefined, [0.5005, 0.5]); // 1 mm into the dark side (0.0005 UV per mm at 1 m)
    const lit = run(edge, undefined, [0.4995, 0.5]);
    expect(dark[0]).toBeGreaterThan(0);
    expect(dark[0]).toBeGreaterThan(dark[2]!);
    expect(lit[0]).toBeLessThan(0);
    expect(dark[0]).toBeLessThanOrEqual(0.5); // at most the albedo's worth
    expect(dark[3]).toBe(0);
  });

  it("carries nothing across a depth jump, nor from surfaces that aren't skin", () => {
    const edge = (uv: V): V => (uv[0]! < 0.5 ? [1, 1, 1, skin] : [0, 0, 0, skin]);
    const behind = (uv: V): V => [uv[0]! < 0.5 ? 1.5 : 1, 0, 0, 1]; // the bright side half a metre further away
    const dark = run(edge, behind, [0.5005, 0.5]);
    for (let c = 0; c < 3; c++) expect(Math.abs(dark[c]!)).toBeLessThan(1e-6);
    const notSkin = run((uv) => (uv[0]! < 0.5 ? [1, 1, 1, 1] : [0, 0, 0, skin]), undefined, [0.5005, 0.5]);
    for (let c = 0; c < 3; c++) expect(Math.abs(notSkin[c]!)).toBeLessThan(1e-9);
  });

  // ADR 0780 §2.2: at half scale the pass draws the bottom-left half of each axis of a 2048-texel target and reads it there.
  const HALF: Record<string, V> = { mycoViewport: [0.5, 0.5, 1, 1], mycoViewportTexel: [1 / 2048, 1 / 2048, 2048, 2048] };

  it("below the max scale, blurs the same picture in this frame's sub-rectangle", () => {
    const edge = (uv: V): V => (uv[0]! < 0.5 ? [1, 1, 1, skin] : [0, 0, 0, skin]);
    const halfEdge = (uv: V): V => (uv[0]! < 0.25 ? [1, 1, 1, skin] : [0, 0, 0, skin]); // the same edge, in the sub-rectangle
    const full = run(edge, undefined, [0.5005, 0.5]);
    const half = run(halfEdge, undefined, [0.5005, 0.5], HALF);
    for (let c = 0; c < 4; c++) expect(half[c]!).toBeCloseTo(full[c]!, 9);
  });

  it("below the max scale, never reads past the sub-rectangle", () => {
    const read: V[] = [];
    // Skin lit evenly inside the sub-rectangle; beyond it, stale texels of a brighter frame.
    const diffuse = (uv: V): V => (read.push(uv), uv[0]! > 0.5 || uv[1]! > 0.5 ? [9, 9, 9, skin] : [0.4, 0.4, 0.4, skin]);
    const out = run(diffuse, undefined, [0.9995, 0.9995], HALF);
    for (let c = 0; c < 3; c++) expect(Math.abs(out[c]!)).toBeLessThan(1e-9);
    for (const [x, y] of read) {
      expect(x).toBeLessThanOrEqual(0.5 - 0.5 / 2048 + 1e-12);
      expect(y).toBeLessThanOrEqual(0.5 - 0.5 / 2048 + 1e-12);
    }
  });

  it("registers a variant per sample count in WGSL and GLSL, declaring its uniforms and textures", () => {
    expect([...SUBSURFACE_PASSES.keys()].sort((a, b) => a - b)).toEqual([11, 21, 32]);
    expect(subsurfacePass(21).samples).toBe(21);
    expect(subsurfacePass(12).samples).toBe(21);
    expect(subsurfacePass(64).samples).toBe(32);
    for (const pass of SUBSURFACE_PASSES.values()) {
      const wgsl = ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`]!;
      const glsl = ShaderStore.ShadersStore[`${pass.name}PixelShader`]!;
      expect(wgsl).toContain(`fragmentOutputs.color = ${pass.entry}(input.vUV);`);
      expect(glsl).toContain(`gl_FragColor = ${pass.entry}(vUV);`);
      expect(wgsl).toContain(`i < ${pass.samples}`);
      for (const u of ["sssProj", "sssFrame"]) {
        expect(wgsl).toContain(`uniform ${u}: vec4f;`);
        expect(glsl).toContain(`uniform vec4 ${u};`);
      }
      expect(wgsl).not.toContain("sssSamples");
      expect(wgsl).toContain(`uniform sssProfiles: array<vec4f, 64>;`);
      expect(glsl).toContain(`uniform vec4 sssProfiles[64];`);
      for (const s of SUBSURFACE_SAMPLERS) {
        expect(wgsl).toContain(`var ${s}: texture_2d<f32>;`);
        expect(glsl).toContain(`uniform sampler2D ${s};`);
      }
      expect(wgsl).not.toMatch(/\b(VAR|FN|UNI|KTEX|KV[234]|KF)\b/);
      expect(glsl).not.toMatch(/\b(VAR|FN|UNI|KTEX|KV[234]|KF)\b/);
    }
    expect(SUBSURFACE_UNIFORMS).toEqual(["sssProj", "sssFrame", "sssProfiles", "mycoViewport", "mycoViewportTexel"]);
  });

  // --- ADR 0785 §5.3 ---------------------------------------------------------------------------------------------

  it("reads the subsurface mask from the alpha's fraction: 1 at the whole number (skin), down to 0 at the range's end", () => {
    const decode = SUBSURFACE_COMMON.js().fn("mycoSssProfileId");
    const mask = SUBSURFACE_COMMON.js().fn("mycoSssMask");
    for (const k of [0, 5, 15]) {
      for (const m of [1, 0.5, 0]) {
        const a = SUBSURFACE_ID_BASE + k + SUBSURFACE_MASK_RANGE * (1 - m);
        expect(decode(a)).toBe(k);
        expect(mask(a, k)).toBeCloseTo(m, 6);
      }
    }
  });

  it("scales its blur by the mask: half at 0.5, none at 0", () => {
    const at = (m: number) => {
      const a = skin + SUBSURFACE_MASK_RANGE * (1 - m);
      return run((uv) => (uv[0]! < 0.5 ? [1, 1, 1, a] : [0, 0, 0, a]), undefined, [0.5005, 0.5]);
    };
    const full = at(1);
    expect(full[0]).toBeGreaterThan(0.01);
    expect(at(0.5)[0]).toBeCloseTo(full[0]! / 2, 6);
    expect(at(0)[0]).toBe(0);
  });

  it("takes Golubev's count: as many samples as the projected radius needs, the tier's at most, none under a pixel", () => {
    const reads = (z: number, samples: number) => {
      let k = 0;
      const out = run((uv) => (k++, uv[0]! < 0.5 ? [1, 1, 1, skin] : [0, 0, 0, skin]), () => [z, 0, 0, 1], [0.5 + 0.0005 / z, 0.5], FULL, { samples });
      return { k, out };
    };
    // The skin profile's filter radius is about 32 mm: at 1 m, 16 pixels (every tier's ceiling); at 10 m, 1.6 pixels
    // (two samples); at 40 m, under a pixel (no blur: the centre read alone, nothing added).
    for (const samples of [SUBSURFACE_SAMPLES.low, SUBSURFACE_SAMPLES.medium, SUBSURFACE_SAMPLES.high]) {
      expect(reads(1, samples).k).toBe(1 + samples);
      expect(reads(10, samples).k).toBe(1 + 2);
      const far = reads(40, samples);
      expect(far.k).toBe(1);
      expect(far.out).toEqual([0, 0, 0, 0]);
    }
    const near = reads(1, 11).out;
    expect(near[0]).toBeGreaterThan(0);
  });

  it("borders: a black border drops samples on another profile; white counts them as the centre's own light, never brighter", () => {
    // The centre is dark on its own profile; its own profile is lit to the left, another surface lies to the right.
    const scene = (own: number) => (uv: V): V => (uv[0]! < 0.4995 ? [1, 1, 1, own] : uv[0]! > 0.5005 ? [9, 9, 9, 1] : [0, 0, 0, own]);
    const black = run(scene(skin), undefined, [0.5, 0.5]);
    const white = run(scene(SUBSURFACE_ID_BASE + whiteBorder), undefined, [0.5, 0.5]);
    expect(black[0]).toBeGreaterThan(0);
    expect(white[0]).toBeGreaterThan(0);
    expect(white[0]).toBeLessThan(black[0]!); // the other side holds the centre's (dark) light, not its own bright one
    // A cheek against a bright sleeve: the sleeve never brightens it, whichever the border.
    const sleeve = (own: number) => (uv: V): V => (uv[0]! > 0.5005 ? [9, 9, 9, 1] : [0.2, 0.2, 0.2, own]);
    for (const own of [skin, SUBSURFACE_ID_BASE + whiteBorder]) {
      const out = run(sleeve(own), undefined, [0.5, 0.5]);
      for (let c = 0; c < 3; c++) expect(Math.abs(out[c]!)).toBeLessThan(1e-9);
    }
    // Another subsurface profile's pixels count as another profile too (the eye's sclera beside the face).
    const other = run((uv) => (uv[0]! < 0.4995 ? [1, 1, 1, skin] : uv[0]! > 0.5005 ? [9, 9, 9, SUBSURFACE_ID_BASE + prePost] : [0, 0, 0, skin]), undefined, [0.5, 0.5]);
    for (let c = 0; c < 3; c++) expect(other[c]).toBeCloseTo(black[c]!, 9);
  });

  it("applies the texturing mode at the composite: postScatter × albedo, prePostScatter × √albedo", () => {
    const albedo = () => [0.25, 0.25, 0.25, 1];
    const edge = (a: number) => (uv: V): V => (uv[0]! < 0.5 ? [1, 1, 1, a] : [0, 0, 0, a]);
    const post = run(edge(skin), undefined, [0.5005, 0.5], FULL, { albedo });
    const pre = run(edge(SUBSURFACE_ID_BASE + prePost), undefined, [0.5005, 0.5], FULL, { albedo });
    expect(post[0]).toBeGreaterThan(0);
    for (let c = 0; c < 3; c++) expect(pre[c]).toBeCloseTo(post[c]! * 2, 9); // √0.25 / 0.25
  });
});

/** A stand-in skin plugin: sets the define and writes the diffuse target through the hook, as `skinMaterial.ts` will. */
class SkinOutputPlugin extends MaterialPluginBase {
  constructor(material: PBRMaterial) {
    const defines = new MaterialDefines();
    (defines as unknown as Record<string, boolean>)[SUBSURFACE_DEFINE] = false;
    super(material, "SkinOutputTest", 200, defines);
    this._enable(true);
  }
  override prepareDefines(defines: MaterialDefines): void {
    (defines as unknown as Record<string, boolean>)[SUBSURFACE_DEFINE] = true;
  }
  override getCustomCode(shaderType: string, language?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = language === ShaderLanguage.WGSL;
    return { CUSTOM_FRAGMENT_MAIN_END: subsurfaceFragmentOutput(wgsl ? "wgsl" : "glsl", wgsl ? "vec3f(0.25)" : "vec3(0.25)", "3.0") };
  }
  override getClassName(): string {
    return "SkinOutputPlugin";
  }
  override isCompatible(): boolean {
    return true;
  }
}

describe("the hook a skin material writes the diffuse target through (ADR 0691 §2)", () => {
  /** A PBR material's shader under a render pass configured as the opaque pass with a diffuse target configures it. */
  async function underDiffusePass(language: PbrLanguage) {
    const engine = nullEngine(language);
    const scene = new Scene(engine);
    const id = engine.createRenderPassId("diffuse test");
    const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
    configuration.defines["PREPASS_COLOR_INDEX"] = 0;
    configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
    MaterialHelperGeometryRendering._PrepareConfiguration(id, [0, 1], [0]);
    const material = new PBRMaterial("skin", scene);
    new SkinOutputPlugin(material);
    const previous = engine.currentRenderPassId;
    engine.currentRenderPassId = id;
    try {
      return await shaderText(material);
    } finally {
      engine.currentRenderPassId = previous;
      MaterialHelperGeometryRendering.DeleteConfiguration(id);
      scene.dispose();
      engine.dispose();
    }
  }

  it("compiles PBR with its lit colour to the image and the skin's diffuse after Babylon's irradiance (GLSL)", async () => {
    const text = await underDiffusePass("glsl");
    for (const define of ["#define PREPASS", "#define PREPASS_COLOR_INDEX 0", "#define PREPASS_IRRADIANCE_INDEX 1", "#define SCENE_MRT_COUNT 2", `#define ${SUBSURFACE_DEFINE}`]) expect(text.defines).toContain(define);
    const babylon = text.fragment.indexOf("WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX");
    const skin = text.fragment.indexOf("WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((vec3(0.25)), 2.0 + (3.0)));");
    expect(babylon).toBeGreaterThan(0);
    expect(skin).toBeGreaterThan(babylon);
  });

  it("writes the same output last in WGSL, by the index Babylon gives it", async () => {
    const text = await underDiffusePass("wgsl");
    expect(text.defines).toContain("#define PREPASS_IRRADIANCE_INDEX 1");
    const babylon = text.fragment.lastIndexOf("fragmentOutputs.fragData{X}");
    const copy = Math.max(babylon, text.fragment.lastIndexOf("fragmentOutputs.fragData1=fragData[1]"));
    const skin = text.fragment.indexOf("#if PREPASS_IRRADIANCE_INDEX==1\nfragmentOutputs.fragData1 = vec4f((vec3f(0.25)), 2.0 + (3.0));");
    expect(copy).toBeGreaterThan(0);
    expect(skin).toBeGreaterThan(copy);
  });
});
