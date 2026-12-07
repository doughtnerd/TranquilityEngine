// MakeHuman's asset formats, read for the tech demo's station 4 head (M9b; docs/design/techdemo/plan.md §4.4 option B).
// Functions over MakeHuman's CC0 assets (the hm08 base mesh, targets, system assets); no MakeHuman or MPFB code is used
// or copied. The formats:
//
// - `.obj` (the base mesh and the proxies): positions, UVs (V up), faces with their group (`g`) names;
// - `.target`: sparse vertex offsets (`index dx dy dz`), added to the base mesh with a weight;
// - `.mhclo` (eyes, eyebrows, eyelashes, hair): each proxy vertex is a barycentric point of a base mesh triangle plus
//   an offset scaled by how much the base mesh has grown along each axis (the `x_scale` / `y_scale` / `z_scale` lines
//   name two base vertices and their distance in the unmodified mesh), or a single base vertex.
//
// MakeHuman's units are decimetres, Y up, the body facing +Z.
//
// `buildBust` turns them into station 4's head and shoulders (metres, origin on the bust's base, facing +Z): the base
// mesh with macro targets applied and cropped, its UV islands repacked into a smaller atlas; the eyes as the eye
// shader's eyeball mesh fitted into MakeHuman's eye sockets; eyebrows, eyelashes and the hair cap fitted from their
// proxies. The texture helpers (`packAtlas`, `eyeTextures`, `strandFlow`, `bleedColour`) prepare the matching images.
import sharp from "sharp";
import { eyeball, vertexNormals } from "./meshkit.mjs";

// =====================================================================================================================
// Formats
// =====================================================================================================================

/** An `.obj` file: positions (xyz), UVs (uv, V up as in the file), faces as corner lists with the group they're in. */
export function parseObj(text) {
  const pos = [], uv = [], faces = [];
  let group = "";
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (s.startsWith("v ")) {
      const [, x, y, z] = s.split(/\s+/);
      pos.push(+x, +y, +z);
    } else if (s.startsWith("vt ")) {
      const [, u, v] = s.split(/\s+/);
      uv.push(+u, +v);
    } else if (s.startsWith("g ")) group = s.slice(2).trim();
    else if (s.startsWith("f ")) {
      const corners = s.split(/\s+/).slice(1).map((c) => c.split("/"));
      faces.push({ v: corners.map((c) => +c[0] - 1), t: corners.map((c) => (c[1] ? +c[1] - 1 : -1)), group });
    }
  }
  return { positions: Float64Array.from(pos), uvs: Float64Array.from(uv), faces };
}

/** A `.target` file: [vertex index, dx, dy, dz] rows. */
export function parseTarget(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    rows.push(s.split(/\s+/).map(Number));
  }
  return rows;
}

/** Adds a target to positions (in place), scaled by `weight`. */
export function applyTarget(positions, target, weight = 1) {
  for (const [i, x, y, z] of target) {
    positions[i * 3] += x * weight;
    positions[i * 3 + 1] += y * weight;
    positions[i * 3 + 2] += z * weight;
  }
  return positions;
}

/** An `.mhclo` file: its `obj_file`, `material`, the three scale references and one reference per proxy vertex. */
export function parseMhclo(text) {
  const out = { objFile: null, material: null, scales: {}, refs: [] };
  let inVerts = false;
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const words = s.split(/\s+/);
    if (inVerts && /^-?\d/.test(words[0])) {
      out.refs.push(words.map(Number));
      continue;
    }
    inVerts = words[0] === "verts";
    if (words[0] === "obj_file") out.objFile = words[1];
    else if (words[0] === "material") out.material = words[1];
    else if (/^[xyz]_scale$/.test(words[0])) out.scales[words[0][0]] = [+words[1], +words[2], +words[3]];
  }
  return out;
}

/** Proxy vertex positions fitted to a (modified) base mesh: barycentric weights plus the scaled offset. */
export function fitProxy(proxy, base) {
  const scale = ["x", "y", "z"].map((axis, k) => {
    const ref = proxy.scales[axis];
    if (!ref) return 1;
    const [a, b, d] = ref;
    return Math.abs(base[a * 3 + k] - base[b * 3 + k]) / d;
  });
  const out = new Float64Array(proxy.refs.length * 3);
  proxy.refs.forEach((r, i) => {
    if (r.length < 9) {
      for (let k = 0; k < 3; k++) out[i * 3 + k] = base[r[0] * 3 + k];
      return;
    }
    const [a, b, c, wa, wb, wc, dx, dy, dz] = r;
    const d = [dx, dy, dz];
    for (let k = 0; k < 3; k++) out[i * 3 + k] = wa * base[a * 3 + k] + wb * base[b * 3 + k] + wc * base[c * 3 + k] + d[k] * scale[k];
  });
  return out;
}

