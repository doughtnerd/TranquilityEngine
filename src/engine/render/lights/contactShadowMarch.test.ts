// ADR 0688: the contact-shadow march, run as JavaScript from the same KSL the GPU compiles (ADR 0250), over a scene
// depth ray-cast on the CPU: a floor with a box standing on it, seen by a camera at the origin looking down +z.
import { describe, expect, it } from "vitest";
import { CONTACT_LIGHT_FLOATS, CONTACT_SHADOW_FLOATS, CONTACT_SHADOW_SHADER, CONTACT_SHADOW_UNIFORMS, contactShadowLights, packContactShadowView, type ContactShadowCamera, type ContactShadowLights } from "./contactShadowMarch";

const NEAR = 0.1, FAR = 100, SIZE = 512;

/** A left-handed perspective projection (Babylon's row-vector layout), 90° vertical and horizontal. */
function perspective(): number[] {
  const m = new Array(16).fill(0);
  m[0] = 1;
  m[5] = 1;
  m[10] = FAR / (FAR - NEAR);
  m[11] = 1;
  m[14] = (-NEAR * FAR) / (FAR - NEAR);
  return m;
}
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The floor y = -1, and a box [-0.2, 0.2] × [-1, -0.6] × [4.8, 5.2] on it. */
const BOX = { min: [-0.2, -1, 4.8], max: [0.2, -0.6, 5.2] };

/** Forward depth of the first surface along the camera ray at ndc (x, y), or FAR (the sky; the pass clears to it). */
function castDepth(nx: number, ny: number): number {
  const d = [nx, ny, 1];
  let best = FAR;
  if (ny < 0) best = Math.min(best, -1 / ny);
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    const lo = BOX.min[a] / d[a], hi = BOX.max[a] / d[a];
    t0 = Math.max(t0, Math.min(lo, hi));
    t1 = Math.min(t1, Math.max(lo, hi));
  }
  if (t0 <= t1) best = Math.min(best, t0);
  return best; // d.z is 1, so the ray parameter is the forward depth
}

function program(lights: ContactShadowLights, camera: Partial<ContactShadowCamera> = {}) {
  const cam: ContactShadowCamera = { view: identity, projection: perspective(), rightHanded: false, near: NEAR, far: FAR, width: SIZE, height: SIZE, ...camera };
  const packed = packContactShadowView(cam, lights, new Float32Array(CONTACT_SHADOW_FLOATS));
  const uniforms: Record<string, number[]> = {};
  CONTACT_SHADOW_UNIFORMS.forEach((u, i) => (uniforms[u] = Array.from(packed.subarray(i * 4, i * 4 + 4))));
  const js = CONTACT_SHADOW_SHADER.js({ uniforms, textures: { textureSampler: ([u, v]) => [castDepth(u * 2 - 1, v * 2 - 1), 0, 0, 1] } });
  return { mask: js.fn("contactShadows") as (uv: number[]) => number[], packed };
}

/** The uv where a world point (camera space here) lands. */
const uvOf = (x: number, y: number, z: number): number[] => [(x / z + 1) / 2, (y / z + 1) / 2];

function lightsOf(...channels: [kind: number, x: number, y: number, z: number, length: number][]): ContactShadowLights {
  const l = contactShadowLights();
  channels.forEach((c, i) => l.data.set(c, i * CONTACT_LIGHT_FLOATS));
  l.count = channels.length;
  return l;
}

