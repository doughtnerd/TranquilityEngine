// The scene reference's rays (task H6): a ray against each built-in shape, each map's encoding and bias, culling,
// cutouts, mirrored casters and the stored row order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UP, add, lookAtLH, multiply, orthoOffCenterLH, perspectiveFovLH, worldMatrix } from "./matrix.mjs";
import { SNAP_TEXELS, biasedVertices, castMap, halfStep, meshSurfaces, rayTriangle, sampleAlpha, toHalf } from "./rays.mjs";
import { lightDirection } from "./views.mjs";

const { builtinMeshData } = await import(new URL("../../../src/engine/scene/builtinMeshes.ts", import.meta.url).href);

/** An orthographic view from `eye` along `dir`, `half` metres each way, depth 0 to `depth`. */
function ortho(eye, dir, half, depth) {
  const d = lightDirection(dir);
  return multiply(lookAtLH(eye, add(eye, d), UP), orthoOffCenterLH(-half, half, -half, half, 0, depth));
}

/** A caster of built-in mesh `name` at `position`, scaled by `s`, turned by `q`. */
function caster(name, { position = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1], id = 0, twoSided = false, cutout = null } = {}) {
  const d = builtinMeshData(name);
  return { id, positions: d.positions, normals: d.normals, uvs: d.uvs, indices: d.indices, world: worldMatrix(position, q, s), twoSided, cutout };
}

const plain = (transform, extra = {}) => ({ transform, encoding: "plain", depthBias: 0, normalBias: 0, light: { direction: [0, 0, 1] }, ...extra });
const centre = (r, w) => r.depth[((w - 1) / 2) * w + (w - 1) / 2];

test("a ray meets a triangle inside and on its edges, not outside it", () => {
  const a = [0, 0, 0], b = [1, 0, 0], c = [0, 1, 0];
  assert.ok(Math.abs(rayTriangle([0.25, 0.25, -1], [0, 0, 1], a, b, c).t - 1) < 1e-12);
  assert.ok(rayTriangle([0.5, 0.5, -1], [0, 0, 1], a, b, c), "on the long edge");
  assert.equal(rayTriangle([0.6, 0.6, -1], [0, 0, 1], a, b, c), null);
  assert.equal(rayTriangle([0.2, 0.2, -1], [1, 0, 0], a, b, c), null, "parallel");
});

test("each built-in shape's near side, seen along +Z from 10 m (depth 0 to 20 m, so 9.5 m is 0.475)", () => {
  const view = plain(ortho([0, 0, -10], [0, 0, 1], 1.35, 20));
  // the cube, sphere, capsule and cylinder each have a vertex or a face at z −0.5 on the axis
  for (const name of ["cube", "sphere", "capsule", "cylinder"]) {
    const r = castMap(view, [caster(name)], 9, 9);
    assert.ok(Math.abs(centre(r, 9) - 0.475) < 1e-6, `${name}: ${centre(r, 9)}`);
    assert.equal(r.id[40], 0);
  }
  // the quad faces −Z (towards a camera in front of it): its plane at z 0
  assert.ok(Math.abs(centre(castMap(view, [caster("quad")], 9, 9), 9) - 0.5) < 1e-6);
  // the plane lies flat: seen edge on from 5 cm above it, nothing
  assert.equal(castMap(plain(ortho([0, 0.05, -10], [0, 0, 1], 1.35, 20)), [caster("plane")], 9, 9).id.filter((i) => i >= 0).length, 0);
});

test("the ground plane seen from above, and the sphere's facets within a chord of the round sphere", () => {
  const down = plain(ortho([0, 10, 0], [0, -1, 0], 4, 20));
  assert.ok(Math.abs(centre(castMap(down, [caster("plane")], 9, 9), 9) - 0.5) < 1e-6, "the plane at y 0: 10 m down");
  // off the axis the rays meet the engine's 32 × 16 facets, inside the round sphere and never more than r (1 −
  // cos(π / 16)) from it (a facet spans π / 16 of latitude and of longitude): the triangles, not a round sphere
  const side = plain(ortho([0, 0, -10], [0, 0, 1], 0.5, 20));
  const r = castMap(side, [caster("sphere")], 21, 21);
  for (let row = 0; row < 21; row++) {
    for (let col = 0; col < 21; col++) {
      const x = (((col + 0.5) * 2) / 21 - 1) * 0.5, y = (((row + 0.5) * 2) / 21 - 1) * 0.5;
      if (x * x + y * y > 0.2) continue;
      const round = (10 - Math.sqrt(0.25 - x * x - y * y)) / 20;
      const got = r.depth[row * 21 + col];
      assert.ok(got >= round - 1e-9 && got - round <= (0.5 * (1 - Math.cos(Math.PI / 16))) / 20 + 1e-9, `(${x}, ${y}): ${got} against ${round}`);
    }
  }
});