// =====================================================================================================================
// The bust
// =====================================================================================================================

/** Faces as triangles (fans): [[positions], [UV indices]] per triangle. */
function triangles(faces) {
  const out = [];
  for (const f of faces) for (let k = 1; k + 1 < f.v.length; k++) out.push([[f.v[0], f.v[k], f.v[k + 1]], [f.t[0], f.t[k], f.t[k + 1]]]);
  return out;
}

/**
 * Faces to a mesh: a vertex per distinct (position, UV) pair; normals summed over `normalFaces` around each position
 * (so UV seams and a crop's edge stay smooth); positions through `place`, UVs through `uvOf(u, v, uvIndex)`.
 */
function toMesh(faces, positions, uvs, place, uvOf, normalFaces = faces) {
  const pn = new Float64Array(positions.length);
  for (const [[a, b, c]] of triangles(normalFaces)) {
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) pn[v * 3 + k] += n[k];
  }
  const key = new Map(), pos = [], nrm = [], uv = [], idx = [];
  for (const [vs, ts] of triangles(faces))
    for (let k = 0; k < 3; k++) {
      const v = vs[k], t = ts[k], id = `${v}/${t}`;
      if (!key.has(id)) {
        key.set(id, pos.length / 3);
        pos.push(...place([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]));
        const l = Math.hypot(pn[v * 3], pn[v * 3 + 1], pn[v * 3 + 2]) || 1;
        nrm.push(pn[v * 3] / l, pn[v * 3 + 1] / l, pn[v * 3 + 2] / l);
        uv.push(...uvOf(uvs[t * 2], uvs[t * 2 + 1], t));
      }
      idx.push(key.get(id));
    }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx) };
}

/** UV islands (faces connected through shared UV corners): each island's faces and its UV box [u0, v0, u1, v1]. */
function uvIslands(faces, uvs) {
  const parent = new Map();
  const find = (a) => {
    while (parent.get(a) !== a) parent.set(a, parent.get(parent.get(a))), (a = parent.get(a));
    return a;
  };
  for (const f of faces) for (const t of f.t) if (!parent.has(t)) parent.set(t, t);
  for (const f of faces) for (let i = 1; i < f.t.length; i++) parent.set(find(f.t[i]), find(f.t[0]));
  const islands = new Map();
  for (const f of faces) {
    const r = find(f.t[0]);
    if (!islands.has(r)) islands.set(r, { faces: [], box: [Infinity, Infinity, -Infinity, -Infinity] });
    const is = islands.get(r);
    is.faces.push(f);
    for (const t of f.t) {
      const u = uvs[t * 2], v = uvs[t * 2 + 1];
      is.box = [Math.min(is.box[0], u), Math.min(is.box[1], v), Math.max(is.box[2], u), Math.max(is.box[3], v)];
    }
  }
  return [...islands.values()];
}

/**
 * Skyline packing of rectangles ([w, h]; tallest placed first) into the smallest square side from `sides` that holds
 * them: { side, at: [[x, y] per rectangle, in input order] }.
 */
export function packRects(rects, sides = [512, 1024, 1536, 2048, 3072, 4096]) {
  const order = rects.map((r, i) => i).sort((a, b) => rects[b][1] - rects[a][1] || rects[b][0] - rects[a][0]);
  for (const side of sides) {
    const sky = new Int32Array(side);
    const at = new Array(rects.length);
    let ok = true;
    for (const i of order) {
      const [w, h] = rects[i];
      let best = null;
      for (let x = 0; x + w <= side; x += 4) {
        let y = 0;
        for (let k = x; k < x + w; k++) y = Math.max(y, sky[k]);
        if (y + h <= side && (!best || y < best[1])) best = [x, y];
      }
      if (!best) {
        ok = false;
        break;
      }
      at[i] = best;
      for (let k = best[0]; k < best[0] + w; k++) sky[k] = best[1] + h;
    }
    if (ok) return { side, at };
  }
  throw new Error("packRects: the rectangles don't fit the largest side");
}

