// Plain glTF meshes for the tech demo's tools: a binary writer and reader (positions, normals, UVs, 16- or 32-bit
// indices; no material, no compression), area-weighted vertex normals, and the eyeball mesh the `eye` shader wants
// (ADR 0691 §4: UV (0.5, 0.5) at the pupil). Used by materials.mjs (station 4's bakes) and prepare-assets.mjs (the
// MakeHuman head, through makehuman.mjs).

/**
 * A .glb with one mesh of one triangle primitive: `positions`, `normals` (xyz), `uvs` (uv), `indices`; `copyright` in
 * its asset block, `extras` on its node (values a later tool reads back with `readGlb`).
 */
export function glb(name, positions, normals, uvs, indices, { copyright, extras } = {}) {
  const parts = [], views = [];
  let offset = 0;
  const push = (array, target) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    parts.push(bytes);
    offset += bytes.length;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) parts.push(Buffer.alloc(pad)), (offset += pad);
    return views.length - 1;
  };
  const count = positions.length / 3;
  const wide = count > 65535;
  const idx = wide ? Uint32Array.from(indices) : Uint16Array.from(indices);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], positions[i * 3 + k])), (max[k] = Math.max(max[k], positions[i * 3 + k]));
  const accessors = [
    { bufferView: push(Float32Array.from(positions), 34962), componentType: 5126, count, type: "VEC3", min, max },
    { bufferView: push(Float32Array.from(normals), 34962), componentType: 5126, count, type: "VEC3" },
    { bufferView: push(Float32Array.from(uvs), 34962), componentType: 5126, count, type: "VEC2" },
    { bufferView: push(idx, 34963), componentType: wide ? 5125 : 5123, count: idx.length, type: "SCALAR" },
  ];
  const json = {
    asset: { version: "2.0", generator: "Myco tech demo tools (meshkit.mjs)", ...(copyright ? { copyright } : {}) },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0, ...(extras ? { extras } : {}) }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };
  let text = Buffer.from(JSON.stringify(json), "utf8");
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const chunk = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.write(type, 4, "ascii");
    return Buffer.concat([h, data]);
  };
  return new Uint8Array(Buffer.concat([header, chunk("JSON", text), chunk("BIN\0", bin)]));
}

/** The first primitive of a .glb written by `glb` (plain accessors): positions, normals, UVs, indices, its node's extras. */
export function readGlb(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + len).toString("utf8"));
  const binLen = b.readUInt32LE(20 + len);
  const bin = b.subarray(28 + len, 28 + len + binLen);
  const read = (index) => {
    const a = json.accessors[index];
    const view = json.bufferViews[a.bufferView];
    const Arr = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return Arr.from(new Arr(bin.buffer.slice(bin.byteOffset + start, bin.byteOffset + start + a.count * n * Arr.BYTES_PER_ELEMENT)));
  };
  const prim = json.meshes[0].primitives[0];
  return { positions: read(prim.attributes.POSITION), normals: read(prim.attributes.NORMAL), uvs: read(prim.attributes.TEXCOORD_0), indices: Uint32Array.from(read(prim.indices)), extras: json.nodes[0].extras ?? {} };
}

/** Vertex normals from area-weighted face normals. */
export function vertexNormals(positions, indices) {
  const nrm = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) (nrm[v * 3] += nx), (nrm[v * 3 + 1] += ny), (nrm[v * 3 + 2] += nz);
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    (nrm[i] /= l), (nrm[i + 1] /= l), (nrm[i + 2] /= l);
  }
  return nrm;
}

/** The eyeball's radius (m). */
export const EYE_RADIUS = 0.012;
/** The iris edge's UV radius for an iris edge `irisAngle` degrees from the pupil (θ/π · 0.5). */
export const irisUv = (irisAngle) => +((irisAngle / 180) * 0.5).toFixed(4);

/**
 * The eyeball: a 12 mm sphere looking along +Z with a cornea bulge 0.7 mm proud at the apex over an iris whose edge is
 * `irisAngle` degrees from the pupil; UVs an azimuthal equidistant projection about the pupil, so UV (0.5, 0.5) is the
 * pupil and the UV radius grows with the angle from it (`irisUv`). Vertex 0 is the pupil. Returns
 * { positions, uvs, indices } (normals: `vertexNormals`, after any reshaping).
 */
export function eyeball({ irisAngle = 31, rings = 48, sectors = 64 } = {}) {
  const pos = [], uv = [], idx = [];
  const radius = (theta) => {
    const c = theta / ((irisAngle + 6) * (Math.PI / 180));
    return EYE_RADIUS + (c < 1 ? 0.0007 * Math.cos((c * Math.PI) / 2) ** 2 : 0);
  };
  pos.push(0, 0, radius(0)), uv.push(0.5, 0.5);
  for (let r = 1; r < rings; r++) {
    const theta = (r / rings) * Math.PI, rad = radius(theta), rho = (theta / Math.PI) * 0.5;
    for (let s = 0; s < sectors; s++) {
      const phi = (s / sectors) * 2 * Math.PI;
      pos.push(rad * Math.sin(theta) * Math.cos(phi), rad * Math.sin(theta) * Math.sin(phi), rad * Math.cos(theta));
      uv.push(0.5 + rho * Math.cos(phi), 0.5 - rho * Math.sin(phi));
    }
  }
  const back = pos.length / 3;
  pos.push(0, 0, -EYE_RADIUS), uv.push(0.5, 1); // unseen: the back of the eye
  const ring = (r, s) => 1 + (r - 1) * sectors + (s % sectors);
  // Triangles wind counter-clockwise seen from outside (glTF's front face).
  for (let s = 0; s < sectors; s++) idx.push(0, ring(1, s), ring(1, s + 1));
  for (let r = 1; r < rings - 1; r++)
    for (let s = 0; s < sectors; s++) idx.push(ring(r, s), ring(r + 1, s), ring(r + 1, s + 1), ring(r, s), ring(r + 1, s + 1), ring(r, s + 1));
  for (let s = 0; s < sectors; s++) idx.push(ring(rings - 1, s), back, ring(rings - 1, s + 1));
  return { positions: Float32Array.from(pos), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx) };
}
