/**
 * Volumetric fog's froxel passes (ADR 0675) as shader source: KSL (ADR 0250) for the media and lighting pass, the
 * temporal blend, the prefix-scan integration and the apply-to-opaque pass, with each pass's entry function, language
 * glue (the sun's shadow taps), uniforms and samplers. `volumetricFog.ts` registers and runs them; the lookup they share
 * with the height-fog hook is `froxelLookup.ts`, the fog densities `heightFog.ts`'s. Conventions (atlas layout, slices,
 * matrix rows) are `render/volumetricGrid.ts`'s.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { SPHERE_TEXTURE, SPHERES_PER_ROW, TILE_FROXELS, TILE_SPHERES, TILE_TEXELS } from "../volumetricGrid";
import { FROXEL_ATLAS, FROXEL_CAMERA, FROXEL_LOOKUP, FROXEL_LOOKUP_UNIFORMS, FROXEL_MATH } from "./froxelLookup";
import { FOG_MEDIA_UNIFORMS, fogMediaShader } from "./heightFog";

/** The most point and spot lights that light the fog (the nearest the camera). */
export const VOLUMETRIC_LIGHT_MAX = 8;
/** vec4s per light in `VolumetricFogSettings.lights`: (position, range), (colour × intensity, cos inner), (direction, cos outer). */
export const VOLUMETRIC_LIGHT_VEC4S = 3;
/** The most GPU-executor particle systems pass 1 reads a frame. */
export const VOLUMETRIC_GPU_SYSTEMS = 4;
/** The most slots of one GPU-executor system pass 1 reads. */
export const VOLUMETRIC_GPU_SLOTS = 256;


/** The froxel passes' segment maths: phase, a froxel's own segment, composing two, the ray's length per unit of depth. */
const FROXEL_SEGMENTS = shaderSource(/* KSL */ `
FN(KF, mycoHGPhase, KF cosTheta, KF g) {
  VAR(KF, g2) = g * g;
  VAR(KF, d) = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (12.566370614359172 * d * sqrt(d));
}
FN(KV4, mycoFroxelSegment, KV4 media, KF len) {
  VAR(KF, sigma) = max(media.w, 0.0);
  VAR(KF, t) = exp(-sigma * len);
  if (sigma > 1e-6) {
    VAR(KF, k) = (1.0 - t) / sigma;
    return KV4(media.x * k, media.y * k, media.z * k, t);
  }
  return KV4(media.x * len, media.y * len, media.z * len, t);
}
FN(KV4, mycoFroxelCompose, KV4 near, KV4 far) {
  return KV4(near.x + near.w * far.x, near.y + near.w * far.y, near.z + near.w * far.z, near.w * far.w);
}
FN(KF, mycoFroxelRayScale, KV2 uv, KV4 proj, KV4 proj2) {
  VAR(KF, dx) = ((uv.x * 2.0 - 1.0) * proj2.z - proj.z) / proj.x;
  VAR(KF, dy) = ((uv.y * 2.0 - 1.0) * proj2.z - proj.w) / proj.y;
  return sqrt(1.0 + dx * dx + dy * dy);
}
`);