/** The box of positions. */
function box(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length / 3; i++) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], positions[i * 3 + k])), (max[k] = Math.max(max[k], positions[i * 3 + k]));
  return { min, max };
}

/** The cornea shell of each eye (the part reaching furthest forward on its side), right (−x) then left: fitted positions. */
function eyeShells(obj, fit) {
  const n = fit.length / 3;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (a) => {
    while (parent[a] !== a) (parent[a] = parent[parent[a]]), (a = parent[a]);
    return a;
  };
  for (const f of obj.faces) for (let i = 1; i < f.v.length; i++) parent[find(f.v[i])] = find(f.v[0]);
  const parts = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!parts.has(r)) parts.set(r, []);
    parts.get(r).push(i);
  }
  return [-1, 1].map((side) => {
    let best = null, bestZ = -Infinity;
    for (const ids of parts.values()) {
      if (Math.sign(ids.reduce((s, i) => s + fit[i * 3], 0)) !== side) continue;
      const z = Math.max(...ids.map((i) => fit[i * 3 + 2]));
      if (z > bestZ) (bestZ = z), (best = ids);
    }
    if (!best) throw new Error("eyes: no eye on one side");
    return Float64Array.from(best.flatMap((i) => [fit[i * 3], fit[i * 3 + 1], fit[i * 3 + 2]]));
  });
}

/**
 * Station 4's bust from MakeHuman's assets (file texts):
 * - `base` (hm08 base.obj), `targets` ([text, weight] pairs), `skinSize` (the skin texture's side in pixels);
 * - `eyes`, `eyebrows`, `eyelashes`, `hair`: { mhclo, obj } each; `irisAngle` the eyeball's iris edge (degrees);
 * - `keep(x, y)` (decimetres): whether a base mesh vertex belongs to the bust (a face is kept when all its are).
 * Returns the meshes (metres, origin on the bust's base under its middle, facing +Z, glTF UVs) and `atlas`: the skin
 * texture's islands, each a source rectangle [x, y, w, h] (pixels) and its place [x, y] in a square atlas of `side`.
 */
export function buildBust({ base, targets, skinSize, eyes, eyebrows, eyelashes, hair, irisAngle, keep, pad = 8 }) {
  const mesh = parseObj(base);
  const P = Float64Array.from(mesh.positions);
  for (const [text, weight] of targets) applyTarget(P, parseTarget(text), weight);
  const body = mesh.faces.filter((f) => f.group === "body");
  const kept = body.filter((f) => f.v.every((v) => keep(P[v * 3], P[v * 3 + 1])));

  // The frame: the bust's lowest point at y 0, centred in x and z; metres.
  let minY = Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const f of kept) for (const v of f.v) (minY = Math.min(minY, P[v * 3 + 1])), (minZ = Math.min(minZ, P[v * 3 + 2])), (maxZ = Math.max(maxZ, P[v * 3 + 2]));
  const origin = [0, minY, (minZ + maxZ) / 2];
  const place = (p) => [(p[0] - origin[0]) * 0.1, (p[1] - origin[1]) * 0.1, (p[2] - origin[2]) * 0.1];

  // The skin atlas: each UV island's box (padded) cut from the texture and repacked; UVs follow their island.
  const islands = uvIslands(kept, mesh.uvs).map((is) => {
    const [u0, v0, u1, v1] = is.box;
    const x = Math.max(0, Math.floor(u0 * skinSize) - pad), y = Math.max(0, Math.floor((1 - v1) * skinSize) - pad);
    const w = Math.min(skinSize, Math.ceil(u1 * skinSize) + pad) - x, h = Math.min(skinSize, Math.ceil((1 - v0) * skinSize) + pad) - y;
    return { ...is, src: [x, y, w, h] };
  });
  const { side, at } = packRects(islands.map((is) => [is.src[2], is.src[3]]));
  const islandOf = new Map();
  islands.forEach((is, i) => {
    is.dst = at[i];
    for (const f of is.faces) for (const t of f.t) islandOf.set(t, is);
  });
  const head = toMesh(kept, P, mesh.uvs, place, (u, v, t) => {
    const is = islandOf.get(t);
    return [(u * skinSize - is.src[0] + is.dst[0]) / side, ((1 - v) * skinSize - is.src[1] + is.dst[1]) / side];
  }, body);

  // Proxies, fitted to the modified base mesh, in the bust's frame.
  const proxy = ({ mhclo, obj }) => {
    const fit = fitProxy(parseMhclo(mhclo), P);
    const o = parseObj(obj);
    return { obj: o, fit, mesh: toMesh(o.faces, fit, o.uvs, place, (u, v) => [u, 1 - v]) };
  };

  // Eyes: MakeHuman's eye proxy has an eyeball and a cornea shell per eye; the shader's eyeball mesh is stretched onto
  // each shell's box (per axis), so it sits where MakeHuman's eye sits, the pupil at UV (0.5, 0.5).
  const eye = proxy(eyes);
  const unit = eyeball({ irisAngle });
  const ub = box(unit.positions);
  const unitCount = unit.positions.length / 3;
  const pos = [], uv = [], idx = [];
  for (const shell of eyeShells(eye.obj, eye.fit)) {
    const first = pos.length / 3;
    const sb = box(shell);
    for (let i = 0; i < unitCount; i++) pos.push(...place([0, 1, 2].map((k) => sb.min[k] + ((unit.positions[i * 3 + k] - ub.min[k]) / (ub.max[k] - ub.min[k])) * (sb.max[k] - sb.min[k]))));
    uv.push(...unit.uvs);
    for (const j of unit.indices) idx.push(first + j);
  }
  const eyePositions = Float32Array.from(pos), eyeIndices = Uint32Array.from(idx);

  return {
    head,
    eyes: { positions: eyePositions, normals: vertexNormals(eyePositions, eyeIndices), uvs: Float32Array.from(uv), indices: eyeIndices, pupils: [0, unitCount] },
    eyebrows: proxy(eyebrows).mesh,
    eyelashes: proxy(eyelashes).mesh,
    hair: proxy(hair).mesh,
    atlas: { side, islands: islands.map((is) => ({ src: is.src, dst: is.dst })) },
    bodyTriangles: triangles(body).length,
  };
}