test("rows are stored upside down (FLIP_Y): row 0 holds the view's bottom", () => {
  const r = castMap(plain(ortho([0, 0, -10], [0, 0, 1], 2, 20)), [caster("cube", { position: [0, 1.2, 0], s: [0.5, 0.5, 0.5] })], 8, 8);
  const rows = [...new Set([...r.id].map((v, i) => (v >= 0 ? Math.floor(i / 8) : -1)).filter((v) => v >= 0))];
  assert.ok(rows.every((row) => row >= 6), `the cube above the centre lands in rows ${rows}`);
});

test("back faces are culled unless the material is two-sided", () => {
  const behind = plain(ortho([0, 0, 10], [0, 0, -1], 1, 20));
  assert.equal(castMap(behind, [caster("quad")], 9, 9).id[40], -1, "the quad's back, one-sided");
  assert.equal(castMap(behind, [caster("quad", { twoSided: true })], 9, 9).id[40], 0, "two-sided");
  // a box seen from outside shows its near face, not its far one
  const r = castMap(behind, [caster("cube")], 9, 9);
  assert.ok(Math.abs(centre(r, 9) - 0.475) < 1e-6);
});

test("a mirrored caster (scale −1 in x) casts the same depth as the unmirrored one", () => {
  const view = plain(ortho([0.3, 0.2, -10], [0.2, -0.1, 1], 1.2, 20));
  const a = castMap(view, [caster("cube", { q: [0, 0.258819, 0, 0.965926] })], 33, 33), b = castMap(view, [caster("cube", { q: [0, 0.258819, 0, 0.965926], s: [-1, 1, 1] })], 33, 33);
  for (let i = 0; i < a.depth.length; i++) assert.ok(Math.abs(a.depth[i] - b.depth[i]) < 1e-9, `texel ${i}`);
});

test("a sun's maps clamp to 0..1; a cascade adds 1.5 depth biases, a plain map half of one", () => {
  const t = ortho([0, 0, -10], [0, 0, 1], 1, 20);
  const bias = Math.fround(0.0005);
  assert.ok(Math.abs(centre(castMap({ ...plain(t), encoding: "cascade", depthBias: bias }, [caster("cube")], 9, 9), 9) - (0.475 + 1.5 * bias)) < 1e-7);
  assert.ok(Math.abs(centre(castMap({ ...plain(t), depthBias: bias }, [caster("cube")], 9, 9), 9) - (0.475 + 0.5 * bias)) < 1e-7);
  // a caster before the near plane (between the light and the box): 0 in both (a plain map clipped it until S5)
  const before = [caster("cube", { position: [0, 0, -12] })];
  assert.equal(centre(castMap({ ...plain(t), encoding: "cascade" }, before, 9, 9), 9), 0);
  const map = castMap(plain(t), before, 9, 9);
  assert.equal(centre(map, 9), 0);
  assert.equal(map.id[40], 0);
});

test("a spot map holds z / w plus half the depth bias; a point face the biased distance as a half float", () => {
  const view = lookAtLH([0, 0, -2], [0, 0, 0], UP);
  const proj = perspectiveFovLH(Math.PI / 2, 1, 0.05, 7);
  const t = multiply(view, proj);
  const bias = Math.fround(0.0005);
  const spot = castMap({ transform: t, encoding: "spot", depthBias: bias, normalBias: 0, light: { position: [0, 0, -2] } }, [caster("cube")], 9, 9);
  // the cube's near face at 1.5 m: z / w of PerspectiveFovLH, half-Z: (f / (f − n)) (1 − n / d)
  const zw = (7 / (7 - 0.05)) * (1 - 0.05 / 1.5);
  assert.ok(Math.abs(centre(spot, 9) - (zw + 0.5 * bias)) < 1e-6, `${centre(spot, 9)} against ${zw + 0.5 * bias}`);
  const point = castMap({ transform: t, encoding: "point", depthBias: bias, normalBias: 0, light: { position: [0, 0, -2] }, near: 0.05, far: 7 }, [caster("cube")], 9, 9);
  const want = toHalf((1.5 + 0.05) / (0.05 + 7) + bias);
  assert.equal(centre(point, 9), want);
  assert.equal(toHalf(want), want, "a half float");
});

test("the normal bias moves a vertex against its normal by the bias times the sine of its angle to the light", () => {
  const cube = caster("cube");
  const sun = biasedVertices(cube, 0.1, { direction: [0, -1, 0] });
  const plainV = biasedVertices(cube, 0, { direction: [0, -1, 0] });
  for (let v = 0; v < sun.p.length / 3; v++) {
    const n = [sun.n[v * 3], sun.n[v * 3 + 1], sun.n[v * 3 + 2]];
    const moved = [0, 1, 2].map((a) => sun.p[v * 3 + a] - plainV.p[v * 3 + a]);
    // a face looking at the sun (normal ±y) does not move; a side face (sine 1) moves 0.1 inwards
    const expected = Math.abs(n[1]) > 0.5 ? [0, 0, 0] : n.map((c) => -0.1 * c);
    moved.forEach((m, a) => assert.ok(Math.abs(m - expected[a]) < 1e-7, `vertex ${v}: ${moved} against ${expected}`));
  }
  // toward a local light's position: the vertex's own direction to it
  const local = biasedVertices(cube, 0.1, { position: [0, 0, -10] });
  assert.ok(local.p.some((x, i) => Math.abs(x - plainV.p[i]) > 0.01));
});