/** What every pass shares: a froxel's indices from its atlas texel, its screen position, and a point's world position. */
const PASS_COMMON = shaderSource(/* KSL */ `
UNIFORM(KV4[3], mycoVolInvView);
FN(KV4, mycoFroxelAt, KV2 uv) {
  VAR(KV4, g) = UNI(mycoVolGrid);
  VAR(KF, px) = floor(uv.x * g.x * g.z);
  VAR(KF, py) = floor(uv.y * g.y * g.w);
  VAR(KF, tx) = floor(px / g.x);
  VAR(KF, ty) = floor(py / g.y);
  return KV4(px - tx * g.x, py - ty * g.y, tx + ty * g.z, 0.0);
}
FN(KV2, mycoFroxelScreen, KV4 f) {
  return KV2((f.x + 0.5) / UNI(mycoVolGrid).x, (f.y + 0.5) / UNI(mycoVolGrid).y);
}
FN(KV3, mycoFroxelWorld, KV2 uv, KF z) {
  VAR(KV4, p) = UNI(mycoVolProj);
  VAR(KV4, q) = UNI(mycoVolProj2);
  VAR(KF, w) = q.z * z + q.w;
  VAR(KF, x) = ((uv.x * 2.0 - 1.0) * w - p.z * z - q.x) / p.x;
  VAR(KF, y) = ((uv.y * 2.0 - 1.0) * w - p.w * z - q.y) / p.y;
  return mycoFroxelToView(KV3(x, y, z), UNI(mycoVolInvView)[0], UNI(mycoVolInvView)[1], UNI(mycoVolInvView)[2]);
}
FN(KV3, mycoFroxelEye) {
  return KV3(UNI(mycoVolInvView)[0].w, UNI(mycoVolInvView)[1].w, UNI(mycoVolInvView)[2].w);
}
FN(KV3, mycoFroxelViewDir, KV3 p) {
  if (abs(UNI(mycoVolProj2).w) < 1e-6) { return normalize(p - mycoFroxelEye()); }
  return normalize(KV3(UNI(mycoVolInvView)[0].z, UNI(mycoVolInvView)[1].z, UNI(mycoVolInvView)[2].z));
}
`);

/** GPU-executor systems' sphere reads, one function per texture (a texture is named, not indexed). */
function gpuSystemsKsl(): string {
  let s = "";
  for (let k = 0; k < VOLUMETRIC_GPU_SYSTEMS; k++) {
    s += `
TEXTURE2D(mycoVolGpu${k});
FN(KV4, mycoVolGpuParticles${k}, KV3 p) {
  VAR(KV4, acc) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KV4, bounds) = UNI(mycoVolGpuInfo)[${k * 2}];
  if (distance(p, bounds.xyz) > bounds.w) { return acc; }
  VAR(KV4, info) = UNI(mycoVolGpuInfo)[${k * 2 + 1}];
  VAR(KI, n) = KI(info.x + 0.5);
  for (VAR(KI, s) = 0; s < ${VOLUMETRIC_GPU_SLOTS}; s++) {
    if (s >= n) { break; }
    VAR(KF, u) = (KF(s) + 0.5) / info.y;
    VAR(KV4, a) = KTEX(mycoVolGpu${k}, KV2(u, 0.5 / 3.0));
    if (a.w > 0.0) {
      acc = acc + mycoVolSphereAt(p, a, KTEX(mycoVolGpu${k}, KV2(u, 1.5 / 3.0)), KTEX(mycoVolGpu${k}, KV2(u, 2.5 / 3.0)).x);
    }
  }
  return acc;
}
`;
  }
  return s;
}

/**
 * Pass 1: media and lighting. With the sun's shadow read (`VOL_SUN_CSM`, `VOL_SUN_MAP`), `mycoVolShadowTap(uvz, layer)` is
 * the language glue's (a depth-array or depth texture compared); without, it's lit.
 */
