// Milestone M9, materials (docs/design/techdemo/plan.md §1.3, §2.2 rows 4 and 11, §5; ADR 0691), and M9b, station 4's
// MakeHuman head (plan §4.4 option B). Run by hand, never by the build, after prepare-assets.mjs (the height maps and
// the MakeHuman models) and before ui.mjs (which places station 4's plaque near the viewpoint written here):
//
//   node samples/techdemo/tools/materials.mjs
//
// It writes:
// - parallax occlusion on every material drawing an ambientCG set with a height map (cobbles, bricks, plaster, roof
//   tiles, planks): `heightMap` and the set's `heightScale` from `PARALLAX_HEIGHTS` (scenekit.mjs), added to material
//   files other tools wrote before M9 (their generators now add the same through `pbrMaps`, so a re-run keeps it);
// - the project's tiers' `parallaxSteps`, `subsurface` and `hairQuality` (plan §3; ADR 0691 §3), and the rendering
//   features added after the tiers were written, as the night city's tiers set them (`TIER_RENDERING`);
// - station 4, the character study: at the pier's end, a MakeHuman head and shoulders on a plinth (prepare-assets.mjs
//   builds the meshes and textures from MakeHuman's CC0 assets) drawn with every ADR 0691 shader:
//   - the skin (`skin`): MakeHuman's skin texture, scattering colour and radius, translucency with a thickness map,
//     curvature, specular and a pore normal map, all baked here from the head's mesh or generated;
//   - the eyes (`eye`): the eyeball mesh whose UV centre is the pupil, MakeHuman's iris and sclera re-cut for it, iris
//     depth, the limbal ring;
//   - the eyebrows, eyelashes and hair cap (`hair`): MakeHuman's strand textures with alpha (hashed with TAA), their
//     flow maps, the hair's normal map;
//   - a fill area light with contact shadows (the low sun is behind the study, so ears, hair and the eyes' rims are
//     backlit);
// - scene nodes with ids starting "c-" (re-running replaces them) and its block of LICENSES.md.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { SAMPLE, smoothstep, valueNoise } from "./lib.mjs";
import { readGlb } from "./meshkit.mjs";
import { C, ID, PARALLAX_HEIGHTS, T, Tool, inst, mesh, n, qAxis, qMul, qRot, r3, viewQ, yawQ } from "./scenekit.mjs";

const tool = new Tool("materials", "c-");

// =====================================================================================================================
// Parallax occlusion on the village's surfaces
// =====================================================================================================================

let migrated = 0;
for (const file of readdirSync(join(SAMPLE, "materials")).filter((f) => f.endsWith(".material.json"))) {
  const path = join(SAMPLE, "materials", file);
  const m = JSON.parse(readFileSync(path, "utf8"));
  const set = /^asset:textures\/materials\/(\w+)_color\.jpg$/.exec(m.texture ?? "")?.[1];
  if (!set || PARALLAX_HEIGHTS[set] === undefined || m.heightMap) continue;
  m.heightMap = `asset:textures/materials/${set}_height.webp`;
  m.heightScale ??= PARALLAX_HEIGHTS[set];
  writeFileSync(path, JSON.stringify(m, null, 2) + "\n");
  migrated++;
}

// =====================================================================================================================
// Quality tiers (plan §3): parallax steps and subsurface scattering, off on Low, the most on Ultra and Cinematic
// =====================================================================================================================

const TIER_MATERIALS = {
  Low: { subsurface: "off", parallaxSteps: 0, hairQuality: "low" },
  Medium: { subsurface: "low", parallaxSteps: 8, hairQuality: "high" },
  High: { subsurface: "medium", parallaxSteps: 16, hairQuality: "high" },
  Ultra: { subsurface: "high", parallaxSteps: 32, hairQuality: "high" },
  Cinematic: { subsurface: "high", parallaxSteps: 64, hairQuality: "high" },
};
/**
 * The rendering features added after the tiers were written: upscaling (ADR 0780), planar reflections, cookies and
 * screen-space lens flares (0785), many lights (0783), virtual shadow maps (0782) and distance-field GI and traced
 * reflections (0784). The night city's values tier for tier (dynamic resolution off, as there, so a tier's image is the
 * same from run to run); Cinematic takes Ultra's with the largest cookie budget. A tier without them read every one as
 * off, so the demo drew without any of these.
 */