describe("contact shadow march (ADR 0688)", () => {
  const towardBox = Math.SQRT1_2;

  it("shadows a floor point beside the box from a sun behind the box, and leaves it lit from the other side", () => {
    // Channel 0: toward the light over the box (−x, up); channel 1: away from it (+x, up).
    const { mask } = program(lightsOf([1, -towardBox, towardBox, 0, 0.3], [1, towardBox, towardBox, 0, 0.3]));
    const m = mask(uvOf(0.3, -1, 5));
    expect(m[0]).toBeLessThan(0.5);
    expect(m[1]).toBe(1);
    expect(m[2]).toBe(1); // unused channels are lit
    expect(m[3]).toBe(1);
  });

  it("reaches no further than the light's contactShadowLength", () => {
    const { mask } = program(lightsOf([1, -towardBox, towardBox, 0, 0.3], [1, -towardBox, towardBox, 0, 0.05]));
    const m = mask(uvOf(0.3, -1, 5));
    expect(m[0]).toBeLessThan(0.5);
    expect(m[1]).toBe(1); // 5 cm toward the box never reaches it, 10 cm away
  });

  it("marches toward a point light's position, stopping at the light", () => {
    // A point light just past the box (its far side): the ray crosses the box. One in front of the box on the floor
    // side: nothing between.
    const { mask } = program(lightsOf([2, -0.5, -0.5, 5, 1], [2, 0.6, -0.5, 5, 1]));
    const m = mask(uvOf(0.3, -1, 5));
    expect(m[0]).toBeLessThan(0.5);
    expect(m[1]).toBe(1);
  });

  it("leaves the sky and an open floor lit, and fades a hit toward the end of the march", () => {
    const { mask } = program(lightsOf([1, -towardBox, towardBox, 0, 0.3]));
    expect(mask([0.5, 0.9])[0]).toBe(1); // sky
    expect(mask(uvOf(2, -1, 5))[0]).toBe(1); // far from the box
    const near = mask(uvOf(0.22, -1, 5))[0], far = mask(uvOf(0.38, -1, 5))[0];
    expect(near).toBeLessThan(far); // a hit later along the ray is lighter
  });

  it("never shadows an open floor with itself, even seen at a grazing angle under a low sun", () => {
    // Far floor (grazing: one texel spans many centimetres of depth) under suns low over it from several sides. The
    // depth read at a step a fraction of a pixel away is a neighbouring texel's: no bias tied to that slope striped it.
    const low = 0.15, flat = Math.sqrt(1 - low * low);
    const { mask } = program(lightsOf([1, flat, low, 0, 0.5], [1, 0, low, flat, 0.5], [1, 0, low, -flat, 0.5], [1, -flat * Math.SQRT1_2, low, flat * Math.SQRT1_2, 0.5]));
    let shadowed = 0;
    for (let px = 0; px < 64; px++) {
      for (let py = 0; py < 16; py++) {
        // Rows 4 to 19 texels under the horizon, columns on the box's left (x < 0 there, away from it).
        const uv = [(px + 0.5) / SIZE + 0.1, 0.5 - (py + 4.5) / SIZE];
        for (const c of mask(uv)) if (c < 1) shadowed++;
      }
    }
    expect(shadowed).toBe(0);
  });

  it("sees the same scene from a right-handed camera (view z negated)", () => {
    // Right-handed: the scene is at view z < 0; the view matrix flips z, the projection's w is -z.
    const p = perspective();
    p[10] = -p[10];
    p[11] = -1;
    const flip = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
    const { mask } = program(lightsOf([1, -towardBox, towardBox, 0, 0.3], [1, towardBox, towardBox, 0, 0.3]), { rightHanded: true, projection: p, view: flip });
    const m = mask(uvOf(0.3, -1, 5));
    expect(m[0]).toBeLessThan(0.5);
    expect(m[1]).toBe(1);
  });
});

describe("packContactShadowView", () => {
  it("rebuilds view positions from depth and projects them back, perspective and orthographic", () => {
    const ortho = new Array(16).fill(0);
    ortho[0] = 0.2;
    ortho[5] = 0.25;
    ortho[10] = 1 / (FAR - NEAR);
    ortho[14] = -NEAR / (FAR - NEAR);
    ortho[15] = 1;
    ortho[12] = 0.1; // off-centre
    for (const projection of [perspective(), ortho]) {
      const { packed } = program(contactShadowLights(), { projection });
      const k = (u: number) => Array.from(packed.subarray(u * 4, u * 4 + 4));
      const [rx, ry, px, py, pw] = [0, 1, 2, 3, 4].map(k);
      const p = [1.5, -0.7, 7];
      const nx = (px[0] * p[0] + px[1] * p[2] + px[2]) / (pw[0] * p[2] + pw[1]);
      const ny = (py[0] * p[1] + py[1] * p[2] + py[2]) / (pw[0] * p[2] + pw[1]);
      expect(p[2] * (rx[0] + rx[1] * nx) + rx[2] + rx[3] * nx).toBeCloseTo(p[0], 6);
      expect(p[2] * (ry[0] + ry[1] * ny) + ry[2] + ry[3] * ny).toBeCloseTo(p[1], 6);
      expect(pw[2]).toBeCloseTo(NEAR, 6);
      expect(pw[3]).toBe(FAR);
    }
  });

  it("puts lights in view space (directions turn, positions move too) and zeroes unused channels", () => {
    const view = [...identity];
    view[12] = 10; // the view moves the world 10 m along x
    const out = packContactShadowView({ view, projection: perspective(), rightHanded: false, near: NEAR, far: FAR, width: 4, height: 2 }, lightsOf([1, 0, 1, 0, 0.3], [2, 1, 2, 3, 0.5]), new Float32Array(CONTACT_SHADOW_FLOATS));
    const vec = (u: string) => Array.from(out.subarray(CONTACT_SHADOW_UNIFORMS.indexOf(u) * 4, CONTACT_SHADOW_UNIFORMS.indexOf(u) * 4 + 4));
    expect(vec("csLight0")).toEqual([0, 1, 0, 1]);
    expect(vec("csLight1")).toEqual([11, 2, 3, 2]);
    expect(vec("csLight2")).toEqual([0, 0, 0, 0]);
    expect(vec("csLength")).toEqual([expect.closeTo(0.3), 0.5, 0, 0]);
    expect(vec("csTexel")).toEqual([0.25, 0.5, 0, 0]);
  });
});
