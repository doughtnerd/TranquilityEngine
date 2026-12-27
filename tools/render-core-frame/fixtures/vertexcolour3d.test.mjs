// The vertexcolour3d fixture (task D3′): its committed files are the script's, its layout holds, and its models carry
// the streams the README says, with a tangent frame that is glTF's: read back from the files, not from the script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, MODELS, differences, layoutProblems, objects } from "./vertexcolour3d.mjs";

/** A model file's attributes and indices, decoded: `{ POSITION: [[x, y, z], …], …, indices }`, and its JSON. */
function model(name) {
  const doc = JSON.parse(readFileSync(join(FIXTURE_DIR, "models", `${name}.gltf`), "utf8"));
  const bytes = Uint8Array.from(Buffer.from(doc.buffers[0].uri.split(",")[1], "base64"));
  const read = (index) => {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView], size = a.type === "SCALAR" ? 1 : Number(a.type.slice(3));
    const array = a.componentType === 5126 ? new Float32Array(bytes.buffer, view.byteOffset, a.count * size) : new Uint16Array(bytes.buffer, view.byteOffset, a.count);
    return size === 1 ? [...array] : Array.from({ length: a.count }, (_, i) => [...array.subarray(i * size, (i + 1) * size)]);
  };
  const primitive = doc.meshes[0].primitives[0];
  return { doc, indices: read(primitive.indices), ...Object.fromEntries(Object.entries(primitive.attributes).map(([k, i]) => [k, read(i)])) };
}

const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

test("vertexcolour3d: the committed files are the script's (node tools/render-core-frame/fixtures/vertexcolour3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("vertexcolour3d: the layout holds, and a ball moved out of the frame or into another does not", () => {
  assert.deepEqual(layoutProblems(), []);
  const list = objects();
  const problems = layoutProblems([{ ...list[0], position: [-30, 0.3, 0] }, { ...list[2], position: list[1].position }, ...list.slice(1)]);
  assert.ok(problems.some((p) => /row-0 leaves the frame/.test(p)), problems.join("; "));
  assert.ok(problems.some((p) => /row-2 and row-1 overlap/.test(p)), problems.join("; "));
});

test("vertexcolour3d: each model carries its streams, its triangles wound counter-clockwise from outside", () => {
  assert.deepEqual(Object.keys(MODELS), ["coloured", "tangents", "cutout"]);
  for (const name of Object.keys(MODELS)) {
    const m = model(name);
    for (const stream of ["COLOR_0", "TEXCOORD_1"]) assert.equal(m[stream].length, m.POSITION.length, `${name}: ${stream}`);
    assert.equal(m.TANGENT !== undefined, name === "tangents");
    assert.ok(m.COLOR_0.some((c) => c[0] > 0.9 && c[1] < 0.2) && m.COLOR_0.some((c) => c[2] > 0.9 && c[0] < 0.2), `${name}: colours`);
    assert.notDeepEqual(m.TEXCOORD_1, m.TEXCOORD_0);
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = m.indices.slice(t, t + 3).map((i) => m.POSITION[i]);
      assert.ok(dot(cross(sub(b, a), sub(c, a)), a) > 0, `${name}: triangle ${t / 3}`);
    }
  }
  assert.equal(model("cutout").doc.materials[0].alphaMode, "MASK");
});

test("vertexcolour3d: a tangent runs along +u and cross(normal, tangent) * w up the texture (glTF: against v), in every triangle", () => {
  const m = model("tangents");
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = m.indices.slice(t, t + 3);
    const e1 = sub(m.POSITION[b], m.POSITION[a]), e2 = sub(m.POSITION[c], m.POSITION[a]);
    const [u1, v1] = sub(m.TEXCOORD_0[b], m.TEXCOORD_0[a]), [u2, v2] = sub(m.TEXCOORD_0[c], m.TEXCOORD_0[a]);
    const det = u1 * v2 - u2 * v1;
    const du = e1.map((e, k) => (e * v2 - e2[k] * v1) / det), dv = e1.map((e, k) => (e2[k] * u1 - e * u2) / det);
    for (const i of [a, b, c]) {
      const n = m.NORMAL[i], tan = m.TANGENT[i];
      assert.ok(Math.abs(dot(n, tan.slice(0, 3))) < 1e-4 && Math.abs(Math.hypot(...tan.slice(0, 3)) - 1) < 1e-4);
      assert.ok(dot(tan.slice(0, 3), du) > 0, `triangle ${t / 3}: along u`);
      if (Math.abs(n[1]) < 0.999) assert.ok(dot(cross(n, tan.slice(0, 3)).map((x) => x * tan[3]), dv) < 0, `triangle ${t / 3}: up the texture`);
    }
  }
});
