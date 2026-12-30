// ADR 0672: fog volumes. The optical-depth maths is checked by running the shader source the custom-shader
// hook hands out (`heightFogShader`, KSL, whose WGSL and GLSL outputs the material plugin and the kernel
// particle draws compile, ADR 0250) as JavaScript; the selection rule and the unit-sphere matrix through
// `render/fogVolumes.ts`, which the fog feature calls.
import { describe, expect, it } from "vitest";
import { Mat4 } from "../core/math";
import { FOG_VOLUME_MAX, FOG_VOLUME_MAX_LOW, fogVolumeLimit, fogVolumeShape, selectFogVolumes } from "../render/fogVolumes";
import { FOG_VOLUME_VEC4S } from "../render/fog/analyticFog";
import { heightFogShader } from "../render/babylon/heightFog";

interface Vol {
  /** World matrix (column-major) of the node. */
  world: number[];
  radius: number;
  density: number;
  falloff: number;
  color: [number, number, number];
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): number[] => [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, x, y, z, 1];

/** The hook's code as JavaScript, with the volumes packed as the renderer packs them. */
function hook(vols: Vol[], defines = ["MYCO_FOG_VOLUMES"], heightFog = [0, 0, 1, 1]) {
  const data: number[][] = Array.from({ length: FOG_VOLUME_MAX * FOG_VOLUME_VEC4S }, () => [0, 0, 0, 0]);
  vols.forEach((v, i) => {
    const rows = new Array<number>(12);
    expect(fogVolumeShape(v.world, 0, v.radius, rows, 0)).not.toBeNull();
    const b = i * FOG_VOLUME_VEC4S;
    data[b] = rows.slice(0, 4);
    data[b + 1] = rows.slice(4, 8);
    data[b + 2] = rows.slice(8, 12);
    data[b + 3] = [...v.color, v.density];
    data[b + 4] = [v.falloff, 0, 0, 0];
  });
  return heightFogShader().source.js({
    defines,
    uniforms: { mycoFogVolumeInfo: [vols.length, 0, 0, 0], mycoFogVolumes: data, mycoHeightFog: heightFog, mycoHeightFogColor: [1, 1, 1, 1], mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0] },
  });
}

const volumesAt = (vols: Vol[], p: number[], eye: number[]) => hook(vols).fn("mycoFogVolumesAt")(p, eye) as number[];
const vol = (o: Partial<Vol> = {}): Vol => ({ world: IDENTITY, radius: 1, density: 1, falloff: 0, color: [1, 1, 1], ...o });

/** Optical depth of `v` along eye→p by numeric integration (midpoint rule) in world space. */
function numericDepth(v: Vol, p: number[], eye: number[], steps = 20000): number {
  const inv = new Float64Array(16);
  const m = Float64Array.from(v.world);
  for (let i = 0; i < 12; i++) if (i % 4 !== 3) m[i] *= v.radius;
  Mat4.invert(inv, 0, m, 0);
  const len = Math.hypot(p[0]! - eye[0]!, p[1]! - eye[1]!, p[2]! - eye[2]!);
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    const w = [0, 1, 2].map((k) => eye[k]! + (p[k]! - eye[k]!) * t);
    const u = [0, 1, 2].map((r) => inv[r]! * w[0]! + inv[4 + r]! * w[1]! + inv[8 + r]! * w[2]! + inv[12 + r]!);
    const r2 = u[0]! * u[0]! + u[1]! * u[1]! + u[2]! * u[2]!;
    if (r2 < 1) sum += v.density * (1 - v.falloff * r2) * (len / steps);
  }
  return sum;
}

