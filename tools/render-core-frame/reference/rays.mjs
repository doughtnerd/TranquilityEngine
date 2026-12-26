// The scene reference's rays (task H6, ruling R107): the depth each texel of a shadow map must hold, found by a ray
// through the texel's centre against the casters' triangles, and written in the map's own encoding. Owes nothing to
// either renderer: the triangles are the engine's built-in meshes (`src/engine/scene/builtinMeshes.ts`, the data the
// engine uploads), the view is reference/views.mjs's, and the encoding is what the core's caster shaders state:
//
// - the normal bias (`native/render/shaders/caster.wgsl` 97 to 106, `local_caster.wgsl` 112 to 121): each vertex moved
//   against its normal (the world matrix's axes over their squared lengths, normalised) by the normal bias times the
//   sine of its angle to the light (a sun's direction; a local light's position from the vertex);
// - a cascade (caster.wgsl 111 and 203 to 204, `DEPTH_CLAMP`, min z 0, max z 1): `clamp(z + 1.5 × depth bias, 0, 1)`,
//   the vertex's half bias and the fragment's whole one; casters before the near plane clamp to 0;
// - a plain map and a spot map (caster.wgsl 111, local_caster.wgsl 128): the clip depth `z / w + 0.5 × depth bias`,
//   clipped to 0..1;
// - a point face (local_caster.wgsl 95 to 99, 217): red = `(|p - light| + near) / (near + far) + depth bias`, `p` the
//   normal-biased point, stored as a half float; the face's depth test keeps the nearest;
// - back faces culled unless the material is two-sided; a cutout discards where its texture's alpha (sampled bilinearly,
//   no mips) is under the cutoff; every map cleared to 1.
//
// Rows: the core draws every map upside down (`cascade_flags::FLIP_Y`: `position.y *= -1`), so stored row r holds clip
// y `(r + 0.5) × 2 / height − 1` (row 0 at clip y −1), column c clip x `(c + 0.5) × 2 / width − 1`.
import { add, cross, dot, invert, length, normalize, scale, sub, transformClip } from "./matrix.mjs";

/** The encodings (each map kind's): `cascade`, `plain`, `spot`, `point`. */
export const ENCODINGS = Object.freeze(["cascade", "plain", "spot", "point"]);

/**
 * A caster's triangles in the world for one view: `object` (`{ positions, normals, uvs, indices, world }`, the mesh in
 * its own space and its f32 world matrix in Babylon's layout), moved by the normal bias `normalBias` toward `light`
 * (`{ direction }` for a sun: the way its light travels; `{ position }` for a local light). Returns `{ p, n }`: world
 * positions and world normals, three numbers a vertex.
 */
export function biasedVertices(object, normalBias, light) {
  const { positions: pos, normals: nor, world: m } = object;
  const count = pos.length / 3;
  const p = new Float64Array(count * 3), n = new Float64Array(count * 3);
  const axes = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
  const len2 = axes.map((a) => dot(a, a));
  const toLightSun = light.direction ? normalize(scale(light.direction, -1)) : null;
  for (let v = 0; v < count; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    let at = [x * m[0] + y * m[4] + z * m[8] + m[12], x * m[1] + y * m[5] + z * m[9] + m[13], x * m[2] + y * m[6] + z * m[10] + m[14]];
    const k = [nor[v * 3] / len2[0], nor[v * 3 + 1] / len2[1], nor[v * 3 + 2] / len2[2]];
    const normal = normalize(add(add(scale(axes[0], k[0]), scale(axes[1], k[1])), scale(axes[2], k[2])));
    if (normalBias !== 0) {
      const toLight = toLightSun ?? normalize(sub(light.position, at));
      const ndl = dot(normal, toLight);
      const sine = Math.sqrt(Math.max(1 - ndl * ndl, 0));
      at = sub(at, scale(normal, normalBias * sine));
    }
    p.set(at, v * 3);
    n.set(normal, v * 3);
  }
  return { p, n };
}

/**
 * Where the ray `origin + t × dir` meets triangle `a, b, c` (Möller and Trumbore, edges included): `{ t, u, v }` with
 * the hit at `a + u (b − a) + v (c − a)`, or null. Any `t` (the caller decides which side of the origin counts).
 */
export function rayTriangle(origin, dir, a, b, c) {
  const e1 = sub(b, a), e2 = sub(c, a);
  const pv = cross(dir, e2);
  const det = dot(e1, pv);
  if (det === 0) return null;
  const inv = 1 / det;
  const tv = sub(origin, a);
  const u = dot(tv, pv) * inv;
  if (u < 0 || u > 1) return null;
  const qv = cross(tv, e1);
  const v = dot(dir, qv) * inv;
  if (v < 0 || u + v > 1) return null;
  return { t: dot(e2, qv) * inv, u, v };
}

/** Bilinear sample of an RGBA8 image's alpha at `uv` (repeat wrap, texel centres at half texels, no mips), 0 to 1. */
export function sampleAlpha(image, u, v) {
  const { width: w, height: h, rgba } = image;
  const x = u * w - 0.5, y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i, j) => rgba[((((j % h) + h) % h) * w + (((i % w) + w) % w)) * 4 + 3] / 255;
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/** The nearest half float to `v` (round to nearest even), as a number. */
export function toHalf(v) {
  if (!Number.isFinite(v) || v === 0) return v;
  const a = Math.abs(v);
  const e = Math.max(Math.floor(Math.log2(a)), -14);
  const step = 2 ** (e - 10);
  let q = a / step;
  const f = Math.floor(q), r = q - f;
  q = r > 0.5 || (r === 0.5 && f % 2 === 1) ? f + 1 : f;
  return Math.sign(v) * Math.min(q * step, 65504);
}

