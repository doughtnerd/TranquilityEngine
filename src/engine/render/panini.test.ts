import { describe, expect, it } from "vitest";
import { PANINI_KSL, PANINI_MIN_FOV_X_DEGREES, PANINI_SOURCE, paniniActive, paniniCropScale, paniniExtents, paniniForward, paniniInverse } from "./panini";

const DEG = Math.PI / 180;
const extentsFor = (fovXDegrees: number, aspect: number): [number, number] => {
  const ex = Math.tan((fovXDegrees * DEG) / 2);
  return [ex, ex / aspect];
};
const inv = (x: number, y: number, d: number, s: number, e: [number, number]): [number, number] => {
  const o = [0, 0];
  paniniInverse(x, y, d, s, e, o);
  return [o[0], o[1]];
};
const fwd = (x: number, y: number, d: number, s: number, e: [number, number]): [number, number] => {
  const o = [0, 0];
  paniniForward(x, y, d, s, e, o);
  return [o[0], o[1]];
};

const SCREENS: [number, number][] = [[90, 16 / 9], [120, 16 / 9], [75, 1.5], [150, 21 / 9], [60, 1]];
const DISTANCES = [0, 0.25, 0.5, 1];

describe("Panini projection (ADR 0785 §4.4)", () => {
  it("paniniExtents: tan of the half angles, horizontal from the vertical and the aspect", () => {
    const o = [0, 0];
    paniniExtents(Math.PI / 2, 2, o);
    expect(o[0]).toBeCloseTo(2, 9);
    expect(o[1]).toBeCloseTo(1, 9);
    paniniExtents(60 * DEG, 16 / 9, o);
    expect(o[1]).toBeCloseTo(Math.tan(30 * DEG), 9);
    expect(o[0]).toBeCloseTo(Math.tan(30 * DEG) * (16 / 9), 9);
  });

  it("paniniActive: off at distance 0 and below a 60° horizontal field of view, on above both", () => {
    expect(PANINI_MIN_FOV_X_DEGREES).toBe(60);
    expect(paniniActive(1, extentsFor(90, 16 / 9))).toBe(true);
    expect(paniniActive(0.01, extentsFor(120, 1))).toBe(true);
    expect(paniniActive(0, extentsFor(120, 1))).toBe(false);
    expect(paniniActive(-1, extentsFor(120, 1))).toBe(false);
    expect(paniniActive(1, extentsFor(59, 1))).toBe(false);
    expect(paniniActive(1, extentsFor(60, 1))).toBe(true);
    expect(paniniActive(1, extentsFor(61, 1))).toBe(true);
  });

  it("paniniInverse is the identity at distance 0 and scale 1; the centre maps to the centre; vertical lines stay vertical", () => {
    const e = extentsFor(100, 16 / 9);
    for (const [x, y] of [[0.3, -0.7], [1, 1], [-0.9, 0.2], [0, 0]] as const) {
      const r = inv(x, y, 0, 1, e);
      expect(r[0]).toBeCloseTo(x, 9);
      expect(r[1]).toBeCloseTo(y, 9);
      const f = fwd(x, y, 0, 1, e);
      expect(f[0]).toBeCloseTo(x, 9);
      expect(f[1]).toBeCloseTo(y, 9);
    }
    for (const d of DISTANCES) {
      const c = inv(0, 0, d, 1.3, e);
      expect(c[0]).toBeCloseTo(0, 12);
      expect(c[1]).toBeCloseTo(0, 12);
    }
    // vertical lines in the output come from vertical lines of the rectilinear image: x depends on x only
    for (const d of [0.5, 1]) {
      const a = inv(0.6, -0.8, d, 1.2, e)[0];
      const b = inv(0.6, 0.9, d, 1.2, e)[0];
      expect(a).toBeCloseTo(b, 12);
    }
    // up is up and left is left
    const q = inv(0.5, 0.5, 1, 1, e);
    expect(q[0]).toBeGreaterThan(0);
    expect(q[1]).toBeGreaterThan(0);
    expect(inv(-0.5, 0.5, 1, 1, e)[0]).toBeLessThan(0);
  });

  it("the warp magnifies the centre by the crop scale and compresses the sides, as Panini does", () => {
    const e = extentsFor(110, 16 / 9);
    // small steps near the centre read rectilinear steps `1 / scale` the size... the output centre shows a smaller area
    const near = inv(0.01, 0, 1, 1.5, e)[0];
    expect(near).toBeCloseTo(0.01 / 1.5, 4);
    // d = 1: the rectilinear image reaches further than the warped plane at the sides
    expect(inv(0.9, 0, 1, 1, e)[0]).toBeGreaterThan(0.9);
  });

  it("paniniForward inverts paniniInverse over the screen, for several distances and fields of view", () => {
    for (const [fov, aspect] of SCREENS) {
      const e = extentsFor(fov, aspect);
      for (const d of DISTANCES) {
        for (const crop of [0, 0.5, 1]) {
          const s = paniniCropScale(d, crop, e);
          for (const x of [-1, -0.62, -0.1, 0, 0.35, 0.9, 1]) {
            // The warped plane reaches (1 + d) / d at most (a ray at 90°); past it is behind the camera, which no output shows.
            if (d > 0 && Math.abs((x * e[0]) / s) > 0.95 * ((1 + d) / d)) continue;
            for (const y of [-1, -0.4, 0, 0.7, 1]) {
              const r = inv(x, y, d, s, e);
              const b = fwd(r[0], r[1], d, s, e);
              expect(b[0], `${fov} ${d} ${crop} (${x},${y})`).toBeCloseTo(x, 8);
              expect(b[1], `${fov} ${d} ${crop} (${x},${y})`).toBeCloseTo(y, 8);
              const f = fwd(x, y, d, s, e);
              const back = inv(f[0], f[1], d, s, e);
              expect(back[0]).toBeCloseTo(x, 8);
              expect(back[1]).toBeCloseTo(y, 8);
            }
          }
        }
      }
    }
  });

  it("paniniCropScale: 1 at cropToFit 0; at cropToFit 1 the screen's horizontal edge maps onto the rectilinear edge; at least 1", () => {
    for (const [fov, aspect] of SCREENS) {
      const e = extentsFor(fov, aspect);
      expect(paniniCropScale(0, 1, e)).toBe(1);
      for (const d of DISTANCES) {
        expect(paniniCropScale(d, 0, e)).toBe(1);
        const full = paniniCropScale(d, 1, e);
        expect(full).toBeGreaterThanOrEqual(1);
        // the screen edge (1, 0) reads exactly the rectilinear edge (1, 0): the image fills the screen horizontally
        const edge = inv(1, 0, d, full, e);
        expect(edge[0]).toBeCloseTo(1, 9);
        expect(edge[1]).toBeCloseTo(0, 9);
        // a crop short of that leaves the edge showing less than the rectilinear image's edge
        const half = paniniCropScale(d, 0.5, e);
        expect(half).toBeGreaterThanOrEqual(1);
        expect(half).toBeLessThanOrEqual(full);
        if (d > 0) expect(full).toBeGreaterThan(1);
        // with no crop the screen's edge shows the warped plane's edge: past the rectilinear one for Panini
        if (d === 0 || e[0] < 0.95 * ((1 + d) / d)) expect(inv(1, 0, d, 1, e)[0]).toBeGreaterThanOrEqual(1 - 1e-12);
      }
    }
    // out-of-range settings are held
    const e = extentsFor(90, 1);
    expect(paniniCropScale(2, 5, e)).toBe(paniniCropScale(1, 1, e));
    expect(paniniCropScale(-1, -1, e)).toBe(1);
  });

  describe("the KSL twins (PANINI_KSL) match these mirrors through shaderSource's JS evaluation", () => {
    // A texture with hardware bilinear filtering and clamp-to-edge, a small image of `w × h` rgba texels.
    const texture = (w: number, h: number, texel: (x: number, y: number) => number[]) => (uv: number[]): number[] => {
      const fx = uv[0] * w - 0.5;
      const fy = uv[1] * h - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const at = (x: number, y: number) => texel(Math.min(w - 1, Math.max(0, x)), Math.min(h - 1, Math.max(0, y)));
      const a = at(x0, y0);
      const b = at(x0 + 1, y0);
      const c = at(x0, y0 + 1);
      const d = at(x0 + 1, y0 + 1);
      return a.map((_, i) => (a[i]! * (1 - tx) + b[i]! * tx) * (1 - ty) + (c[i]! * (1 - tx) + d[i]! * tx) * ty);
    };
    const catmull = (t: number, p0: number, p1: number, p2: number, p3: number) =>
      p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));

    it("mycoPaniniInverse and mycoPaniniForward equal the mirrors", () => {
      const js = PANINI_SOURCE.js();
      const kInv = js.fn(PANINI_KSL.inverse);
      const kFwd = js.fn(PANINI_KSL.forward);
      for (const [fov, aspect] of SCREENS) {
        const e = extentsFor(fov, aspect);
        for (const d of DISTANCES) {
          const s = paniniCropScale(d, 1, e);
          for (const [x, y] of [[0, 0], [0.4, -0.3], [-1, 1], [0.95, 0.1]] as const) {
            const ki = kInv([x, y], e, d, s) as number[];
            const mi = inv(x, y, d, s, e);
            expect(ki[0]).toBeCloseTo(mi[0], 9);
            expect(ki[1]).toBeCloseTo(mi[1], 9);
            const kf = kFwd([x, y], e, d, s) as number[];
            const mf = fwd(x, y, d, s, e);
            expect(kf[0]).toBeCloseTo(mf[0], 9);
            expect(kf[1]).toBeCloseTo(mf[1], 9);
          }
        }
      }
    });

    it("mycoCatmullRom: a 4 × 4 Catmull-Rom with nine taps, exact on texel centres and ramps", () => {
      const W = 8;
      const H = 8;
      const img = (x: number, y: number) => {
        const v = Math.sin(x * 1.7 + y * 0.9) * 0.5 + 0.5 + (x * 7 + y * 3) * 0.01;
        return [v, v * 0.5, 1 - v * 0.25, 1];
      };
      const js = PANINI_SOURCE.js({ textures: { [PANINI_KSL.inputTexture]: texture(W, H, img) } });
      const read = js.fn(PANINI_KSL.catmullRom);
      const texel = [1 / W, 1 / H];
      // on a texel centre: that texel
      const centre = read([(3 + 0.5) / W, (4 + 0.5) / H], texel) as number[];
      centre.forEach((v, i) => expect(v).toBeCloseTo(img(3, 4)[i]!, 9));
      // between texels: the textbook separable 4 × 4 Catmull-Rom
      for (const [u, v] of [[0.43, 0.61], [0.2, 0.88], [0.77, 0.12]]) {
        const px = u * W - 0.5;
        const py = v * H - 0.5;
        const ix = Math.floor(px);
        const iy = Math.floor(py);
        const row = (y: number, ch: number) => catmull(px - ix, ...([-1, 0, 1, 2].map((k) => img(Math.min(W - 1, Math.max(0, ix + k)), Math.min(H - 1, Math.max(0, y)))[ch]!) as [number, number, number, number]));
        const got = read([u, v], texel) as number[];
        for (let ch = 0; ch < 3; ch++) {
          const expected = catmull(py - iy, row(iy - 1, ch), row(iy, ch), row(iy + 1, ch), row(iy + 2, ch));
          expect(got[ch]).toBeCloseTo(Math.max(0, expected), 9);
        }
      }
    });

    it("mycoCatmullRom clamps its negative lobes to black", () => {
      const spike = (x: number, y: number) => (x === 3 && y === 3 ? [10, 10, 10, 1] : [0, 0, 0, 0]);
      const js = PANINI_SOURCE.js({ textures: { [PANINI_KSL.inputTexture]: texture(8, 8, spike) } });
      const read = js.fn(PANINI_KSL.catmullRom);
      const r = read([(3 + 1.3) / 8, (3 + 0.5) / 8], [1 / 8, 1 / 8]) as number[];
      expect(Math.min(...r)).toBeGreaterThanOrEqual(0);
    });

    it("the text translates to both shader languages with its texture", () => {
      for (const language of ["wgsl", "glsl"] as const) {
        const t = PANINI_SOURCE.text(language);
        for (const name of [PANINI_KSL.inverse, PANINI_KSL.forward, PANINI_KSL.catmullRom, PANINI_KSL.inputTexture]) expect(t).toContain(name);
      }
    });
  });
});
