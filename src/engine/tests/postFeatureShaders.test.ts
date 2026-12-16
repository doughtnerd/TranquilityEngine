// ADR 0785 §4: the post features' shaders, run as JavaScript through shaderSource's KSL evaluation (ADR 0250), and their
// text in both languages: the flare shapes, the flare occlusion pass, the flare draw's vertex maths (colour, exposure,
// occlusion, collapse, placement) against the layout `LensFlareView` writes, the screen-space lens flare and Panini.
import { describe, expect, it } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { FINISH_SHADER } from "../render/babylon/finishShader";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { LENS_FLARE_OCCLUSION_SHADER, LENS_FLARE_OCCLUSION_SOURCE, occlusionBlend } from "../render/babylon/lensFlareOcclusion";
import { LENS_FLARE_FRAGMENT_SOURCE, LENS_FLARE_VERTEX_SOURCE, LensFlareView, type FlareSource } from "../render/babylon/lensFlarePass";
import { PANINI_PASS_SOURCE, PANINI_SHADER } from "../render/babylon/paniniPass";
import { SSLF_SHADER, SSLF_SOURCE } from "../render/babylon/screenSpaceLensFlare";
import { LensFlare } from "../render/components";
import { LENS_FLARE_MAX_PER_CAMERA, LENS_FLARE_SHAPE_CODE, LENS_FLARE_SHAPES_SOURCE } from "../render/lensFlare";
import { paniniCropScale } from "../render/panini";
import { defaultLensFlareElement, type LensFlareAsset } from "../scene/lensFlare";

type Rgba = number[];
const LANGUAGES = ["wgsl", "glsl"] as const;

describe("flare shapes (render/lensFlare.ts's KSL)", () => {
  const js = LENS_FLARE_SHAPES_SOURCE.js();
  const shape = js.fn("mycoFlareShape");
  const at = (p: number[], code: number, falloff = 0.1, sides = 6, roundness = 0) => shape(p, [code, falloff, sides, roundness]) as number;

  it("a circle is full inside, gone outside, and soft over its falloff", () => {
    expect(at([0, 0], LENS_FLARE_SHAPE_CODE.circle)).toBe(1);
    expect(at([0.85, 0], LENS_FLARE_SHAPE_CODE.circle)).toBe(1);
    expect(at([1.01, 0], LENS_FLARE_SHAPE_CODE.circle)).toBe(0);
    const mid = at([0.95, 0], LENS_FLARE_SHAPE_CODE.circle);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
  });

  it("a polygon's corners sit on the unit circle and its edges inside it; roundness 1 is the circle", () => {
    const hex = LENS_FLARE_SHAPE_CODE.polygon;
    // A hexagon's edge's middle at angle 0 (radius cos 30°) and its corner at 30° (radius 1).
    const corner = Math.PI / 6;
    expect(at([Math.cos(corner) * 0.97, Math.sin(corner) * 0.97], hex, 0.01)).toBe(1);
    expect(at([Math.cos(corner) * 1.02, Math.sin(corner) * 1.02], hex, 0.01)).toBe(0);
    const edge = Math.cos(Math.PI / 6);
    expect(at([edge + 0.03, 0], hex, 0.01)).toBe(0);
    expect(at([edge - 0.03, 0], hex, 0.01)).toBe(1);
    const round = (p: number[]) => at(p, hex, 0.1, 6, 1);
    const circle = (p: number[]) => at(p, LENS_FLARE_SHAPE_CODE.circle, 0.1);
    for (const p of [[0.5, 0.5], [0.95, 0.1], [0.3, -0.9], [0, 0.97]]) expect(round(p)).toBeCloseTo(circle(p), 9);
    // A triangle is smaller than a 12-gon at its edge's middle.
    expect(at([0.6, 0], hex, 0.01, 3)).toBe(0);
    expect(at([0.6, 0], hex, 0.01, 12)).toBe(1);
    expect(at([-0.95, 0], hex, 0.01, 3)).toBe(1); // the triangle's corner, opposite its edge
  });

  it("a ring is a band just inside the unit circle, empty at its centre; an image's shape is 1", () => {
    const ring = LENS_FLARE_SHAPE_CODE.ring;
    expect(at([0, 0], ring, 0.2)).toBe(0);
    expect(at([0.8, 0], ring, 0.2)).toBe(1);
    expect(at([1.05, 0], ring, 0.2)).toBe(0);
    expect(at([0.3, 0.4], LENS_FLARE_SHAPE_CODE.image)).toBe(1);
  });
});