// =====================================================================================================================
// Textures
// =====================================================================================================================

/** The skin atlas: each island's source rectangle copied to its place, on the texture's own background colour. */
export async function packAtlas(skinPath, atlas) {
  const { data } = await sharp(skinPath).removeAlpha().extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  const background = { r: data[0], g: data[1], b: data[2] };
  const parts = await Promise.all(atlas.islands.map(async ({ src: [left, top, width, height], dst: [x, y] }) => ({ input: await sharp(skinPath).removeAlpha().extract({ left, top, width, height }).png().toBuffer(), left: x, top: y })));
  return sharp({ create: { width: atlas.side, height: atlas.side, channels: 3, background } }).composite(parts);
}

/**
 * MakeHuman's eye texture (two painted eyeballs seen from the front) measured and re-cut for the eye shader:
 * - `seed`: a point inside one pupil (pixels); the pupil's centre is the centroid of the dark pixels around it, the
 *   iris's edge the first radius past the pupil where the mean brightness passes `irisEdge`, the eyeball's edge where it
 *   stops falling and rises toward the background;
 * - `iris`: the iris disc, edge to edge (the shader's iris texture), `size` square;
 * - `sclera`: the eyeball in the eyeball mesh's UVs (azimuthal about the pupil, the iris edge at `irisAngle` degrees),
 *   read from the painted ball's front (its rim stretched over the back);
 * - `irisAngle`: asin(iris radius / eyeball radius), as the painted ball is seen front-on.
 */