describe("fog volume optical depth (ADR 0672)", () => {
  it("a uniform sphere: density times the chord length", () => {
    const [r, g, b, a] = volumesAt([vol({ color: [1, 0.5, 0] })], [5, 0, 0], [-5, 0, 0]);
    expect(a).toBeCloseTo(1 - Math.exp(-2), 9);
    expect([r, g, b]).toEqual([1, 0.5, 0]);
  });

  it("counts only the part of the segment inside: the pixel inside the volume, the eye inside, or both", () => {
    expect(volumesAt([vol()], [0, 0, 0], [-5, 0, 0])[3]).toBeCloseTo(1 - Math.exp(-1), 9);
    expect(volumesAt([vol()], [5, 0, 0], [0.5, 0, 0])[3]).toBeCloseTo(1 - Math.exp(-0.5), 9);
    expect(volumesAt([vol()], [0.25, 0, 0], [-0.25, 0, 0])[3]).toBeCloseTo(1 - Math.exp(-0.5), 9);
  });

  it("is zero for a ray that misses, a segment that stops short, and a pixel at the eye", () => {
    expect(volumesAt([vol()], [5, 2, 0], [-5, 2, 0])).toEqual([0, 0, 0, 0]);
    expect(volumesAt([vol()], [-2, 0, 0], [-5, 0, 0])).toEqual([0, 0, 0, 0]);
    expect(volumesAt([vol()], [0, 0, 0], [0, 0, 0])).toEqual([0, 0, 0, 0]);
  });

  it("matches the integral of density·(1 − falloff·r²) through a scaled, rotated, moved ellipsoid", () => {
    const world = new Float32Array(16);
    Mat4.compose(world, 0, [3, 1, -2], 0, [0, Math.sin(0.4), 0, Math.cos(0.4)], 0, [4, 1, 2], 0);
    const v = vol({ world: Array.from(world), radius: 2.5, density: 0.3, falloff: 0.7 });
    for (const [p, eye] of [
      [[12, 1.5, 3], [-9, 0.5, -6]],
      [[3, 1, -2], [-20, 4, 1]],
      [[4, 1.2, -1], [2, 0.8, -3]],
    ]) {
      const tau = -Math.log(1 - volumesAt([v], p!, eye!)[3]!);
      expect(tau).toBeGreaterThan(0);
      expect(tau).toBeCloseTo(numericDepth(v, p!, eye!), 3); // the midpoint rule is off by up to density·step at the hard edge
    }
  });

  it("falloff 1 fades quadratically to nothing at the surface: through the centre it's 2/3 of uniform", () => {
    const a = volumesAt([vol({ falloff: 1 })], [5, 0, 0], [-5, 0, 0])[3]!;
    expect(-Math.log(1 - a)).toBeCloseTo((2 * 2) / 3, 9);
  });

  it("adds the volumes' optical depths and weights their colours by it", () => {
    const red = vol({ world: at(-2, 0, 0), color: [1, 0, 0], density: 1 });
    const blue = vol({ world: at(2, 0, 0), color: [0, 0, 1], density: 3 });
    const [r, g, b, a] = volumesAt([red, blue], [10, 0, 0], [-10, 0, 0]);
    expect(a).toBeCloseTo(1 - Math.exp(-(2 + 6)), 9);
    expect(r).toBeCloseTo(0.25, 9);
    expect(g).toBe(0);
    expect(b).toBeCloseTo(0.75, 9);
  });

  it("evaluates only the first `mycoFogVolumeInfo.x` volumes", () => {
    const p = hook([vol(), vol()]);
    const both = p.fn("mycoFogVolumesAt")([5, 0, 0], [-5, 0, 0]) as number[];
    expect(-Math.log(1 - both[3]!)).toBeCloseTo(4, 9);
    const one = heightFogShader().source.js({
      defines: ["MYCO_FOG_VOLUMES"],
      uniforms: { mycoFogVolumeInfo: [0, 0, 0, 0], mycoFogVolumes: Array.from({ length: 40 }, () => [1, 1, 1, 1]), mycoHeightFog: [0, 0, 1, 1], mycoHeightFogColor: [1, 1, 1, 1], mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0] },
    });
    expect(one.fn("mycoFogVolumesAt")([5, 0, 0], [-5, 0, 0])).toEqual([0, 0, 0, 0]);
  });

  it("fogs a custom shader's colour after height fog, and the factor covers both", () => {
    const red = vol({ color: [1, 0, 0] });
    const fogged = hook([red]).fn("mycoApplyHeightFog")([0, 0, 1], [5, 0, 0], [-5, 0, 0]) as number[];
    const t = 1 - Math.exp(-2);
    fogged.forEach((v, i) => expect(v).toBeCloseTo([t, 0, 1 - t][i]!, 9));
    expect(hook([red]).fn("mycoHeightFogFactor")([5, 0, 0], [-5, 0, 0])).toBeCloseTo(t, 9);
    // With height fog too: 1 − (1 − height)(1 − volumes).
    const both = hook([red], ["MYCO_FOG_VOLUMES", "MYCO_HEIGHT_FOG"], [0.1, 0, 0.5, 1]);
    const h = 1 - Math.exp(-0.1 * 10);
    expect(both.fn("mycoHeightFogFactor")([5, 0, 0], [-5, 0, 0])).toBeCloseTo(1 - (1 - h) * (1 - t), 9);
    // Volumes off: the colour is untouched.
    expect(hook([red], []).fn("mycoApplyHeightFog")([0, 0, 1], [5, 0, 0], [-5, 0, 0])).toEqual([0, 0, 1]);
  });

  it("hands custom shaders the volume uniforms in WGSL and GLSL", () => {
    const { source, uniforms } = heightFogShader();
    expect(uniforms).toContain("mycoFogVolumes");
    expect(uniforms).toContain("mycoFogVolumeInfo");
    expect(source.text("wgsl")).toContain(`uniform mycoFogVolumes: array<vec4f, ${FOG_VOLUME_MAX * FOG_VOLUME_VEC4S}>;`);
    expect(source.text("glsl")).toContain(`uniform vec4 mycoFogVolumes[${FOG_VOLUME_MAX * FOG_VOLUME_VEC4S}];`);
    expect(source.text("glsl")).toContain("vec4 mycoFogVolumesAt(vec3 p, vec3 eye) {");
  });
});

