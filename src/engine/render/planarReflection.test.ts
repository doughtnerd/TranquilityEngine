import { describe, expect, it } from "vitest";
import {
  createPlanarView,
  mirrorMatrix,
  obliqueProjection,
  obliqueProjectionFor,
  PLANAR_EVERY_FRAME,
  PLANAR_RESOLUTION_SCALE,
  PLANAR_RESOLUTIONS,
  planarMip,
  planarMipCount,
  planarMipK,
  planarRendersOnFrame,
  planarViewSize,
  rankProbes,
  takesProbe,
  takesProbeAt,
  type PlanarCandidate,
  type PlanarResolution,
  type PlanarSlab,
  type Plane,
} from "./planarReflection";

type Vec3 = [number, number, number];

/** `v × M` for a point (w = 1), Babylon's row-vector order. */
function point(v: Vec3, m: ArrayLike<number>): [number, number, number, number] {
  return [0, 1, 2, 3].map((j) => v[0] * m[j] + v[1] * m[4 + j] + v[2] * m[8 + j] + m[12 + j]) as [number, number, number, number];
}

/** `a × b` in row-vector maths (apply `a` first). */
function mul(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return o;
}

function det3(m: ArrayLike<number>): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8])
  );
}

/** A rigid transform: rotate about Y by `yaw`, then translate by `t` (row-vector order). */
function rigid(yaw: number, t: Vec3): Float32Array {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // prettier-ignore
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, t[0], t[1], t[2], 1]);
}

function rigidInverse(m: ArrayLike<number>): Float32Array {
  // [R 0; t 1]⁻¹ = [Rᵀ 0; −t Rᵀ 1]
  const o = new Float32Array(16);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 4 + j] = m[j * 4 + i];
  for (let j = 0; j < 3; j++) o[12 + j] = -(m[12] * o[j] + m[13] * o[4 + j] + m[14] * o[8 + j]);
  o[15] = 1;
  return o;
}

/** A plane through a world matrix to the view space it maps to: `C_view = V⁻¹ C_world` (column-vector on the row-major array). */
function planeToView(plane: Plane, view: ArrayLike<number>): Plane {
  const inv = rigidInverse(view);
  const out: number[] = [];
  for (let i = 0; i < 4; i++) out.push(inv[i * 4] * plane[0] + inv[i * 4 + 1] * plane[1] + inv[i * 4 + 2] * plane[2] + inv[i * 4 + 3] * plane[3]);
  return out as unknown as Plane;
}

function perspective(fovY: number, aspect: number, near: number, far: number, halfZ: boolean): Float32Array {
  const t = 1 / Math.tan(fovY / 2);
  const p = new Float32Array(16);
  p[0] = t / aspect;
  p[5] = t;
  p[11] = 1;
  p[10] = halfZ ? far / (far - near) : (far + near) / (far - near);
  p[14] = halfZ ? (-near * far) / (far - near) : (-2 * near * far) / (far - near);
  return p;
}

function ndc(v: Vec3, proj: ArrayLike<number>): Vec3 {
  const c = point(v, proj);
  return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
}