export async function eyeTextures(path, { seed, size = 512, irisEdge = 100 }) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const at = (x, y, k) => data[(Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))) * 3 + k];
  const lum = (x, y) => (at(x, y, 0) + at(x, y, 1) + at(x, y, 2)) / 3;
  const reach = Math.round(W * 0.06);
  let sx = 0, sy = 0, n = 0;
  for (let y = seed[1] - reach; y <= seed[1] + reach; y++) for (let x = seed[0] - reach; x <= seed[0] + reach; x++) if (lum(x, y) < 35) (sx += x), (sy += y), n++;
  if (!n) throw new Error("eyeTextures: no pupil near the seed");
  const cx = sx / n, cy = sy / n;
  const ring = (r) => {
    let s = 0;
    for (let a = 0; a < 96; a++) s += lum(cx + r * Math.cos((a / 96) * 2 * Math.PI), cy + r * Math.sin((a / 96) * 2 * Math.PI));
    return s / 96;
  };
  let r = Math.sqrt(n / Math.PI);
  while (ring(r) < irisEdge && r < W / 4) r += 0.5;
  const irisR = r;
  let prev = ring(r + 8), ballR = r + 8;
  for (let q = r + 12; q < W / 2; q += 4) {
    const m = ring(q);
    if (m > prev + 0.5 && q > irisR * 1.8) break;
    (prev = m), (ballR = q);
  }
  const irisAngle = (Math.asin(Math.min(0.95, irisR / ballR)) * 180) / Math.PI;

  const iris = Buffer.alloc(size * size * 3), sclera = Buffer.alloc(size * size * 3);
  const sample = (x, y, out, o) => {
    // Bilinear.
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    for (let k = 0; k < 3; k++) out[o + k] = Math.round(at(x0, y0, k) * (1 - fx) * (1 - fy) + at(x0 + 1, y0, k) * fx * (1 - fy) + at(x0, y0 + 1, k) * (1 - fx) * fy + at(x0 + 1, y0 + 1, k) * fx * fy);
  };
  const ti = (irisAngle * Math.PI) / 180, si = Math.sin(ti);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size, o = (y * size + x) * 3;
      sample(cx + (u * 2 - 1) * irisR, cy + (v * 2 - 1) * irisR, iris, o);
      // Sclera: θ from the UV radius; the painted radius grows linearly over the iris, then as sin θ to the ball's rim.
      const du = u - 0.5, dv = v - 0.5, theta = (Math.hypot(du, dv) / 0.5) * Math.PI, phi = Math.atan2(-dv, du);
      const pr = theta <= ti ? irisR * (theta / ti) : irisR + (ballR * 0.96 - irisR) * Math.min(1, (Math.sin(Math.min(theta, Math.PI / 2)) - si) / (1 - si));
      sample(cx + pr * Math.cos(phi), cy - pr * Math.sin(phi), sclera, o);
    }
  const png = (raw) => sharp(raw, { raw: { width: size, height: size, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer();
  return { iris: await png(iris), sclera: await png(sclera), irisAngle, pupil: [cx, cy], irisRadius: irisR, ballRadius: ballR };
}

/**
 * Colour under transparent texels taken from the nearby opaque ones (an alpha-weighted blur), so texture filtering at
 * an alpha-tested edge doesn't bring in the background. `rgba` raw, returns raw.
 */
export async function bleedColour(rgba, w, h, sigma = 6) {
  const pre = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) pre[i * 4 + k] = Math.round(rgba[i * 4 + k] * a);
    pre[i * 4 + 3] = rgba[i * 4 + 3];
  }
  const blurred = await sharp(pre, { raw: { width: w, height: h, channels: 4 } }).blur(sigma).raw().toBuffer();
  const out = Buffer.from(rgba);
  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] > 200) continue;
    const a = blurred[i * 4 + 3] / 255, own = rgba[i * 4 + 3] / 255;
    if (a < 1e-3) continue;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.round(rgba[i * 4 + k] * own + Math.min(255, blurred[i * 4 + k] / a) * (1 - own));
  }
  return out;
}

/**
 * A hair flow map from a strand texture: the strands' direction per texel, from the brightness's structure tensor
 * (strands run across the gradient), smoothed over `sigma` texels, its sign made continuous (a direction and its
 * opposite filter to nothing; see below). RG = 0.5 + 0.5 · (x, y) in texture space (+y down the
 * image, glTF's +V), the convention of the hair shader's `flowMap`; blue 128. `rgba` raw, returns raw RGB.
 */