test("a cutout discards where its texture's alpha is under the cutoff", () => {
  // a 2 × 2 texture: opaque on the left column, clear on the right
  const image = { width: 2, height: 2, rgba: Uint8Array.from([255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0]) };
  assert.ok(sampleAlpha(image, 0.25, 0.5) > 0.99 && sampleAlpha(image, 0.75, 0.5) < 0.01 && Math.abs(sampleAlpha(image, 0.5, 0.5) - 0.5) < 1e-9);
  const view = plain(ortho([0, 0, -10], [0, 0, 1], 0.5, 20));
  const r = castMap(view, [caster("quad", { cutout: { image, cutoff: 0.5 } })], 8, 8);
  // the quad's u runs with x: the opaque half on one side only
  const cols = (c) => [...Array(8).keys()].map((row) => r.id[row * 8 + c]);
  assert.ok(cols(1).every((i) => i === 0) !== cols(6).every((i) => i === 0), "one side cut, the other kept");
});

test("half floats: the nearest, and the step", () => {
  assert.equal(toHalf(1), 1);
  assert.equal(toHalf(0.333333), 0.333251953125);
  assert.equal(halfStep(0.75), 2 ** -11);
  assert.equal(halfStep(0.3), 2 ** -12);
});

// H6's GPU run on shadows3d: off texels the two renderers agreed on, on faces nearly edge-on to the sun, at a sphere's
// silhouette and at boxes' creases. What a rasteriser may write once it has snapped the corners (SNAP_TEXELS).
test("the snap: a face edge-on to the light may be a slope times the snap off its exact depth", () => {
  // a 2 m cube turned 80° about y, seen along +Z: its two visible faces at 10° and 80° to the view, the steep one's
  // depth slope large; 64 texels over 4 m
  const view = plain(ortho([0, 0, -10], [0, 0, 1], 2, 20));
  const r = castMap(view, [caster("cube", { s: [2, 2, 2], q: [0, Math.sin((40 * Math.PI) / 180), 0, Math.cos((40 * Math.PI) / 180)] })], 64, 64);
  let steep = 0;
  for (let k = 0; k < 64 * 64; k++) {
    if (r.id[k] < 0) continue;
    assert.ok(r.low[k] <= r.depth[k] && r.depth[k] <= r.high[k], `texel ${k}`);
    // inside a face, away from its edges: exactly a slope times the snap either way
    // inside the steep face (about 0.018 a texel: tan 80° × 1/16 m over 20 m), away from its edges: exactly its slope
    // times the snap either way
    if (r.high[k] < 1 && r.slope[k] > 0.01 && Math.abs(r.high[k] - r.depth[k] - r.slope[k] * SNAP_TEXELS) < 1e-12 && Math.abs(r.depth[k] - r.low[k] - r.slope[k] * SNAP_TEXELS) < 1e-12) steep++;
  }
  assert.ok(steep > 10, `${steep} steep texels`);
  assert.equal(SNAP_TEXELS, 1 / 512);
});

test("the snap: a texel centre within the snap of an edge may be left clear, or take the face beside it at a crease", () => {
  // a 1 m quad facing the view exactly 8 texels wide over 16: its edges on texel boundaries at x 4 and 12; the edge
  // texels' centres are half a texel inside, far from the snap; moved by a 2000th of a texel, a centre is within it
  const view = plain(ortho([0, 0, -10], [0, 0, 1], 1, 20));
  const shift = 1 / 2000, w = 16;
  // the quad's right edge at x = 0.5 m moved so it passes 1/2000 texel right of a column's centre (column 11.5 → x
  // = (11.5 + 1/2000) / 8 − 1 m)
  const right = (11.5 + shift) / 8 - 1, s = right + 0.5;
  const r = castMap(view, [caster("quad", { position: [(right - 0.5) / 2 + 0, 0, 0], s: [s, 1, 1], q: [0, 1, 0, 0], twoSided: true })], w, w);
  const k = 8 * w + 11; // the column whose centre the edge just covers
  assert.equal(r.id[k], 0, "the ray finds the quad at the column's centre");
  assert.equal(r.high[k], 1, "a rasteriser may leave it clear");
  assert.ok(Math.abs(r.low[k] - 0.5) < 1e-6);
  const inside = 8 * w + 8;
  assert.ok(r.high[inside] < 1, "well inside: surely covered");
  // a box's faces are surfaces of their own (the normal bias moves them apart); a sphere's triangles are one surface
  assert.equal(new Set(meshSurfaces(builtinMeshData("cube").indices)).size, 6);
  assert.equal(new Set(meshSurfaces(builtinMeshData("sphere").indices)).size, 1);
});