/** The occlusion pass's data texture from per-slot rows (missing slots are zero). */
function occlusionData(slots: Record<number, [Rgba, Rgba, Rgba]>) {
  return (uv: number[]): Rgba => {
    const slot = Math.floor(uv[0]! * LENS_FLARE_MAX_PER_CAMERA);
    const row = Math.floor(uv[1]! * 3);
    return slots[slot]?.[row] ?? [0, 0, 0, 0];
  };
}

/** The occlusion kernel's value for slot `slot`, over `depth` (whole-view UV → view depth) and last frame's `history`. */
function occluded(slots: Record<number, [Rgba, Rgba, Rgba]>, depth: (uv: number[]) => number, slot = 0, blend = 1, history = 0): number {
  const js = LENS_FLARE_OCCLUSION_SOURCE.js({
    uniforms: { flareOcclusionInfo: [blend, 0, 0, 0], mycoViewport: [1, 1, 1, 1], mycoViewportTexel: [1 / 1024, 1 / 1024, 1024, 1024] },
    textures: { flareOcclusionData: occlusionData(slots), flareDepth: (uv) => [depth(uv), 0, 0, 1], flareHistory: () => [history, 0, 0, 1] },
  });
  return (js.fn(LENS_FLARE_OCCLUSION_SHADER.entry)([(slot + 0.5) / LENS_FLARE_MAX_PER_CAMERA, 0.5]) as Rgba)[0]!;
}

describe("flare occlusion on the GPU (lensFlareOcclusion.ts)", () => {
  // A wall at 5 m over the left half of the view; the sky (far) on the right.
  const wall = (uv: number[]) => (uv[0]! < 0.5 ? 5 : 1000);
  const tested = (u: number, v: number, radius = 0.05, samples = 16, offScreen = 0, fresh = 1): [Rgba, Rgba, Rgba] => [[u, v, 50, 2], [radius, radius, samples, offScreen], [fresh, 0, 0, 0]];

  it("hides a light behind geometry, shows one in front of the sky, and a disc across an edge in part", () => {
    expect(occluded({ 0: tested(0.25, 0.5) }, wall)).toBe(0);
    expect(occluded({ 0: tested(0.75, 0.5) }, wall)).toBe(1);
    const half = occluded({ 0: tested(0.5, 0.5, 0.1, 64) }, wall);
    expect(half).toBeGreaterThan(0.3);
    expect(half).toBeLessThan(0.7);
    // Geometry beyond the light doesn't hide it.
    expect(occluded({ 0: tested(0.25, 0.5) }, () => 60)).toBe(1);
  });

  it("with occlusion off the flare is seen; with no flare (mode 0) it is hidden; each slot reads its own column", () => {
    expect(occluded({ 3: [[0.25, 0.5, 50, 1], [0.05, 0.05, 16, 0], [1, 0, 0, 0]] }, wall, 3)).toBe(1);
    expect(occluded({ 0: [[0.75, 0.5, 50, 0], [0.05, 0.05, 16, 0], [1, 0, 0, 0]] }, wall)).toBe(0);
    const slots = { 7: tested(0.25, 0.5), 8: tested(0.75, 0.5) };
    expect(occluded(slots, wall, 7)).toBe(0);
    expect(occluded(slots, wall, 8)).toBe(1);
  });

  it("off-screen samples count as seen only with allowOffScreen", () => {
    const covered = () => 5; // geometry everywhere on screen
    expect(occluded({ 0: tested(1.3, 0.5, 0.1, 16, 1) }, covered)).toBe(1);
    expect(occluded({ 0: tested(1.3, 0.5, 0.1, 16, 0) }, covered)).toBe(0);
  });

  it("blends with last frame's value unless the slot is new", () => {
    const k = occlusionBlend(1 / 60);
    expect(k).toBeCloseTo(1 - Math.exp(-1 / 6), 12);
    expect(occlusionBlend(0)).toBe(1);
    expect(occluded({ 0: tested(0.75, 0.5, 0.05, 16, 0, 0) }, wall, 0, k, 0)).toBeCloseTo(k, 6);
    expect(occluded({ 0: tested(0.25, 0.5, 0.05, 16, 0, 0) }, wall, 0, k, 1)).toBeCloseTo(1 - k, 6);
    expect(occluded({ 0: tested(0.75, 0.5, 0.05, 16, 0, 1) }, wall, 0, k, 0)).toBe(1);
  });

  it("translates to both languages", () => {
    for (const l of LANGUAGES) expect(LENS_FLARE_OCCLUSION_SOURCE.text(l)).toContain(LENS_FLARE_OCCLUSION_SHADER.entry);
  });
});