const ULTRA_RENDERING = { upscaling: "nativeAA", dynamicResolution: false, planarReflections: 4, planarResolution: 0.75, cookieAtlas: 4096, cookieLights: 32, screenSpaceLensFlare: true, virtualShadows: true, manyLights: "high", globalIllumination: "high", tracedReflections: "high" };
const TIER_RENDERING = {
  Low: { upscaling: "nativeAA", dynamicResolution: false, planarReflections: 0, planarResolution: 0.25, cookieAtlas: 1024, cookieLights: 4, screenSpaceLensFlare: false, virtualShadows: false, manyLights: "off", globalIllumination: "off", tracedReflections: "off" },
  Medium: { upscaling: "nativeAA", dynamicResolution: false, planarReflections: 1, planarResolution: 0.25, cookieAtlas: 2048, cookieLights: 8, screenSpaceLensFlare: false, virtualShadows: true, manyLights: "off", globalIllumination: "low", tracedReflections: "off" },
  High: { upscaling: "quality", dynamicResolution: false, planarReflections: 2, planarResolution: 0.5, cookieAtlas: 2048, cookieLights: 16, screenSpaceLensFlare: true, virtualShadows: true, manyLights: "medium", globalIllumination: "medium", tracedReflections: "medium" },
  Ultra: ULTRA_RENDERING,
  Cinematic: { ...ULTRA_RENDERING, planarResolution: 1, cookieLights: 64 },
};
{
  const path = join(SAMPLE, "project.json");
  const project = JSON.parse(readFileSync(path, "utf8"));
  for (const tier of project.graphics.tiers) Object.assign(tier, TIER_MATERIALS[tier.name] ?? {}, TIER_RENDERING[tier.name] ?? {});
  writeFileSync(path, JSON.stringify(project, null, 2) + "\n");
}

// =====================================================================================================================
// The skin's maps, baked from the MakeHuman head's mesh (models/makehuman_head.glb, from prepare-assets.mjs)
// =====================================================================================================================

const png = async (rel, raw, w, h, channels, note) => tool.write(rel, new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels } }).png({ compressionLevel: 9 }).toBuffer()), note);

const HEAD = readGlb(new Uint8Array(readFileSync(join(SAMPLE, "models/makehuman_head.glb"))));
const P = HEAD.positions, N = HEAD.normals, UV = HEAD.uvs, I = HEAD.indices;
const VCOUNT = P.length / 3;
// Weld UV-seam copies by position, so curvature and thickness don't break along seams.
const weld = new Uint32Array(VCOUNT);
{
  const keys = new Map();
  for (let i = 0; i < VCOUNT; i++) {
    const k = `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`;
    if (!keys.has(k)) keys.set(k, i);
    weld[i] = keys.get(k);
  }
}
// Curvature (1/m): the mean over edges of how fast the normal turns, |Δn| / |Δp|.
const curvature = new Float32Array(VCOUNT), edges = new Float32Array(VCOUNT);
for (let t = 0; t < I.length; t += 3)
  for (let e = 0; e < 3; e++) {
    const a = weld[I[t + e]], b = weld[I[t + ((e + 1) % 3)]];
    if (a === b) continue;
    const dp = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
    if (dp < 1e-6) continue;
    const dn = Math.hypot(N[a * 3] - N[b * 3], N[a * 3 + 1] - N[b * 3 + 1], N[a * 3 + 2] - N[b * 3 + 2]);
    for (const v of [a, b]) (curvature[v] += dn / dp), (edges[v] += 1);
  }