const MEDIA = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolJitter);
UNIFORM(KV4, mycoVolAlbedo);
UNIFORM(KV4, mycoVolAmbient);
UNIFORM(KV4, mycoVolSun);
UNIFORM(KV4, mycoVolSunDir);
UNIFORM(KV4[16], mycoVolCascades);
UNIFORM(KV4, mycoVolShadowInfo);
UNIFORM(KV4, mycoVolLightInfo);
UNIFORM(KV4[${VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S}], mycoVolLights);
UNIFORM(KV4[${VOLUMETRIC_GPU_SYSTEMS * 2}], mycoVolGpuInfo);
TEXTURE2D(mycoVolSpheres);
TEXTURE2D(mycoVolTiles);
FN(KV4, mycoVolSphereAt, KV3 p, KV4 a, KV4 b, KF falloff) {
  VAR(KF, d) = distance(p, a.xyz);
  if (d >= a.w) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KF, r) = d / a.w;
  VAR(KF, s) = max(b.w, 0.0) * pow(max(1.0 - r * r, 1e-6), max(falloff, 0.0));
  return KV4(b.x * s, b.y * s, b.z * s, s);
}
FN(KF, mycoVolPick, KV4 v, KI c) {
  if (c == 0) { return v.x; }
  if (c == 1) { return v.y; }
  if (c == 2) { return v.z; }
  return v.w;
}
FN(KV4, mycoVolCpuParticles, KV3 p, KV4 f) {
  VAR(KV4, acc) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KF, tile) = floor(f.x / ${TILE_FROXELS}.0) + floor(f.y / ${TILE_FROXELS}.0) * UNI(mycoVolLightInfo).y;
  VAR(KF, v) = (tile + 0.5) / max(UNI(mycoVolLightInfo).z, 1.0);
  VAR(KI, n) = KI(KTEX(mycoVolTiles, KV2(0.5 / ${TILE_TEXELS}.0, v)).x + 0.5);
  for (VAR(KI, s) = 0; s < ${TILE_SPHERES}; s++) {
    if (s >= n) { break; }
    VAR(KV4, four) = KTEX(mycoVolTiles, KV2((KF(1 + s / 4) + 0.5) / ${TILE_TEXELS}.0, v));
    VAR(KF, idx) = mycoVolPick(four, s % 4);
    VAR(KF, row) = floor(idx / ${SPHERES_PER_ROW}.0);
    VAR(KF, col) = idx - row * ${SPHERES_PER_ROW}.0;
    VAR(KF, sv) = (row + 0.5) / ${SPHERE_TEXTURE.height}.0;
    VAR(KV4, a) = KTEX(mycoVolSpheres, KV2((col * 3.0 + 0.5) / ${SPHERE_TEXTURE.width}.0, sv));
    VAR(KV4, b) = KTEX(mycoVolSpheres, KV2((col * 3.0 + 1.5) / ${SPHERE_TEXTURE.width}.0, sv));
    VAR(KV4, c) = KTEX(mycoVolSpheres, KV2((col * 3.0 + 2.5) / ${SPHERE_TEXTURE.width}.0, sv));
    acc = acc + mycoVolSphereAt(p, a, b, c.x);
  }
  return acc;
}
${gpuSystemsKsl()}
#ifndef VOL_SUN_CSM
#ifndef VOL_SUN_MAP
FN(KF, mycoVolShadowTap, KV3 uvz, KF layer) {
  return 1.0;
}
#endif
#endif
FN(KF, mycoVolSunShadow, KV3 p) {
  VAR(KI, n) = KI(UNI(mycoVolSunDir).w + 0.5);
  VAR(KV4, info) = UNI(mycoVolShadowInfo);
  for (VAR(KI, c) = 0; c < 4; c++) {
    if (c >= n) { break; }
    VAR(KI, b) = c * 4;
    VAR(KV4, r0) = UNI(mycoVolCascades)[b];
    VAR(KV4, r1) = UNI(mycoVolCascades)[b + 1];
    VAR(KV4, r2) = UNI(mycoVolCascades)[b + 2];
    VAR(KV4, r3) = UNI(mycoVolCascades)[b + 3];
    VAR(KF, w) = dot(r3.xyz, p) + r3.w;
    VAR(KV3, ndc) = KV3((dot(r0.xyz, p) + r0.w) / w, (dot(r1.xyz, p) + r1.w) / w, (dot(r2.xyz, p) + r2.w) / w);
    VAR(KF, z) = ndc.z * 0.5 + 0.5;
    if (info.w > 0.5) { z = ndc.z; }
    if (abs(ndc.x) < 0.98 && abs(ndc.y) < 0.98 && z >= 0.0 && z < 1.0) {
      VAR(KF, u) = ndc.x * 0.5 + 0.5;
      VAR(KF, v) = ndc.y * 0.5 + 0.5;
      VAR(KF, o) = 0.5 * info.y;
      VAR(KF, layer) = KF(c);
      VAR(KF, lit) = mycoVolShadowTap(KV3(u - o, v - o, z), layer) + mycoVolShadowTap(KV3(u + o, v - o, z), layer) + mycoVolShadowTap(KV3(u - o, v + o, z), layer) + mycoVolShadowTap(KV3(u + o, v + o, z), layer);
      return mix(info.z, 1.0, lit * 0.25);
    }
  }
  return 1.0;
}
FN(KV3, mycoVolLocalLights, KV3 p, KV3 vdir, KF g) {
  VAR(KV3, sum) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoVolLightInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${VOLUMETRIC_LIGHT_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KV4, l0) = UNI(mycoVolLights)[i * 3];
    VAR(KV4, l1) = UNI(mycoVolLights)[i * 3 + 1];
    VAR(KV4, l2) = UNI(mycoVolLights)[i * 3 + 2];
    VAR(KV3, d) = l0.xyz - p;
    VAR(KF, d2) = dot(d, d);
    VAR(KV3, l) = d / max(sqrt(d2), 1e-4);
    VAR(KF, att) = 1.0 / max(d2, 1e-4);
    if (l0.w > 0.0) {
      VAR(KF, x) = d2 / (l0.w * l0.w);
      VAR(KF, win) = clamp(1.0 - x * x, 0.0, 1.0);
      att = att * win * win;
    }
    if (l2.w > -1.5) {
      VAR(KF, cd) = dot(KV3(0.0, 0.0, 0.0) - l, l2.xyz);
      VAR(KF, cone) = clamp((cd - l2.w) / max(l1.w - l2.w, 1e-3), 0.0, 1.0);
      att = att * cone * cone;
    }
    sum = sum + l1.xyz * (att * mycoHGPhase(dot(vdir, l), g));
  }
  return sum;
}
FN(KV4, mycoVolMediaAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  if (f.z >= UNI(mycoVolInfo).y) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV2, suv) = mycoFroxelScreen(f);
  VAR(KF, z) = mycoFroxelDepth(f.z + UNI(mycoVolJitter).x, UNI(mycoVolInfo));
  VAR(KV3, p) = mycoFroxelWorld(suv, z);
  VAR(KF, h) = mycoHeightFogDensity(p);
  VAR(KV4, m) = KV4(h, h, h, h) + mycoFogVolumeDensityAt(p) + mycoVolCpuParticles(p, f);
  VAR(KF, gpu) = UNI(mycoVolLightInfo).w;
${Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => `  if (gpu > ${k}.5) { m = m + mycoVolGpuParticles${k}(p); }`).join("\n")}
  if (m.w <= 1e-7) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV3, vdir) = mycoFroxelViewDir(p);
  VAR(KF, g) = UNI(mycoVolAlbedo).w;
  VAR(KV3, light) = UNI(mycoVolAmbient).xyz + mycoVolLocalLights(p, vdir, g);
  VAR(KV4, sun) = UNI(mycoVolSun);
  if (sun.x + sun.y + sun.z > 0.0) {
    light = light + sun.xyz * (mycoHGPhase(dot(vdir, UNI(mycoVolSunDir).xyz), g) * mycoVolSunShadow(p));
  }
  VAR(KV3, scat) = KV3(m.x, m.y, m.z) * UNI(mycoVolAlbedo).xyz;
  VAR(KV3, ls) = scat * light;
  return KV4(ls.x, ls.y, ls.z, m.w);
}
`);

/** Pass 2: the temporal blend with the reprojected history. */
const TEMPORAL = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolPrevInfo);
UNIFORM(KV4[3], mycoVolPrevView);
UNIFORM(KV4, mycoVolPrevProj);
UNIFORM(KV4, mycoVolPrevProj2);
TEXTURE2D(mycoVolCurrent);
TEXTURE2D(mycoVolHistory);
FN(KV4, mycoVolTemporalAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  VAR(KF, n) = UNI(mycoVolInfo).y;
  if (f.z >= n) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV2, suv) = mycoFroxelScreen(f);
  VAR(KV4, cur) = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, f.z, UNI(mycoVolGrid)));
  if (UNI(mycoVolPrevInfo).x < 0.5) { return cur; }
  VAR(KV3, p) = mycoFroxelWorld(suv, mycoFroxelDepth(f.z + 0.5, UNI(mycoVolInfo)));
  VAR(KV3, v) = mycoFroxelToView(p, UNI(mycoVolPrevView)[0], UNI(mycoVolPrevView)[1], UNI(mycoVolPrevView)[2]);
  if (v.z <= 0.0) { return cur; }
  VAR(KV2, puv) = mycoFroxelUv(v, UNI(mycoVolPrevProj), UNI(mycoVolPrevProj2));
  VAR(KF, w) = mycoFroxelSliceOf(v.z, UNI(mycoVolPrevInfo));
  if (puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0 || w < 0.0 || w > n) { return cur; }
  VAR(KF, s) = clamp(w - 0.5, 0.0, n - 1.0);
  VAR(KF, k0) = floor(s);
  VAR(KV4, h0) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, k0, UNI(mycoVolGrid)));
  VAR(KV4, h1) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, min(k0 + 1.0, n - 1.0), UNI(mycoVolGrid)));
  VAR(KV4, h) = max(mix(h0, h1, s - k0), KV4(0.0, 0.0, 0.0, 0.0));
  return mix(cur, h, 0.9);
}
`);