/** A camera at the origin looking down +Z (60° vertical field of view, 2:1). */
function camera() {
  const engine = new NullEngine({ renderWidth: 200, renderHeight: 100, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
  const scene = new Scene(engine);
  const cam = new TargetCamera("c", Vector3.Zero(), scene);
  cam.setTarget(new Vector3(0, 0, 1));
  cam.fov = Math.PI / 3;
  cam.minZ = 0.1;
  cam.maxZ = 1000;
  scene.render = () => {};
  cam.getViewMatrix(true);
  cam.getProjectionMatrix(true);
  return { cam, dispose: () => (scene.dispose(), engine.dispose()) };
}

const circleFlare = (over: Partial<LensFlareAsset["elements"][number]> = {}): LensFlareAsset => ({ elements: [{ ...defaultLensFlareElement("circle"), position: 0, scale: 0.2, ...over }] });

function source(flare: LensFlare, asset: LensFlareAsset, over: Partial<FlareSource> = {}): FlareSource {
  return { flare, asset, images: [], slot: 0, fresh: true, x: 0, y: 0, z: 10, dx: 0, dy: 0, dz: -1, light: "none", r: 1, g: 1, b: 1, intensity: 1, cosOuter: 0, cosInner: 1, ...over };
}

/** The draw's vertex functions over `view`'s copies (the texture layout `FrameGraphLensFlareTask` uploads). */
function vertex(view: LensFlareView, occlusion: (slot: number) => number, exposure = 1, auto = false, ev = 0, aspect = 2) {
  const w = 256, h = 16;
  const js = LENS_FLARE_VERTEX_SOURCE.js({
    uniforms: { flareInfo: [w, h, aspect, 0], flareExposureInfo: [exposure, auto ? 1 : 0, 0, 0] },
    textures: {
      flareCopies: (uv) => {
        const i = (Math.floor(uv[1]! * h) * w + Math.floor(uv[0]! * w)) * 4;
        return [view.copies[i]!, view.copies[i + 1]!, view.copies[i + 2]!, view.copies[i + 3]!];
      },
      flareOcclusion: (uv) => [occlusion(Math.floor(uv[0]! * LENS_FLARE_MAX_PER_CAMERA)), 0, 0, 1],
      flareExposure: () => [ev, 0, 0, 1],
    },
  });
  return { color: js.fn("mycoFlareColor"), place: js.fn("mycoFlareVertex"), shape: js.fn("mycoFlareShapeOf") };
}

describe("the flare draw (lensFlarePass.ts): LensFlareView's layout through the vertex shader", () => {
  it("places a light ahead of the camera at the screen's centre, sized and turned by the element", () => {
    const c = camera();
    try {
      const flare = new LensFlare();
      const view = new LensFlareView(null);
      view.update(c.cam, [source(flare, circleFlare({ rotation: 90 }))], 1, 0);
      expect(view.count).toBe(1);
      expect(view.batchCount).toBe(1);
      const v = vertex(view, () => 1);
      const color = v.color(0) as number[];
      expect(color[0]).toBeGreaterThan(0);
      // Corner (1, 0) turned 90°: straight up by the element's size (its share of the screen's height).
      const p = v.place([1, 0], 0, color) as number[];
      expect(p[0]).toBeCloseTo(0, 5);
      expect(p[1]).toBeCloseTo(0.2, 5);
      // The shape: circle code and the element's edge falloff.
      expect((v.shape(0) as number[])[0]).toBe(LENS_FLARE_SHAPE_CODE.circle);
    } finally {
      c.dispose();
    }
  });

  it("hides a flare whose occlusion is 0: no colour, and its quad collapses off screen", () => {
    const c = camera();
    try {
      const view = new LensFlareView(null);
      view.update(c.cam, [source(new LensFlare(), circleFlare())], 1, 0);
      const v = vertex(view, () => 0);
      const color = v.color(0) as number[];
      expect(color).toEqual([0, 0, 0]);
      expect(v.place([1, 1], 0, color)).toEqual([2, 2, 2, 1]);
    } finally {
      c.dispose();
    }
  });

  it("scales a light's flare by min(1, illuminance × exposure) over the exposure; a plain node's by 1 / exposure", () => {
    const c = camera();
    try {
      const flare = new LensFlare();
      const lit = (intensity: number, exposure: number, auto = false, ev = 0) => {
        const view = new LensFlareView(null);
        // A point light 10 m away: illuminance intensity / 100.
        view.update(c.cam, [source(flare, circleFlare({ modulateByLightColor: false }), { light: "local", intensity })], 1, 0);
        return (vertex(view, () => 1, exposure, auto, ev).color(0) as number[])[0]!;
      };
      const plain = (exposure: number) => {
        const view = new LensFlareView(null);
        view.update(c.cam, [source(flare, circleFlare())], 1, 0);
        return (vertex(view, () => 1, exposure).color(0) as number[])[0]!;
      };
      expect(plain(2) * 2).toBeCloseTo(plain(1), 6);
      expect(lit(1000, 1)).toBeCloseTo(plain(1), 6); // bright: full strength
      expect(lit(10, 1)).toBeCloseTo(plain(1) * 0.1, 6); // 0.1 lux × exposure 1
      expect(lit(10, 4)).toBeCloseTo((plain(1) * 0.4) / 4, 6);
      // Automatic exposure: the compensation over 1.2 × 2^EV.
      const ev = 3, auto = 1 / (1.2 * 8);
      expect(lit(10, 1, true, ev)).toBeCloseTo((plain(1) * 0.1 * auto) / auto, 6);
    } finally {
      c.dispose();
    }
  });

  it("writes the occlusion test for the flare's slot, and none for a light behind the camera", () => {
    const c = camera();
    try {
      const flare = new LensFlare();
      flare.occlusionRadius = 0.5;
      flare.occlusionSamples = 32;
      flare.allowOffScreen = true;
      const data = new Float32Array(LENS_FLARE_MAX_PER_CAMERA * 3 * 4);
      const occlusion = { data, blend: 0, upload: () => {} };
      const view = new LensFlareView(occlusion as never);
      view.update(c.cam, [source(flare, circleFlare(), { slot: 5, fresh: true }), source(flare, circleFlare(), { slot: 6, z: -10 })], 2, 1 / 60);
      const row = LENS_FLARE_MAX_PER_CAMERA * 4;
      expect([data[20], data[21]]).toEqual([0.5, 0.5]);
      expect(data[22]).toBeCloseTo(10 - flare.occlusionOffset, 5);
      expect(data[23]).toBe(2);
      expect(data[row + 20]).toBeGreaterThan(0);
      expect(data[row + 22]).toBe(32);
      expect(data[row + 23]).toBe(1);
      expect(data[2 * row + 20]).toBe(1);
      expect(data[24 + 3]).toBe(0); // slot 6: behind the camera, mode 0
      expect(occlusion.blend).toBeCloseTo(occlusionBlend(1 / 60), 12);
      flare.occlusion = false;
      view.update(c.cam, [source(flare, circleFlare(), { slot: 5 })], 1, 0);
      expect(data[23]).toBe(1);
    } finally {
      c.dispose();
    }
  });

  it("draws a spot's flare only inside its cone (attenuationByLightShape), a sun's toward it at infinity, and none off screen", () => {
    const c = camera();
    try {
      const count = (s: FlareSource) => {
        const view = new LensFlareView(null);
        view.update(c.cam, [s], 1, 0);
        return view.count;
      };
      const flare = new LensFlare();
      const spot = { light: "spot" as const, cosOuter: Math.cos(Math.PI / 6), cosInner: Math.cos(Math.PI / 8) };
      expect(count(source(flare, circleFlare(), { ...spot, dz: -1 }))).toBe(1); // shining at the camera
      expect(count(source(flare, circleFlare(), { ...spot, dz: 1 }))).toBe(0); // seen from behind
      flare.attenuationByLightShape = false;
      expect(count(source(flare, circleFlare(), { ...spot, dz: 1 }))).toBe(1);
      // A sun shining along -Z (toward the camera) sits ahead at infinity; one shining away is behind.
      expect(count(source(flare, circleFlare(), { light: "directional", dz: -1, x: 0, y: 0, z: -100 }))).toBe(1);
      expect(count(source(flare, circleFlare(), { light: "directional", dz: 1 }))).toBe(0);
      // Off screen (to the side; no edge fade, which would hide it): none, unless allowOffScreen.
      flare.screenEdgeFade = 0;
      expect(count(source(flare, circleFlare(), { x: 50, z: 10 }))).toBe(0);
      flare.allowOffScreen = true;
      expect(count(source(flare, circleFlare(), { x: 50, z: 10 }))).toBe(1);
    } finally {
      c.dispose();
    }
  });

  it("translates to both languages", () => {
    for (const l of LANGUAGES) {
      expect(LENS_FLARE_VERTEX_SOURCE.text(l)).toContain("mycoFlareVertex");
      expect(LENS_FLARE_FRAGMENT_SOURCE.text(l)).toContain("mycoFlareFragment");
    }
  });
});

describe("the screen-space lens flare (screenSpaceLensFlare.ts)", () => {
  /** A bloom level with one bright spot at `spot` (UV), radius 0.03. */
  const bright = (spot: number[]) => (uv: number[]): Rgba => (Math.hypot(uv[0]! - spot[0]!, uv[1]! - spot[1]!) < 0.03 ? [10, 10, 10, 1] : [0, 0, 0, 1]);
  function sslf(o: { ghosts?: Rgba; streak?: Rgba; shape?: Rgba; tint?: Rgba; image?: (uv: number[]) => Rgba }) {
    const js = SSLF_SOURCE.js({
      uniforms: { sslfGhosts: o.ghosts ?? [1, 0, 0, 0], sslfStreak: o.streak ?? [0, 0.5, 0, 0.5], sslfShape: o.shape ?? [1.25, 1.5, 1, 0], sslfTint: o.tint ?? [1, 1, 1, 1], sslfAuto: [0, 0, 0, 0] },
      textures: { textureSampler: o.image ?? bright([0.75, 0.75]), sslfExposure: () => [0, 0, 0, 1] },
    });
    return (uv: number[]) => js.fn(SSLF_SHADER.entry)(uv) as Rgba;
  }

  it("mirrors a bright spot through the centre (regular), scaled by the starting position", () => {
    const f = sslf({});
    // A spot at (0.75, 0.75): the regular ghost at uv with c − (uv − c)·1.25 = spot, i.e. uv = c − 0.2.
    expect(f([0.3, 0.3])[0]).toBe(10);
    expect(f([0.75, 0.75])[0]).toBe(0);
  });

  it("puts the reversed ghost on the spot's side, scaled in by `scale`, and tints by colour × intensity", () => {
    const f = sslf({ ghosts: [0, 1, 0, 0], tint: [0.5, 0, 0, 1] });
    // uv with c + (uv − c)/1.5 = spot: uv = c + 0.25·1.5.
    expect(f([0.875, 0.875])).toEqual([5, 0, 0, 1]);
    expect(f([0.3, 0.3])[0]).toBe(0);
  });

  it("fades ghosts at the screen's edge with the vignette, and is black with every part off", () => {
    const edge = bright([0.02, 0.5]);
    const at = [0.5 + (0.5 - 0.02) / 1.25, 0.5];
    const plain = sslf({ image: edge, shape: [1.25, 1.5, 1, 0] })(at)[0]!;
    expect(plain).toBe(10);
    expect(sslf({ image: edge, shape: [1.25, 1.5, 1, 1] })(at)[0]).toBeLessThan(plain * 0.1);
    expect(sslf({ image: edge, shape: [1.25, 1.5, 1, 0.5] })(at)[0]).toBeCloseTo(plain * 0.5 + sslf({ image: edge, shape: [1.25, 1.5, 1, 1] })(at)[0]! * 0.5, 9);
    expect(sslf({ ghosts: [0, 0, 0, 0] })([0.3, 0.3])).toEqual([0, 0, 0, 1]);
  });

  it("draws a halo ring (warped) and streaks along their angle, keeping what is over the threshold", () => {
    const halo = sslf({ ghosts: [0, 0, 1, 0], shape: [1.25, 1.5, 1, 0], image: bright([0.5 + 0.3 * Math.SQRT1_2, 0.5 + 0.3 * Math.SQRT1_2]) });
    expect(halo([0.5 - 0.1 * Math.SQRT1_2, 0.5 - 0.1 * Math.SQRT1_2])[0]).toBeGreaterThan(0);
    const streak = (threshold: number) => sslf({ ghosts: [0, 0, 0, 0], streak: [1, 0.5, 0, threshold], image: bright([0.6, 0.5]) });
    expect(streak(0.5)([0.5, 0.5])[0]).toBeGreaterThan(0); // horizontal, 0.25 either side
    expect(streak(0.5)([0.5, 0.6])[0]).toBe(0); // not across
    expect(streak(20)([0.5, 0.5])[0]).toBe(0); // under the threshold
  });

  it("splits colour across the spot with chromatic aberration", () => {
    const red = sslf({ ghosts: [1, 0, 0, 1], image: (uv) => [uv[0]! > 0.75 ? 1 : 0, uv[0]! > 0.75 ? 1 : 0, uv[0]! > 0.75 ? 1 : 0, 1] });
    const c = red([0.3 + 0.0001, 0.5]);
    expect(c[0]).not.toBe(c[2]);
  });

  it("translates to both languages", () => {
    for (const l of LANGUAGES) expect(SSLF_SOURCE.text(l)).toContain(SSLF_SHADER.entry);
  });
});

describe("the Panini pass (paniniPass.ts)", () => {
  /** The kernel over an input whose red is its u and green its v (a linear ramp, which Catmull-Rom reproduces). */
  const kernel = (d: number, scale: number, extents: number[]) =>
    PANINI_PASS_SOURCE.js({ uniforms: { paniniParams: [d, scale, extents[0]!, extents[1]!], paniniTexel: [1 / 640, 1 / 360, 0, 0] }, textures: { mycoPaniniInput: (uv) => [uv[0]!, uv[1]!, 0, 1] } }).fn(PANINI_SHADER.entry);

  it("is the identity at distance 0, and pulls the edges in at distance 1 (vertical lines kept)", () => {
    const e: [number, number] = [Math.tan(Math.PI / 3), Math.tan(Math.PI / 3) / (16 / 9)];
    const id = kernel(0, 1, e);
    for (const uv of [[0.5, 0.5], [0.3, 0.7], [0.9, 0.2]]) {
      const c = id(uv) as number[];
      expect(c[0]).toBeCloseTo(uv[0]!, 6);
      expect(c[1]).toBeCloseTo(uv[1]!, 6);
    }
    // Cropped to fit, the output's horizontal edge shows the image's edge, the centre stays, and a column keeps its u.
    const warped = kernel(1, paniniCropScale(1, 1, e), e);
    expect((warped([0.5, 0.5]) as number[])[0]).toBeCloseTo(0.5, 9);
    const edge = warped([0.9999, 0.5]) as number[];
    expect(edge[0]).toBeGreaterThan(0.99);
    expect(edge[3]).toBeCloseTo(1, 9);
    const column = (warped([0.8, 0.5]) as number[])[0]!;
    expect(column).not.toBeCloseTo(0.8, 3); // warped
    expect((warped([0.8, 0.52]) as number[])[0]).toBeCloseTo(column, 6);
    // Uncropped, the output's edge reaches past the image: black.
    expect(kernel(1, 1, e)([0.9999, 0.5])).toEqual([0, 0, 0, 1]);
  });

  it("is black where the warp reaches past the image (crop 0)", () => {
    const e = [Math.tan((75 * Math.PI) / 180), Math.tan((75 * Math.PI) / 180) / 2];
    expect(kernel(1, 1.6, e)([0.999, 0.999])).toEqual([0, 0, 0, 1]);
  });

  it("translates to both languages", () => {
    for (const l of LANGUAGES) expect(PANINI_PASS_SOURCE.text(l)).toContain(PANINI_SHADER.entry);
  });
});

describe("every §4 shader's WGSL", () => {
  // WGSL reserves words GLSL doesn't (KSL refuses only GLSL's): a local named like one fails to compile on WebGPU alone.
  const RESERVED = new Set("from target type self set get match mod move use with of final filter meta module new null pass ref require std super this where yield macro impl do demote unless regardless".split(" "));
  it("names no local or parameter with a WGSL reserved word", () => {
    const finish = ShaderStore.ShadersStoreWGSL[`${FINISH_SHADER}PixelShader`]!;
    for (const text of [...[LENS_FLARE_SHAPES_SOURCE, LENS_FLARE_OCCLUSION_SOURCE, LENS_FLARE_VERTEX_SOURCE, LENS_FLARE_FRAGMENT_SOURCE, SSLF_SOURCE, PANINI_PASS_SOURCE].map((s) => s.text("wgsl")), finish]) {
      const names = [...text.matchAll(/\b(?:let|var)\s+(\w+)/g), ...text.matchAll(/[(,]\s*(\w+)\s*:/g)].map((m) => m[1]!);
      expect(names.filter((n) => RESERVED.has(n))).toEqual([]);
    }
  });
});