describe("fog volume selection (ADR 0672)", () => {
  const sphere = (x: number, r = 1, name = String(x)) => ({ center: [x, 0, 0], radius: r, name });

  it("applies 8, or 4 on the low particle quality", () => {
    expect(fogVolumeLimit("high")).toBe(8);
    expect(fogVolumeLimit("medium")).toBe(FOG_VOLUME_MAX);
    expect(fogVolumeLimit("low")).toBe(FOG_VOLUME_MAX_LOW);
    expect(FOG_VOLUME_MAX_LOW).toBe(4);
  });

  it("keeps the nearest, nearest first, measured to the bounding sphere's surface", () => {
    const vols = [sphere(50), sphere(10), sphere(30), sphere(20, 15, "big")];
    expect(selectFogVolumes(vols, [0, 0, 0], null, 2).map((v) => v.name)).toEqual(["big", "10"]);
  });

  it("puts volumes the eye is inside first, the closer centre first", () => {
    const vols = [sphere(3, 10, "a"), sphere(1, 10, "b"), sphere(0.5, 0.1, "c")];
    expect(selectFogVolumes(vols, [0, 0, 0], null, 8).map((v) => v.name)).toEqual(["b", "a", "c"]);
  });

  it("drops volumes out of view, keeping one that crosses a plane", () => {
    // One plane: x ≥ 0 is in view.
    const planes = [[1, 0, 0, 0]];
    const vols = [sphere(-5, 1, "behind"), sphere(-0.5, 1, "crossing"), sphere(5, 1, "ahead")];
    expect(selectFogVolumes(vols, [0, 0, 0], planes, 8).map((v) => v.name)).toEqual(["crossing", "ahead"]);
  });

  it("skips volumes with no size, and fills the array it's given", () => {
    const out = [sphere(99)];
    const res = selectFogVolumes([sphere(1, 0), sphere(2)], [0, 0, 0], null, 8, out);
    expect(res).toBe(out);
    expect(res.map((v) => v.name)).toEqual(["2"]);
    expect(selectFogVolumes([sphere(2)], [0, 0, 0], null, 0)).toEqual([]);
  });
});

describe("fog volume shape (ADR 0672)", () => {
  it("bounds the ellipsoid by its longest scaled axis at the node's position", () => {
    const rows = new Array<number>(12);
    const b = fogVolumeShape(at(1, 2, 3, 2, 0.5, 1), 0, 10, rows, 0)!;
    expect(Array.from(b.center)).toEqual([1, 2, 3]);
    expect(b.radius).toBeCloseTo(20, 5);
    // The node's position maps to the unit sphere's centre, and a point on its long axis to its surface.
    const map = (p: number[]) => [0, 1, 2].map((r) => rows[r * 4]! * p[0]! + rows[r * 4 + 1]! * p[1]! + rows[r * 4 + 2]! * p[2]! + rows[r * 4 + 3]!);
    map([1, 2, 3]).forEach((v) => expect(v).toBeCloseTo(0, 6));
    const s = map([21, 2, 3]);
    expect(s[0]).toBeCloseTo(1, 6);
    expect(map([1, 7, 3])[1]).toBeCloseTo(1, 6);
  });

  it("refuses a zero radius or a flattened node", () => {
    expect(fogVolumeShape(IDENTITY, 0, 0, [], 0)).toBeNull();
    expect(fogVolumeShape(at(0, 0, 0, 1, 0, 1), 0, 5, [], 0)).toBeNull();
  });
});

describe("fog volumes on custom shaders (ADR 0672)", () => {
  it("useHeightFog keeps a ShaderMaterial's volume define in step with the scene, beside height fog's", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { ShaderMaterial } = await import("@babylonjs/core/Materials/shaderMaterial.js");
    const { setFogVolumes, setHeightFog, useHeightFog } = await import("../render/babylon/heightFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const m = new ShaderMaterial("k", scene, { vertexSource: "", fragmentSource: "" }, { uniforms: heightFogShader().uniforms, defines: [] });
    useHeightFog(m, scene);
    expect(m.options.defines).toEqual([]);
    const v = { rows: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], density: 1, falloff: 1, color: [1, 1, 1] as [number, number, number] };
    setFogVolumes(scene, [v]);
    expect(m.options.defines).toEqual(["#define MYCO_FOG_VOLUMES"]);
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    expect(m.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    setFogVolumes(scene, []); // still compiled in beside height fog, so a volume coming back changes no shader
    expect(m.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    setHeightFog(scene, { on: false, density: 0, base: 0, falloff: 1, color: [1, 1, 1] });
    expect(m.options.defines).toEqual([]);
    scene.dispose();
    engine.dispose();
  });
});