// Thickness (m): how far a ray into the surface (against the normal) travels before it leaves the head again. The
// bust is open at its base, so a ray that leaves through it counts as thick (0.2 m).
const thickness = new Float32Array(VCOUNT).fill(-1);
{
  const hit = (ox, oy, oz, dx, dy, dz) => {
    let best = Infinity;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const inv = 1 / det;
      const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (d > 1e-4 && d < best) best = d;
    }
    return best;
  };
  for (let i = 0; i < VCOUNT; i++) {
    const w = weld[i];
    if (thickness[w] >= 0) continue;
    const nx = N[w * 3], ny = N[w * 3 + 1], nz = N[w * 3 + 2];
    const d = hit(P[w * 3] - nx * 2e-4, P[w * 3 + 1] - ny * 2e-4, P[w * 3 + 2] - nz * 2e-4, -nx, -ny, -nz);
    thickness[w] = Number.isFinite(d) ? d : 0.2;
  }
}
/** Rasterise per-vertex values into the head's UV space (S × S), then grow the islands a few texels past their edges. */
function bakeUv(S, value) {
  const out = new Float32Array(S * S), set = new Uint8Array(S * S);
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const xs = v.map((i) => UV[i * 2] * S), ys = v.map((i) => UV[i * 2 + 1] * S);
    const vals = v.map((i) => value(weld[i]));
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(S - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(S - 1, Math.ceil(Math.max(...ys)));
    const area = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((xs[1] - px) * (ys[2] - py) - (xs[2] - px) * (ys[1] - py)) / area;
        const w1 = ((xs[2] - px) * (ys[0] - py) - (xs[0] - px) * (ys[2] - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        out[y * S + x] = w0 * vals[0] + w1 * vals[1] + w2 * vals[2];
        set[y * S + x] = 1;
      }
  }
  for (let pass = 0; pass < 6; pass++) {
    const grow = [];
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        if (set[y * S + x]) continue;
        let sum = 0, cnt = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < S && yy < S && set[yy * S + xx]) (sum += out[yy * S + xx]), cnt++;
        }
        if (cnt) grow.push([y * S + x, sum / cnt]);
      }
    for (const [i, v] of grow) (out[i] = v), (set[i] = 1);
  }
  return { values: out, covered: set };
}
const SKIN_MAP = 1024;
{
  // Curvature map: red, 0 … 1 = 0 … 0.5 per mm (ADR 0691: the pre-integrated fallback's input).
  const k = bakeUv(SKIN_MAP, (v) => (edges[v] ? curvature[v] / edges[v] : 0) / 1000 / 0.5).values;
  const px = Buffer.alloc(SKIN_MAP * SKIN_MAP);
  for (let i = 0; i < px.length; i++) px[i] = Math.round(255 * Math.min(1, Math.max(0, k[i])));
  await png("textures/closeup/skin_curvature.png", px, SKIN_MAP, SKIN_MAP, 1, "station 4: skin curvature map (red), baked from models/makehuman_head.glb's mesh");
}
{
  // Thickness map: green (glTF's layout), 0 … 1 over 0 … 8 cm: ears, nostrils and eyelids are thin.
  const th = bakeUv(SKIN_MAP, (v) => thickness[v]).values;
  const px = Buffer.alloc(SKIN_MAP * SKIN_MAP * 3);
  for (let i = 0; i < SKIN_MAP * SKIN_MAP; i++) px[i * 3 + 1] = Math.round(255 * Math.min(1, th[i] / 0.08));
  await png("textures/closeup/skin_thickness.png", px, SKIN_MAP, SKIN_MAP, 3, "station 4: skin thickness map (green), ray-cast through models/makehuman_head.glb's mesh");
}
{
  // Specular map: red; broad oily and dry patches, pores (small dark dots) and a little fine noise.
  const S = SKIN_MAP, px = Buffer.alloc(S * S);
  const { fbm, noise } = valueNoise(31);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const patches = 0.72 + 0.22 * fbm(u * 6, v * 6, 3);
      const pore = smoothstep(0.55, 0.8, noise(u * 360, v * 360)) * 0.35;
      px[y * S + x] = Math.round(255 * Math.min(1, Math.max(0, patches - pore + 0.05 * noise(u * 700, v * 700))));
    }
  await png("textures/closeup/skin_specular.png", px, S, S, 1, "station 4: skin specular strength (red): oily patches and pores");
}
{
  // Pore normal map (MakeHuman's skin has none): a height from 3D value noise at each texel's point on the head (so the
  // pores keep one size across the atlas's islands), turned into a tangent-space normal (OpenGL, green up).
  const S = SKIN_MAP;
  const coord = [0, 1, 2].map((k) => bakeUv(S, (v) => P[v * 3 + k]));
  const hash = (x, y, z) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const noise3 = (x, y, z) => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const f = [x - ix, y - iy, z - iz].map((t) => t * t * (3 - 2 * t));
    let s = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2;
      s += hash(ix + dx, iy + dy, iz + dz) * (dx ? f[0] : 1 - f[0]) * (dy ? f[1] : 1 - f[1]) * (dz ? f[2] : 1 - f[2]);
    }
    return s * 2 - 1;
  };
  const height = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    if (!coord[0].covered[i]) continue;
    const [x, y, z] = coord.map((c) => c.values[i]);
    // Pores (about 1.2 mm apart) pitted into the skin, a softer 4 mm undulation, a fine 0.6 mm grain.
    const pore = smoothstep(0.35, 0.85, noise3(x / 0.0012, y / 0.0012, z / 0.0012));
    height[i] = -0.6 * pore + 0.5 * noise3(x / 0.004 + 17, y / 0.004, z / 0.004) + 0.25 * noise3(x / 0.0006, y / 0.0006 + 5, z / 0.0006);
  }
  const px = Buffer.alloc(S * S * 3);
  const STRENGTH = 2.5;
  const h = (x, y) => height[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))];
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * 0.5 * STRENGTH, dy = (h(x, y + 1) - h(x, y - 1)) * 0.5 * STRENGTH;
      // Image y runs down (+V); the normal's green is +Y, toward −V.
      const nx = -dx, ny = dy, nz = 1, l = Math.hypot(nx, ny, nz);
      const o = (y * S + x) * 3;
      (px[o] = Math.round(127.5 + 127.5 * (nx / l))), (px[o + 1] = Math.round(127.5 + 127.5 * (ny / l))), (px[o + 2] = Math.round(127.5 + 127.5 * (nz / l)));
    }
  tool.write("textures/closeup/skin_normal.webp", new Uint8Array(await sharp(px, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 90, effort: 6 }).toBuffer()), "station 4: skin pore normal map, from 3D noise over models/makehuman_head.glb's surface");
}

