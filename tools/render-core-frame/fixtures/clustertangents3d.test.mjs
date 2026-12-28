// The clustertangents3d fixture (the vertex seam, K18): its committed files are the script's, its layout holds, its
// model's stored tangent frame is a quarter turn from the one its UVs give (read back from the file), and the cluster
// mesh the export builds from it keeps the tangent stream.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, IMPORT, MODEL, builtBall, differences, layoutProblems, objects } from "./clustertangents3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");

/** The model file's attributes and indices, decoded: `{ POSITION: [[x, y, z], …], …, indices }`, and its JSON. */
function model() {
  const doc = JSON.parse(read(MODEL));
  const bytes = Uint8Array.from(Buffer.from(doc.buffers[0].uri.split(",")[1], "base64"));
  const get = (index) => {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView], size = a.type === "SCALAR" ? 1 : Number(a.type.slice(3));
    const array = a.componentType === 5126 ? new Float32Array(bytes.buffer, view.byteOffset, a.count * size) : new Uint16Array(bytes.buffer, view.byteOffset, a.count);
    return size === 1 ? [...array] : Array.from({ length: a.count }, (_, i) => [...array.subarray(i * size, (i + 1) * size)]);
  };
  const primitive = doc.meshes[0].primitives[0];
  return { doc, indices: get(primitive.indices), ...Object.fromEntries(Object.entries(primitive.attributes).map(([k, i]) => [k, get(i)])) };
}

const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => a.map((v) => v / Math.hypot(...a));

test("clustertangents3d: the committed files are the script's (node tools/render-core-frame/fixtures/clustertangents3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("clustertangents3d: the layout holds, with a mirrored ball; one moved out of the frame, or none mirrored, does not", () => {
  assert.deepEqual(layoutProblems(), []);
  const list = objects();
  const problems = layoutProblems([{ ...list[0], position: [-30, 0.8, 0] }, list[1]]);
  assert.ok(problems.some((p) => /bumped-plain leaves the frame/.test(p)), problems.join("; "));
  assert.ok(problems.includes("no ball is mirrored"), problems.join("; "));
});

test("clustertangents3d: the stored tangent is a unit vector across the normal, a quarter turn from the UVs' own", () => {
  const m = model();
  assert.deepEqual(Object.keys(m.doc.meshes[0].primitives[0].attributes), ["POSITION", "NORMAL", "TEXCOORD_0", "TANGENT"]);
  assert.equal(m.doc.materials[0].normalTexture.index, 0);
  for (let v = 0; v < m.TANGENT.length; v++) {
    const t = m.TANGENT[v];
    assert.ok(Math.abs(Math.hypot(t[0], t[1], t[2]) - 1) < 1e-3 && Math.abs(dot(t, m.NORMAL[v])) < 1e-3 && t[3] === -1, `vertex ${v}: ${t}`);
  }
  let triangles = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = m.indices.slice(i, i + 3);
    const e1 = sub(m.POSITION[b], m.POSITION[a]), e2 = sub(m.POSITION[c], m.POSITION[a]);
    const u1 = sub(m.TEXCOORD_0[b], m.TEXCOORD_0[a]), u2 = sub(m.TEXCOORD_0[c], m.TEXCOORD_0[a]);
    const det = u1[0] * u2[1] - u2[0] * u1[1];
    if (Math.abs(det) < 1e-9) continue;
    // the direction u grows in over the triangle (what a frame made from the derivatives calls the tangent), and v
    const along = unit(e1.map((x, k) => (x * u2[1] - e2[k] * u1[1]) / det)), up = unit(e2.map((x, k) => (x * u1[0] - e1[k] * u2[0]) / det));
    for (const corner of [a, b, c]) {
      if (Math.abs(m.NORMAL[corner][1]) > 0.999) continue; // a pole: every direction round it meets there
      assert.ok(Math.abs(dot(m.TANGENT[corner], along)) < 0.25, `triangle ${i / 3}, corner ${corner}: the stored tangent runs along u`);
      // v runs down the ball and the UV frame's bitangent up the texture: the stored tangent is that bitangent
      assert.ok(dot(m.TANGENT[corner], up) < -0.9, `triangle ${i / 3}, corner ${corner}: ${dot(m.TANGENT[corner], up)}`);
    }
    triangles++;
  }
  assert.ok(triangles > 900, `${triangles} triangles looked at`);
});

test("clustertangents3d: the export builds a cluster mesh that keeps the tangent stream", async () => {
  assert.deepEqual(JSON.parse(read(`${MODEL}.meta.json`)), IMPORT);
  assert.equal(IMPORT.clusters.attributes, true);
  const mesh = await builtBall();
  // models/clusters/types.ts `CLUSTER_STREAM`: NORMAL 1, TANGENT 2, UV 4
  assert.equal(mesh.streams & 7, 7, `streams ${mesh.streams}`);
  assert.ok(mesh.pageBytes.length > 0, "no page");
}, 120_000);

test("clustertangents3d: the README names every ball and gives the harness's commands", () => {
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.id}\``)).map((o) => o.id), []);
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/clustertangents3d/);
});