export function strandFlow(rgba, w, h, sigma = 3) {
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = (0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2]) * (rgba[i * 4 + 3] / 255);
  const l = (x, y) => L[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  // Tensor components (gx², gy², gx·gy) as a float image, blurred.
  const T = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const gx = l(x + 1, y - 1) + 2 * l(x + 1, y) + l(x + 1, y + 1) - l(x - 1, y - 1) - 2 * l(x - 1, y) - l(x - 1, y + 1);
      const gy = l(x - 1, y + 1) + 2 * l(x, y + 1) + l(x + 1, y + 1) - l(x - 1, y - 1) - 2 * l(x, y - 1) - l(x + 1, y - 1);
      const o = (y * w + x) * 3;
      (T[o] = gx * gx), (T[o + 1] = gy * gy), (T[o + 2] = gx * gy);
    }
  const B = boxBlur(T, w, h, Math.max(1, Math.round(sigma)));
  const dir = new Float32Array(w * h * 2), coherence = new Float32Array(w * h);
  let mx = 0, my = 0;
  for (let i = 0; i < w * h; i++) {
    const jxx = B[i * 3], jyy = B[i * 3 + 1], jxy = B[i * 3 + 2];
    // The gradient's orientation; strands are perpendicular to it.
    const a = 0.5 * Math.atan2(2 * jxy, jxx - jyy) + Math.PI / 2;
    (dir[i * 2] = Math.cos(a)), (dir[i * 2 + 1] = Math.sin(a));
    const weight = Math.hypot(jxx - jyy, 2 * jxy);
    coherence[i] = weight / (jxx + jyy + 1e-6);
    (mx += Math.cos(2 * a) * weight), (my += Math.sin(2 * a) * weight);
  }
  // Signs: outside the strands, the dominant direction's. Over them, a flood fill that always takes the most coherent
  // texel next (a maximum spanning tree), each turned to agree with the texel it was reached from: neighbours never
  // point opposite ways, and the unavoidable cuts (around whorls) fall where the strands are least clear.
  const main = 0.5 * Math.atan2(my, mx), md = [Math.cos(main), Math.sin(main)];
  const flip = (i) => ((dir[i * 2] = -dir[i * 2]), (dir[i * 2 + 1] = -dir[i * 2 + 1]));
  const done = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++)
    if (rgba[i * 4 + 3] <= 8) {
      if (dir[i * 2] * md[0] + dir[i * 2 + 1] * md[1] < 0) flip(i);
      done[i] = 1;
    }
  const heap = new MaxHeap(coherence);
  for (let s = 0; s < w * h; s++) {
    if (done[s]) continue;
    if (dir[s * 2] * md[0] + dir[s * 2 + 1] * md[1] < 0) flip(s);
    done[s] = 1;
    heap.push(s, s);
    while (heap.size) {
      const [i, from] = heap.pop();
      if (i !== from) {
        if (done[i]) continue;
        if (dir[i * 2] * dir[from * 2] + dir[i * 2 + 1] * dir[from * 2 + 1] < 0) flip(i);
        done[i] = 1;
      }
      const x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && !done[j]) heap.push(j, i);
    }
  }
  const out = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = dir[i * 2], y = dir[i * 2 + 1];
    out[i * 3] = Math.round(127.5 + 127.5 * x);
    out[i * 3 + 1] = Math.round(127.5 + 127.5 * y);
    out[i * 3 + 2] = 128;
  }
  return out;
}

/** A binary max-heap of (texel, texel it was reached from) pairs, keyed by the first texel's `key`. */
class MaxHeap {
  constructor(key) {
    this.key = key;
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(i, from) {
    const a = this.items;
    a.push([i, from]);
    let c = a.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (this.key[a[p][0]] >= this.key[a[c][0]]) break;
      [a[p], a[c]] = [a[c], a[p]];
      c = p;
    }
  }
  pop() {
    const a = this.items, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let p = 0;
      for (;;) {
        const l = p * 2 + 1, r = l + 1;
        let m = p;
        if (l < a.length && this.key[a[l][0]] > this.key[a[m][0]]) m = l;
        if (r < a.length && this.key[a[r][0]] > this.key[a[m][0]]) m = r;
        if (m === p) break;
        [a[p], a[m]] = [a[m], a[p]];
        p = m;
      }
    }
    return top;
  }
}

/** A separable box blur of an interleaved float image (three passes approximate a Gaussian). */
function boxBlur(src, w, h, r, channels = 3) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++)
    for (const [len, count, step, stride] of [[w, h, channels, w * channels], [h, w, w * channels, channels]]) {
      for (let line = 0; line < count; line++)
        for (let c = 0; c < channels; c++) {
          const base = line * stride + c;
          let sum = 0;
          for (let k = -r; k <= r; k++) sum += a[base + Math.min(len - 1, Math.max(0, k)) * step];
          for (let i = 0; i < len; i++) {
            b[base + i * step] = sum / (2 * r + 1);
            sum += a[base + Math.min(len - 1, i + r + 1) * step] - a[base + Math.max(0, i - r) * step];
          }
        }
      [a, b] = [b, a];
    }
  return a;
}