/** Pass 3: one step of the prefix scan (the first forms each froxel's segment from its scattering and extinction). */
const SCAN = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolScan);
TEXTURE2D(mycoVolScanIn);
FN(KV4, mycoVolScanSegment, KV2 suv, KF k) {
  VAR(KV4, v) = KTEX(mycoVolScanIn, mycoFroxelAtlasUv(suv, k, UNI(mycoVolGrid)));
  if (UNI(mycoVolScan).y < 0.5) { return v; }
  VAR(KF, len) = (mycoFroxelDepth(k + 1.0, UNI(mycoVolInfo)) - mycoFroxelDepth(k, UNI(mycoVolInfo))) * mycoFroxelRayScale(suv, UNI(mycoVolProj), UNI(mycoVolProj2));
  return mycoFroxelSegment(v, len);
}
FN(KV4, mycoVolScanAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  if (f.z >= UNI(mycoVolInfo).y) { return KV4(0.0, 0.0, 0.0, 1.0); }
  VAR(KV2, suv) = mycoFroxelScreen(f);
  VAR(KV4, cur) = mycoVolScanSegment(suv, f.z);
  VAR(KF, off) = UNI(mycoVolScan).x;
  if (f.z >= off) { cur = mycoFroxelCompose(mycoVolScanSegment(suv, f.z - off), cur); }
  return cur;
}
`);

/** Pass 4: apply to the opaque scene from its view depth; the analytic fog beyond the grid. */
const APPLY = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolApply);
TEXTURE2D(mycoVolColor);
TEXTURE2D(mycoVolDepth);
FN(KV4, mycoVolApplyAt, KV2 uv) {
  VAR(KV4, c) = KTEX(mycoVolColor, uv);
  VAR(KF, z) = KTEX(mycoVolDepth, uv).x;
  VAR(KF, end) = UNI(mycoVolInfo).w;
  VAR(KV4, s) = KV4(0.0, 0.0, 0.0, 1.0);
  if (z >= UNI(mycoVolApply).x || z <= end) {
    s = mycoFroxelIntegrated(uv, min(z, end));
  } else {
    VAR(KV3, p) = mycoFroxelWorld(uv, z);
    s = mycoFroxelCompose(mycoFroxelIntegrated(uv, end), mycoAnalyticFog(p, mycoFroxelEnd(p, mycoFroxelEye(), z)));
  }
  return KV4(c.x * s.w + s.x, c.y * s.w + s.y, c.z * s.w + s.z, c.w);
}
`);