// =====================================================================================================================
// Materials
// =====================================================================================================================

const MH = "asset:textures/makehuman";
const { irisUv } = readGlb(new Uint8Array(readFileSync(join(SAMPLE, "models/makehuman_eyes.glb")))).extras;
if (!irisUv) throw new Error("models/makehuman_eyes.glb names no iris radius: run prepare-assets.mjs --only makehuman");
const strands = (texture, flowMap, more) => ({ shader: "hair", color: "#ffffff", texture, flowMap, doubleSided: true, primaryShift: -0.1, secondaryShift: 0.12, primaryRoughness: 0.3, secondaryRoughness: 0.5, rimTint: "#ffc890", ...more });
const M = {
  skin: tool.material("c_skin", {
    shader: "skin", color: "#ffffff", texture: `${MH}/skin_color.jpg`, roughness: 0.5, normalMap: "asset:textures/closeup/skin_normal.webp", normalScale: 0.35,
    scatteringColor: "#d1593a", scatteringRadius: 3, translucency: 0.7, thicknessMap: "asset:textures/closeup/skin_thickness.png",
    curvatureMap: "asset:textures/closeup/skin_curvature.png", specularMap: "asset:textures/closeup/skin_specular.png",
    specularIntensity: 0.7, secondaryRoughness: 0.6, lobeMix: 0.15,
  }),
  eye: tool.material("c_eye", {
    shader: "eye", color: "#ffffff", roughness: 0.25, irisTexture: `${MH}/iris.png`, scleraTexture: `${MH}/sclera.png`,
    irisRadius: irisUv, irisDepth: 2.5, pupilScale: 1, corneaIOR: 1.376, corneaRoughness: 0.02, limbalRingWidth: 0.12, limbalRingColor: "#1f1712",
  }),
  hair: tool.material("c_hair", strands(`${MH}/hair.webp`, `${MH}/hair_flow.png`, { normalMap: `${MH}/hair_normal.webp`, alphaCutoff: 0.4, transmission: 0.65, primaryRoughness: 0.6 })), // a cap of cards, not strands: at 0.3 the low sun's glint broke into pale blotches on the noisy flow
  brows: tool.material("c_eyebrows", strands(`${MH}/eyebrows.webp`, `${MH}/eyebrows_flow.png`, { alphaCutoff: 0.35, transmission: 0.5 })),
  lashes: tool.material("c_eyelashes", strands(`${MH}/eyelashes.webp`, `${MH}/eyelashes_flow.png`, { alphaCutoff: 0.3, transmission: 0.4, primaryRoughness: 0.35 })),
  plinth: tool.material("c_plinth", { pbr: "Plaster001", color: "#d8d2c8", tiling: [1, 2] }),
};
tool.writeMaterials();

// =====================================================================================================================
// The study (prefab, local frame: origin on the pier deck at the display's middle, +Z toward the viewer, +Y up)
// =====================================================================================================================