/** One step of half float at `v` (the spacing of the values around it). */
export const halfStep = (v) => 2 ** (Math.max(Math.floor(Math.log2(Math.max(Math.abs(v), 2 ** -14))), -14) - 10);

/**
 * One map's reference: `view` `{ transform, encoding, depthBias, normalBias, light, near, far }` (`light`: `{ direction }`
 * or `{ position }`; `near`, `far` a point face's depth values), `objects` the casters it draws (`{ id, positions,
 * normals, uvs, indices, world, twoSided, cutout: { image, cutoff } | null }`), `width × height` texels. Returns `{ depth:
 * Float64Array, id: Int32Array }`: each texel's value in the map's encoding (1 where no caster: the clear) and the caster
 * that put it there (−1 for none).
 */
export function castMap(view, objects, width, height) {
  const { transform: M, encoding } = view;
  if (!ENCODINGS.includes(encoding)) throw new Error(`"${encoding}" is not an encoding (${ENCODINGS.join(", ")})`);
  const inverse = invert(M);
  const unproject = (x, y, z) => {
    const c = transformClip([x, y, z], inverse);
    return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
  };
  const n = width * height;
  const depth = new Float64Array(n).fill(1), id = new Int32Array(n).fill(-1);
  // the order a texel's nearest is decided in: clip depth (the depth test's), the clamp's for a cascade
  const key = new Float64Array(n).fill(Infinity);
  const perspective = encoding === "spot" || encoding === "point";
  const rayOf = (col, row) => {
    const x = ((col + 0.5) * 2) / width - 1, y = ((row + 0.5) * 2) / height - 1;
    const a = unproject(x, y, 0), b = unproject(x, y, 1);
    return { origin: a, dir: sub(b, a) };
  };
  for (const o of objects) {
    const { p, n: nor } = biasedVertices(o, view.normalBias, view.light);
    const idx = o.indices;
    const vtx = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    for (let t = 0; t < idx.length; t += 3) {
      const ia = idx[t], ib = idx[t + 1], ic = idx[t + 2];
      const A = vtx(ia), B = vtx(ib), C = vtx(ic);
      // the face the vertex normals say is out: a back face (seen from the light) is culled unless two-sided
      const out = [nor[ia * 3] + nor[ib * 3] + nor[ic * 3], nor[ia * 3 + 1] + nor[ib * 3 + 1] + nor[ic * 3 + 1], nor[ia * 3 + 2] + nor[ib * 3 + 2] + nor[ic * 3 + 2]];
      let geo = cross(sub(B, A), sub(C, A));
      if (dot(geo, out) < 0) geo = scale(geo, -1);
      if (length(geo) === 0) continue;
      // the triangle's texels: its corners' clip x, y (the whole map when a corner is behind a perspective view's eye)
      const clips = [A, B, C].map((q) => transformClip(q, M));
      if (perspective && clips.every((c) => c[3] <= 0)) continue; // wholly behind the eye
      let c0 = 0, c1 = width - 1, r0 = 0, r1 = height - 1;
      if (clips.every((c) => c[3] > 1e-9)) {
        const xs = clips.map((c) => ((c[0] / c[3] + 1) * width) / 2 - 0.5), ys = clips.map((c) => ((c[1] / c[3] + 1) * height) / 2 - 0.5);
        c0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
        c1 = Math.min(width - 1, Math.ceil(Math.max(...xs)) + 1);
        r0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
        r1 = Math.min(height - 1, Math.ceil(Math.max(...ys)) + 1);
      }
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          const ray = rayOf(col, row);
          if (!o.twoSided && dot(geo, ray.dir) >= 0) continue;
          const hit = rayTriangle(ray.origin, ray.dir, A, B, C);
          if (!hit) continue;
          const P = add(ray.origin, scale(ray.dir, hit.t));
          const clip = transformClip(P, M);
          if (perspective && !(clip[3] > 0)) continue;
          if (o.cutout) {
            const w0 = 1 - hit.u - hit.v, uv = o.uvs;
            const u = w0 * uv[ia * 2] + hit.u * uv[ib * 2] + hit.v * uv[ic * 2];
            const v = w0 * uv[ia * 2 + 1] + hit.u * uv[ib * 2 + 1] + hit.v * uv[ic * 2 + 1];
            if (sampleAlpha(o.cutout.image, u, v) < o.cutout.cutoff) continue;
          }
          const z = clip[2] / clip[3];
          let value, order;
          if (encoding === "cascade") {
            value = Math.min(1, Math.max(0, z + 1.5 * view.depthBias));
            order = value;
          } else {
            const biased = z + 0.5 * view.depthBias;
            // outside the clip volume's depth: clipped (a point face clips by its unbiased depth)
            const clipDepth = encoding === "point" ? z : biased;
            if (clipDepth < 0 || clipDepth > 1) continue;
            order = clipDepth;
            value = encoding === "point" ? toHalf((length(sub(P, view.light.position)) + view.near) / (view.near + view.far) + view.depthBias) : biased;
          }
          const k = row * width + col;
          if (order <= key[k]) {
            key[k] = order;
            depth[k] = value;
            id[k] = o.id;
          }
        }
      }
    }
  }
  return { depth, id };
}