describe("planar reflection views (ADR 0785 §1)", () => {
  it("a new view has its matrices and flips the winding", () => {
    const v = createPlanarView();
    expect([v.view.length, v.projection.length, v.flipWinding, v.probe]).toEqual([16, 16, true, -1]);
  });

  it("fixed resolutions are a quarter, a half and all of the internal size; two probes render every frame", () => {
    expect(PLANAR_RESOLUTION_SCALE).toEqual({ quarter: 0.25, half: 0.5, full: 1 });
    expect(PLANAR_EVERY_FRAME).toBe(2);
  });

  describe("mirrorMatrix", () => {
    const n = [1, 2, 2].map((x) => x / 3);
    const plane: Plane = [n[0], n[1], n[2], -4];

    it("reflects a point to p − 2(n·p + d)n and keeps on-plane points", () => {
      const m = mirrorMatrix(plane, new Float32Array(16));
      const p: Vec3 = [1, -2, 5];
      const dist = n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - 4;
      const r = point(p, m);
      expect(r[0]).toBeCloseTo(p[0] - 2 * dist * n[0], 5);
      expect(r[1]).toBeCloseTo(p[1] - 2 * dist * n[1], 5);
      expect(r[2]).toBeCloseTo(p[2] - 2 * dist * n[2], 5);
      expect(r[3]).toBeCloseTo(1, 6);
      // 4 along the normal from the origin is on the plane
      const on: Vec3 = [4 * n[0], 4 * n[1], 4 * n[2]];
      const same = point(on, m);
      for (let i = 0; i < 3; i++) expect(same[i]).toBeCloseTo(on[i], 5);
    });

    it("is its own inverse and has determinant −1", () => {
      const m = mirrorMatrix(plane, new Float32Array(16));
      const twice = mul(m, m);
      for (let i = 0; i < 16; i++) expect(twice[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 5);
      expect(det3(m)).toBeCloseTo(-1, 5);
    });

    it("writes and returns the given array", () => {
      const out = new Float32Array(16);
      expect(mirrorMatrix([0, 1, 0, 0], out)).toBe(out);
      expect(point([3, 5, 7], out).slice(0, 3)).toEqual([3, -5, 7]);
    });
  });

  describe("obliqueProjection", () => {
    for (const halfZ of [false, true]) {
      const near = halfZ ? 0 : -1;
      const label = halfZ ? "[0, 1]" : "[−1, 1]";
      const proj = perspective(1, 16 / 9, 0.1, 100, halfZ);

      // The scene the frame graph builds: a world mirror 0.02 lowered, seen by a rotated camera, through mirror × view.
      const worldMirror: Plane = [0, 1, 0, -1.5 + 0.02]; // y = 1.5, then the clip offset moves it down: y = 1.48
      const camera = rigid(0.4, [1, -3, 5]);
      const mirror = mirrorMatrix([0, 1, 0, -1.5], new Float32Array(16));
      const mirroredView = mul(mirror, camera);
      const viewPlane = planeToView(worldMirror, mirroredView);

      it(`${label}: points on the plane land on the near depth, behind it are clipped, in front are kept`, () => {
        const out = obliqueProjection(proj, viewPlane, halfZ, new Float32Array(16));
        // World points on y = 1.48, then into the mirrored view space.
        for (const [x, z] of [[0, 4], [2, 6], [-3, 9], [1, 12]]) {
          const q = point([x, 1.48, z], mirroredView);
          // the view plane is on the point's (view-space) plane, whatever the matrix route
          expect(viewPlane[0] * q[0] + viewPlane[1] * q[1] + viewPlane[2] * q[2] + viewPlane[3]).toBeCloseTo(0, 4);
          if (q[2] > 0.1) expect(ndc([q[0], q[1], q[2]], out)[2]).toBeCloseTo(near, 4);
        }
        // Front is the reflected scene: a world point above the mirror (kept) vs below it (behind the mirror).
        const above = point([0, 3, 6], mirroredView);
        const below = point([0, 0, 6], mirroredView);
        const cAbove = point([above[0], above[1], above[2]], out);
        const cBelow = point([below[0], below[1], below[2]], out);
        const inside = (c: number[]) => c[2] >= (halfZ ? 0 : -c[3]);
        // Both are in front of the camera for this scene; only the mirror's side differs.
        expect(above[2]).toBeGreaterThan(0.1);
        expect(below[2]).toBeGreaterThan(0.1);
        expect(inside(cBelow)).toBe(false);
        expect(inside(cAbove)).toBe(true);
      });

      it(`${label}: x and y project as before and the input is untouched`, () => {
        const before = Float32Array.from(proj);
        const out = obliqueProjection(proj, viewPlane, halfZ, new Float32Array(16));
        expect(Array.from(proj)).toEqual(Array.from(before));
        for (const v of [[0.3, -0.2, 5], [2, 1, 9], [-4, 3, 20]] as Vec3[]) {
          const a = point(v, proj);
          const b = point(v, out);
          expect(b[0]).toBe(a[0]);
          expect(b[1]).toBe(a[1]);
          expect(b[3]).toBe(a[3]);
        }
      });

      it(`${label}: the far plane still touches the frustum corner the plane leans toward`, () => {
        const out = obliqueProjection(proj, viewPlane, halfZ, new Float32Array(16));
        const sx = viewPlane[0] < 0 ? -1 : 1;
        const sy = viewPlane[1] < 0 ? -1 : 1;
        const far = 100;
        const corner: Vec3 = [(sx * far) / proj[0], (sy * far) / proj[5], far];
        expect(ndc(corner, out)[2]).toBeCloseTo(1, 4);
      });

      it(`${label}: a plane at the original near distance gives the original projection`, () => {
        const out = obliqueProjection(proj, [0, 0, 1, -0.1], halfZ, new Float32Array(16));
        for (let i = 0; i < 16; i++) expect(out[i]).toBeCloseTo(proj[i], 4);
      });

      it(`${label}: writes and returns out; a plane missing the frustum keeps the projection`, () => {
        const out = new Float32Array(16);
        expect(obliqueProjection(proj, viewPlane, halfZ, out)).toBe(out);
        const miss = obliqueProjection(proj, [0, 0, -1, -1], halfZ, new Float32Array(16));
        expect(Array.from(miss)).toEqual(Array.from(proj));
      });
    }

    it("is the same projection across both depth ranges for x, y and w", () => {
      const a = obliqueProjection(perspective(1, 1.5, 0.1, 50, false), [0.1, 0.9, 0.3, -2], false, new Float32Array(16));
      const b = obliqueProjection(perspective(1, 1.5, 0.1, 50, true), [0.1, 0.9, 0.3, -2], true, new Float32Array(16));
      for (const i of [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15]) expect(a[i]).toBeCloseTo(b[i], 5);
    });
  });

  describe("obliqueProjectionFor (reversed and standard depth)", () => {
    /** Babylon's reversed projections: [0, 1] `z' = w − z`, [−1, 1] `z' = −z` of the standard one. */
    const reversedOf = (p: Float32Array, halfZ: boolean): Float32Array => {
      const r = Float32Array.from(p);
      for (let c = 2; c < 16; c += 4) r[c] = halfZ ? p[c + 1] - p[c] : -p[c];
      return r;
    };
    const plane: Plane = [0.1, 0.8, 0.3, -2];
    for (const halfZ of [false, true]) {
      for (const reversed of [false, true]) {
        const label = `${halfZ ? "[0, 1]" : "[−1, 1]"}, ${reversed ? "reversed" : "standard"}`;
        const standard = perspective(1, 16 / 9, 0.1, 100, halfZ);
        const proj = reversed ? reversedOf(standard, halfZ) : standard;
        // The near depth is where the plane lands: 1 reversed (either range), else 0 or −1; the far depth the other end.
        const nearDepth = reversed ? 1 : halfZ ? 0 : -1;
        const farDepth = reversed ? (halfZ ? 0 : -1) : 1;

        it(`${label}: the plane lands on the near depth, the far corner on the far depth, behind the plane is clipped`, () => {
          const out = obliqueProjectionFor(proj, plane, halfZ, reversed, new Float32Array(16));
          // Points on the plane (in front of the eye).
          for (const [x, y] of [[0, 2], [1, 1], [-2, 0.5]]) {
            const z = (2 - plane[0] * x - plane[1] * y) / plane[2];
            expect(ndc([x, y, z], out)[2]).toBeCloseTo(nearDepth, 3);
          }
          const sx = plane[0] < 0 ? -1 : 1;
          const sy = plane[1] < 0 ? -1 : 1;
          expect(ndc([(sx * 100) / proj[0], (sy * 100) / proj[5], 100], out)[2]).toBeCloseTo(farDepth, 3);
          // In front of the plane (kept) and behind it (clipped), through the depth test each convention uses.
          const kept = point([0, 4, 6], out);
          const cut = point([0, 0, 3], out);
          const inside = (c: number[]) => (reversed ? c[2] <= c[3] : c[2] >= (halfZ ? 0 : -c[3]));
          expect(inside(kept)).toBe(true);
          expect(inside(cut)).toBe(false);
        });

        it(`${label}: x, y and w are the input's, and it is obliqueProjection where depth is standard`, () => {
          const out = obliqueProjectionFor(proj, plane, halfZ, reversed, new Float32Array(16));
          for (const i of [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15]) expect(out[i]).toBeCloseTo(proj[i], 6);
          if (!reversed) expect(Array.from(out)).toEqual(Array.from(obliqueProjection(proj, plane, halfZ, new Float32Array(16))));
        });
      }
    }

    it("reversed: obliqueProjection alone would put the plane at the far depth (why the depth is turned first)", () => {
      const proj = reversedOf(perspective(1, 1, 0.1, 100, true), true);
      const naive = obliqueProjection(proj, plane, true, new Float32Array(16));
      const z = (2 - plane[1] * 2) / plane[2];
      expect(ndc([0, 2, z], naive)[2]).not.toBeCloseTo(1, 2);
      expect(ndc([0, 2, z], obliqueProjectionFor(proj, plane, true, true, new Float32Array(16)))[2]).toBeCloseTo(1, 3);
    });

    it("writes and returns out, leaving the input as it was", () => {
      const proj = reversedOf(perspective(1, 1, 0.1, 100, false), false);
      const before = Array.from(proj);
      const out = new Float32Array(16);
      expect(obliqueProjectionFor(proj, plane, false, true, out)).toBe(out);
      expect(Array.from(proj)).toEqual(before);
    });
  });

  describe("takesProbe", () => {
    const flat = (m: Float32Array): PlanarSlab => ({ worldToLocal: m, halfWidth: 5, halfHeight: 2, influenceDepth: 0.5 });
    // identity: the mirror is world z = 0, 10 × 4 metres
    const slab = flat(rigid(0, [0, 0, 0]));

    it("takes a box inside, one crossing the edge or the depth, and not one past either", () => {
      expect(takesProbe(slab, [-1, -1, -0.2], [1, 1, 0.2])).toBe(true);
      expect(takesProbe(slab, [4, -1, 0], [8, 1, 0.1])).toBe(true); // crosses the right edge
      expect(takesProbe(slab, [-1, -1, 0.4], [1, 1, 3])).toBe(true); // reaches into the slab
      expect(takesProbe(slab, [-1, -1, 0.6], [1, 1, 3])).toBe(false); // past influenceDepth
      expect(takesProbe(slab, [-1, -1, -3], [1, 1, -0.6])).toBe(false);
      expect(takesProbe(slab, [5.1, -1, 0], [9, 1, 0.1])).toBe(false); // off the side
      expect(takesProbe(slab, [-1, 2.1, 0], [1, 4, 0.1])).toBe(false);
    });

    it("a rotated, translated probe", () => {
      // Probe node at (10, 0, 0) turned a quarter about Y: its local X is world −Z, its local Z (normal) is world +X.
      const node = rigid(Math.PI / 2, [10, 0, 0]);
      const worldToLocal = rigidInverse(node);
      const s = flat(worldToLocal);
      // Local (0,0,0.3) is a point 0.3 along the normal.
      const n = point([0, 0, 1], node);
      expect([n[0] - 10, n[2]].map((x) => Math.round(x))).toEqual([1, 0]); // the node's +Z is world +X, as the test assumes
      expect(takesProbe(s, [10.1, -1, -1], [10.3, 1, 1])).toBe(true);
      expect(takesProbe(s, [10.7, -1, -1], [11, 1, 1])).toBe(false);
      expect(takesProbe(s, [9, -1, 4], [11, 1, 4.5])).toBe(true); // 4.5 along world Z: inside the local half width of 5
      expect(takesProbe(s, [9, -1, 5.2], [11, 1, 6])).toBe(false);
      // A long box that stops 0.6 short of the plane.
      expect(takesProbe(s, [0, -1, -1], [9.4, 1, 1])).toBe(false);
    });

    it("a slab turned 45° about Y keeps its rectangle's edge", () => {
      const s = flat(rigidInverse(rigid(Math.PI / 4, [0, 0, 0])));
      const r = Math.SQRT1_2;
      const box = (along: number, h: number): [Vec3, Vec3] => [
        [along * r - h, -0.1, -along * r - h],
        [along * r + h, 0.1, -along * r + h],
      ];
      expect(takesProbe(s, ...box(4.9, 0.2))).toBe(true);
      expect(takesProbe(s, ...box(5.4, 0.2))).toBe(false);
    });
  });

  describe("takesProbeAt", () => {
    it("takes at maxRoughness, not above, and not facing away", () => {
      expect(takesProbeAt(0.5, 0.5, 0.2)).toBe(true);
      expect(takesProbeAt(0, 0.5, 1)).toBe(true);
      expect(takesProbeAt(0.51, 0.5, 0.2)).toBe(false);
      expect(takesProbeAt(0.2, 0.5, -0.1)).toBe(false);
      expect(takesProbeAt(0.2, 0.5, 0)).toBe(false);
    });
  });

  describe("planarMipK and planarMip", () => {
    it("k is the pixels one metre spans at one metre", () => {
      expect(planarMipK(1080, Math.PI / 2)).toBeCloseTo(540, 6);
      expect(planarMipK(480, 2 * Math.atan(0.5))).toBeCloseTo(480, 6);
    });

    it("is 0 for roughness 0, log2(1 + r²·d·k) otherwise, held to maxMip", () => {
      expect(planarMip(0, 50, 500, 8)).toBe(0);
      expect(planarMip(0.4, 2, 100, 8)).toBeCloseTo(Math.log2(1 + 0.16 * 2 * 100), 6);
      expect(planarMip(1, 1e6, 1e6, 7)).toBe(7);
      expect(planarMip(0.5, 0, 100, 7)).toBe(0);
      expect(planarMip(0.5, -3, 100, 7)).toBe(0);
    });
  });

  describe("planarMipCount", () => {
    it("goes down to a shorter side of 4 pixels, at least 1", () => {
      expect(planarMipCount(853, 480)).toBe(7); // the shorter side 480 → 240 → 120 → 60 → 30 → 15 → 7; the next is 3
      expect(planarMipCount(64, 64)).toBe(5);
      expect(planarMipCount(1024, 8)).toBe(2);
      expect(planarMipCount(1024, 4)).toBe(1);
      expect(planarMipCount(2, 2)).toBe(1);
      expect(planarMipCount(1, 900)).toBe(1);
    });
  });

  describe("rankProbes", () => {
    const cand = (screenArea: number, receiverShare = 1, inView = true, facesCamera = true): PlanarCandidate => ({ inView, facesCamera, screenArea, receiverShare });

    it("skips probes out of view or facing away, ranks by area × share, largest first", () => {
      const list = [cand(0.1), cand(0.9, 1, false), cand(0.5, 1, true, false), cand(0.3), cand(0.4, 0.5), cand(0.05, 1)];
      const out: number[] = [];
      const n = rankProbes(list, 8, out);
      expect(out.slice(0, n)).toEqual([3, 4, 0, 5]);
      // 0.4 × 0.5 = 0.2 ranks below 0.3 and above 0.1
      expect(n).toBe(4);
    });

    it("stops at max, with 0 rendering none, and keeps the best", () => {
      const list = [cand(0.1), cand(0.5), cand(0.3), cand(0.7)];
      const out: number[] = [];
      expect(rankProbes(list, 2, out)).toBe(2);
      expect(out.slice(0, 2)).toEqual([3, 1]);
      expect(rankProbes(list, 0, out)).toBe(0);
      expect(rankProbes([], 3, out)).toBe(0);
      expect(rankProbes(list, 10, out)).toBe(4);
      expect(out.slice(0, 4)).toEqual([3, 1, 2, 0]);
    });

    it("keeps ties in the candidates' order, also against a full list", () => {
      const list = [cand(0.2), cand(0.2), cand(0.2), cand(0.2)];
      const out: number[] = [];
      expect(rankProbes(list, 3, out)).toBe(3);
      expect(out.slice(0, 3)).toEqual([0, 1, 2]);
      const mixed = [cand(0.2), cand(0.5), cand(0.2), cand(0.5)];
      expect(rankProbes(mixed, 4, out)).toBe(4);
      expect(out.slice(0, 4)).toEqual([1, 3, 0, 2]);
    });

    it("allocates nothing once out is long enough, and leaves the candidates alone", () => {
      const list = [cand(0.1), cand(0.5), cand(0.3)];
      const out = [0, 0, 0, 0];
      rankProbes(list, 3, out);
      expect(out.length).toBe(4);
      expect(list.map((c) => c.screenArea)).toEqual([0.1, 0.5, 0.3]);
    });
  });

  describe("planarRendersOnFrame", () => {
    it("ranks 0–1 every frame, later ranks on alternate frames, neighbours alternating", () => {
      for (let f = 0; f < 6; f++) {
        expect(planarRendersOnFrame(0, f)).toBe(true);
        expect(planarRendersOnFrame(1, f)).toBe(true);
        expect(planarRendersOnFrame(2, f)).toBe(f % 2 === 0);
        expect(planarRendersOnFrame(3, f)).toBe(f % 2 === 1);
        expect(planarRendersOnFrame(4, f)).toBe(f % 2 === 0);
      }
    });
  });

  describe("planarViewSize", () => {
    it("every PlanarResolution, the tier scale for tier, rounded and at least 1", () => {
      const out = [0, 0];
      const expected: Record<PlanarResolution, [number, number]> = { tier: [640, 360], quarter: [480, 270], half: [960, 540], full: [1920, 1080] };
      for (const r of PLANAR_RESOLUTIONS) {
        planarViewSize(1920, 1080, r, r === "tier" ? 1 / 3 : 0.9, out);
        expect(out).toEqual(expected[r]);
      }
      planarViewSize(1707, 960, "tier", 0.5, out);
      expect(out).toEqual([854, 480]);
      planarViewSize(1, 2, "quarter", 0.5, out);
      expect(out).toEqual([1, 1]);
      planarViewSize(100, 100, "tier", 0, out);
      expect(out).toEqual([1, 1]);
    });
  });
});