const nodes = [];
const add = (id, name, parent, components, extra) => nodes.push(n(id, name, parent, components, extra));
const part = (id, name, parent, pos, scale, components, rot = ID) => add(id, name, parent, [T(pos, rot, scale), ...components]);
// The plinth puts the eyes (about 0.22 m above the bust's base) near a standing viewer's eye height.
const BUST_Z = -0.2, PLINTH = 1.33, HEAD_YAW = -14;

add("study", "Character Study (station 4)", null, [T()]);
add("bust", "MakeHuman Bust", "study", [T([0, 0, BUST_Z])]);
part("plinth", "Plinth", "bust", [0, PLINTH / 2, 0], [0.36, PLINTH, 0.36], [mesh("builtin:cube", M.plinth)]);
// Every part of the head shares the head's frame (prepare-assets.mjs fits them to it), turned a little toward the fill.
add("head", "Head", "bust", [T([0, PLINTH, 0], yawQ(HEAD_YAW))]);
for (const [id, name, model, material] of [
  ["head-skin", "Skin", "head", M.skin],
  ["head-eyes", "Eyes", "eyes", M.eye],
  ["head-eyebrows", "Eyebrows", "eyebrows", M.brows],
  ["head-eyelashes", "Eyelashes", "eyelashes", M.lashes],
  ["head-hair", "Hair", "hair", M.hair],
])
  add(id, name, "head", [T(), mesh(`asset:models/makehuman_${model}.glb`, material)]);

// The fill: a soft area light from the viewer's left, above, toward the face; contact shadows for the creases the
// shadow maps miss. The sun behind the study is the key and the rim.
const FILL_FROM = [-0.95, 2.3, 1.4], FILL_AT = [0, PLINTH + 0.2, BUST_Z];
const fillYaw = (Math.atan2(FILL_AT[0] - FILL_FROM[0], FILL_AT[2] - FILL_FROM[2]) * 180) / Math.PI;
const fillPitch = (Math.atan2(FILL_AT[1] - FILL_FROM[1], Math.hypot(FILL_AT[0] - FILL_FROM[0], FILL_AT[2] - FILL_FROM[2])) * 180) / Math.PI;
add("fill", "Fill Light (area)", "study", [
  T(FILL_FROM, viewQ(fillYaw, fillPitch)),
  C("engine.Light", { type: "area", unit: "nits", intensity: 15000, color: [1, 0.95, 0.9, 1], width: 0.9, height: 0.6, contactShadows: true, contactShadowLength: 0.15 }),
]);

const studyPrefab = tool.prefab("closeup/character_study", nodes, "station 4: the character study (a MakeHuman head and shoulders on a plinth: skin, eyes, eyebrows, eyelashes, hair; a fill area light)");

// =====================================================================================================================
// Scene: at the pier's end (the pier runs west along z 12 to x -67.5, its deck at y 1.75), facing east along the pier,
// so a viewer walking out sees the study against the low sun
// =====================================================================================================================

const AT = [-66.3, 1.75, 12], FACING = yawQ(90);
const world = (p) => {
  const r = qRot(FACING, p);
  return [AT[0] + r[0], AT[1] + r[1], AT[2] + r[2]];
};
tool.add(inst("c-study", "Character Study (station 4)", studyPrefab, null, AT, FACING));
// The viewpoint: on the deck 1.9 m from the bust, at standing eye height, looking west along the pier at the face.
const VIEW = [0, 1.6, BUST_Z + 1.9], FACE = [0, PLINTH + 0.2, BUST_Z];
const viewPitch = (Math.atan2(VIEW[1] - FACE[1], VIEW[2] - FACE[2]) * 180) / Math.PI;
tool.add(n("c-station-4", "Station 4: The Character Study", "viewpoints", [T(world(VIEW), qMul(FACING, qMul(yawQ(180), qAxis([1, 0, 0], viewPitch))))]));
tool.mergeScene((scene) => {
  if (!scene.nodes.some((x) => x.id === "viewpoints")) throw new Error("the scene has no viewpoints group");
});
tool.writeLicences("Materials and the character study (M9, M9b)");
console.log(`${migrated} materials given parallax; ${tool.written.length} files, ${tool.nodes.length} scene nodes, ${nodes.length} prefab nodes; viewpoint at ${world(VIEW).map(r3)}`);