const SHADOW_GLSL = `
#ifdef VOL_SUN_CSM
uniform highp sampler2DArrayShadow volShadow;
float mycoVolShadowTap(vec3 uvz, float layer) { return texture(volShadow, vec4(uvz.xy, layer, uvz.z)); }
#else
#ifdef VOL_SUN_MAP
uniform highp sampler2DShadow volShadow;
float mycoVolShadowTap(vec3 uvz, float layer) { return texture(volShadow, uvz); }
#endif
#endif
`;

const SHADOW_WGSL = `
#ifdef VOL_SUN_CSM
var volShadowSampler: sampler_comparison;
var volShadow: texture_depth_2d_array;
fn mycoVolShadowTap(uvz: vec3f, layer: f32) -> f32 { return textureSampleCompareLevel(volShadow, volShadowSampler, uvz.xy, i32(layer), uvz.z); }
#else
#ifdef VOL_SUN_MAP
var volShadowSampler: sampler_comparison;
var volShadow: texture_depth_2d;
fn mycoVolShadowTap(uvz: vec3f, layer: f32) -> f32 { return textureSampleCompareLevel(volShadow, volShadowSampler, uvz.xy, uvz.z); }
#endif
#endif
`;

/** One froxel pass's shader: its name, KSL source, entry function, glue, uniforms and samplers. */
export interface PassShader {
  name: string;
  source: ShaderSource;
  entry: string;
  glsl?: string;
  wgsl?: string;
  uniforms: readonly string[];
  samplers: readonly string[];
}

const CAMERA_UNIFORMS = [...FROXEL_LOOKUP_UNIFORMS, "mycoVolInvView"];

/** The four froxel passes' shaders. */
export const VOLUMETRIC_PASSES: Readonly<Record<"media" | "temporal" | "scan" | "apply", PassShader>> = {
  media: {
    name: "mycoVolMedia",
    source: shaderSource(fogMediaShader(), FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, FROXEL_SEGMENTS, MEDIA),
    entry: "mycoVolMediaAt",
    glsl: SHADOW_GLSL,
    wgsl: SHADOW_WGSL,
    uniforms: [...CAMERA_UNIFORMS, ...FOG_MEDIA_UNIFORMS, "mycoVolJitter", "mycoVolAlbedo", "mycoVolAmbient", "mycoVolSun", "mycoVolSunDir", "mycoVolCascades", "mycoVolShadowInfo", "mycoVolLightInfo", "mycoVolLights", "mycoVolGpuInfo"],
    samplers: ["mycoVolSpheres", "mycoVolTiles", ...Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => `mycoVolGpu${k}`)],
  },
  temporal: {
    name: "mycoVolTemporal",
    source: shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, TEMPORAL),
    entry: "mycoVolTemporalAt",
    uniforms: [...CAMERA_UNIFORMS, "mycoVolPrevInfo", "mycoVolPrevView", "mycoVolPrevProj", "mycoVolPrevProj2"],
    samplers: ["mycoVolCurrent", "mycoVolHistory"],
  },
  scan: {
    name: "mycoVolScan",
    source: shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, FROXEL_SEGMENTS, SCAN),
    entry: "mycoVolScanAt",
    uniforms: [...CAMERA_UNIFORMS, "mycoVolScan"],
    samplers: ["mycoVolScanIn"],
  },
  apply: {
    name: "mycoVolApply",
    source: shaderSource(fogMediaShader(), FROXEL_LOOKUP, PASS_COMMON, FROXEL_SEGMENTS, APPLY),
    entry: "mycoVolApplyAt",
    uniforms: [...CAMERA_UNIFORMS, ...FOG_MEDIA_UNIFORMS, "mycoVolApply"],
    samplers: ["mycoVolColor", "mycoVolDepth", FROXEL_ATLAS],
  },
};

/** The passes compile the analytic fog in always; its values (zero when off) are uniforms. */
export const MEDIA_DEFINES = "#define MYCO_HEIGHT_FOG\n#define MYCO_FOG_VOLUMES\n";
