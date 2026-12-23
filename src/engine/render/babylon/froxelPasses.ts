/**
 * Volumetric fog's froxel passes (ADR 0675) as shader source: KSL (ADR 0250) for the media and lighting pass, the
 * temporal blend, the prefix-scan integration and the apply-to-opaque pass, with each pass's entry function, language
 * glue (the sun's shadow taps), uniforms and samplers. `volumetricFog.ts` registers and runs them; the lookup they share
 * with the height-fog hook is `froxelLookup.ts`, the fog densities `heightFog.ts`'s. Conventions (atlas layout, slices,
 * matrix rows) are `render/volumetricGrid.ts`'s.
 *
 * The media pass's medium comes from fog graphs (ADR 0676): the Fog's graph and up to `FOG_GRAPH_MAX` fog-volume
 * graphs, each a KSL function compiled from a shader graph with the Fog target. `mediaPass(code)` builds the pass for
 * one set of them; equal keys are the same shader.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { CELL_SLICES, CELL_TEXEL_SLOTS, GPU_CELL_TEXELS, SPHERE_TEXTURE, SPHERES_PER_ROW, TILE_FROXELS, TILE_SPHERES, TILE_TEXELS, VOLUMETRIC_GPU_SLOTS, VOLUMETRIC_GPU_SYSTEMS } from "../volumetricGrid";
import { FOG_VOLUME_MAX } from "../fogVolumes";
import { FROXEL_ATLAS, FROXEL_CAMERA, FROXEL_LOOKUP, FROXEL_LOOKUP_UNIFORMS, FROXEL_MATH } from "./froxelLookup";
import { FOG_MEDIA_UNIFORMS, fogMediaShader } from "./heightFog";
import { PROBE_VOLUME_VEC4S, PROBE_VOLUMES_PER_VIEW } from "../probeVolume/selection";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS } from "./viewportScale";
import { VSM_RECEIVER_DECLARATIONS, VSM_RECEIVER_FUNCTIONS } from "../vsm/receiver";
import { COOKIE_LOOKUP, COOKIE_ROW_VEC4S } from "../lights/cookieRows";

/** The most point and spot lights that light the fog (the nearest the camera). */
export const VOLUMETRIC_LIGHT_MAX = 8;
/** vec4s per light in `VolumetricFogSettings.lights`: (position, range), (colour × intensity, cos inner), (direction, cos outer). */
export const VOLUMETRIC_LIGHT_VEC4S = 3;

/**
 * ADR 0785 §2.4, T22: the media pass's cookie table, `COOKIE_ROW_VEC4S` vec4s per packed light in the lights' order
 * (`writeCookieRow`, kind 0 without one), and its atlas. The atlas is declared without `VOL_MANY_LIGHTS` only (its
 * volume lights the froxels then, and a stage has 16 textures); the table always (a uniform buffer's layout is fixed).
 */
export const VOLUMETRIC_COOKIES = "mycoVolCookies";
export const VOLUMETRIC_COOKIE_ATLAS = "mycoVolCookieAtlas";
// The GPU systems' limits and the cell texture's layout (the grid's maths since ADR 0771 sizes grids by them).
export { VOLUMETRIC_GPU_SLOTS, VOLUMETRIC_GPU_SYSTEMS, gpuCellsSize } from "../volumetricGrid";
const CELL_TEXELS = GPU_CELL_TEXELS;

/** The most distinct fog-volume graphs one media pass runs (ADR 0676); volumes beyond them take the first. */
export const FOG_GRAPH_MAX = 4;
/**
 * vec4s per fog volume in `mycoVolVolumes` (ADR 0676): the world-to-unit-sphere matrix's three rows, the graph's `s0`…`s3`
 * (colour and density; falloff; noise and its scale; wind) and (graph index, 0, 0, 0).
 */
export const FOG_GRAPH_VOLUME_VEC4S = 8;

/**
 * The fog graphs one media pass runs (ADR 0676), as the fog feature hands them over: each a KSL function
 * `FN(KV4, fn, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3)` returning (albedo, density) and setting the global
 * `emission`.
 */
export interface FogMediaCode {
  /** Equal keys: the same code. */
  readonly key: string;
  /** The KSL: helpers once, then each graph's uniforms and functions. */
  readonly code: string;
  /** The Fog's graph. */
  readonly global: { readonly fn: string; readonly emission: string };
  /** The fog-volume graphs, by the index a volume's last vec4 names (at most `FOG_GRAPH_MAX`; at least one). */
  readonly volumes: readonly { readonly fn: string; readonly emission: string }[];
  /** The uniforms the graphs declare (their properties), which the pass binds. */
  readonly uniforms: readonly string[];
}

/** The media pass's own uniforms for the graphs: the time and the render origin, the Fog's `s0`…`s3`, the volumes and how many. */
const GRAPH_UNIFORMS = ["mycoVolTime", "mycoVolFog", "mycoVolVolumeInfo", "mycoVolVolumes"];

/** The KSL calling one set of fog graphs: the Fog's, and each fog volume's whose unit sphere holds the point. */
function graphMediaKsl(code: FogMediaCode): string {
  const V = FOG_GRAPH_VOLUME_VEC4S;
  const volumes = code.volumes.slice(0, FOG_GRAPH_MAX);
  // The graphs' World Position is the world's (ADR 0786 §3.2): render space plus the render origin (`mycoVolTime.yzw`),
  // so noise and heights stay put on a rebase; a volume's Object Position stays its unit-sphere point.
  const call = (g: { fn: string; emission: string }, l: string, s: string) =>
    `v = ${g.fn}(w, ${l}, t, ${s}0, ${s}1, ${s}2, ${s}3);\n      mycoVolEmit = mycoVolEmit + ${g.emission};`;
  const dispatch = volumes
    .map((g, k) => (k === 0 ? `      if (k <= 0) {\n      ${call(g, "l", "s")}\n      }` : `      if (k == ${k}) {\n      ${call(g, "l", "s")}\n      }`))
    .join("\n");
  return `
UNIFORM(KV4, mycoVolTime);
UNIFORM(KV4[4], mycoVolFog);
UNIFORM(KV4, mycoVolVolumeInfo);
UNIFORM(KV4[${FOG_VOLUME_MAX * V}], mycoVolVolumes);
GLOBAL(KV3, mycoVolEmit);
FN(KV4, mycoVolGlobalMedia, KV3 p) {
  VAR(KF, t) = UNI(mycoVolTime).x;
  VAR(KV3, w) = p + UNI(mycoVolTime).yzw;
  VAR(KV4, v) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KV4, f0) = UNI(mycoVolFog)[0];
  VAR(KV4, f1) = UNI(mycoVolFog)[1];
  VAR(KV4, f2) = UNI(mycoVolFog)[2];
  VAR(KV4, f3) = UNI(mycoVolFog)[3];
  ${call(code.global, "w", "f").replace(/\n\s+/g, "\n  ")}
  return KV4(v.x * v.w, v.y * v.w, v.z * v.w, v.w);
}
FN(KV4, mycoVolVolumeMedia, KV3 p) {
  VAR(KF, t) = UNI(mycoVolTime).x;
  VAR(KV3, w) = p + UNI(mycoVolTime).yzw;
  VAR(KV4, acc) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoVolVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${V};
    VAR(KV4, r0) = UNI(mycoVolVolumes)[b];
    VAR(KV4, r1) = UNI(mycoVolVolumes)[b + 1];
    VAR(KV4, r2) = UNI(mycoVolVolumes)[b + 2];
    VAR(KV3, l) = KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
    if (dot(l, l) < 1.0) {
      VAR(KV4, s0) = UNI(mycoVolVolumes)[b + 3];
      VAR(KV4, s1) = UNI(mycoVolVolumes)[b + 4];
      VAR(KV4, s2) = UNI(mycoVolVolumes)[b + 5];
      VAR(KV4, s3) = UNI(mycoVolVolumes)[b + 6];
      VAR(KI, k) = KI(UNI(mycoVolVolumes)[b + 7].x + 0.5);
      VAR(KV4, v) = KV4(0.0, 0.0, 0.0, 0.0);
${dispatch}
      acc = acc + KV4(v.x * v.w, v.y * v.w, v.z * v.w, v.w);
    }
  }
  return acc;
}
`;
}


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
  VAR(KF, tx) = floor((px + 0.5) / g.x);
  VAR(KF, ty) = floor((py + 0.5) / g.y);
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

const each = (line: (k: number) => string): string => Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => line(k)).join("\n");

/**
 * What the cells pass writes and the media pass reads: the systems, and how a grid's cells lie in the texture
 * (`gpuCellsSize`): `mycoVolCellCounts()` is (tiles across, tiles down, depth cells, 0).
 */
const GPU_CELLS = shaderSource(/* KSL */ `
UNIFORM(KV4[${VOLUMETRIC_GPU_SYSTEMS * 2}], mycoVolGpuInfo);
FN(KV4, mycoVolCellCounts) {
  return KV4(ceil(UNI(mycoVolGrid).x / ${TILE_FROXELS}.0), ceil(UNI(mycoVolGrid).y / ${TILE_FROXELS}.0), ceil(UNI(mycoVolInfo).y / ${CELL_SLICES}.0), 0.0);
}
`);

/**
 * Before pass 1 (ADR 0750): which of the GPU systems' spheres reach each cell of the grid (8 × 8 columns by
 * `CELL_SLICES` slices), as a bit per slot, so a froxel reads only those near it. A cell is tested by the box
 * around its piece of the view. The systems seldom have bounds: without this every froxel read every particle.
 */
const CELLS = shaderSource(/* KSL */ `
${each((k) => `TEXTURE2D(mycoVolGpu${k});`)}
FN(KV4, mycoVolCellSphere, KF system, KF slot) {
  VAR(KV4, info) = UNI(mycoVolGpuInfo)[KI(system + 0.5) * 2 + 1];
  if (slot >= info.x) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV2, at) = KV2((slot + 0.5) / info.y, 0.5 / 3.0);
${each((k) => `  if (system < ${k}.5) { return KTEX(mycoVolGpu${k}, at); }`)}
  return KV4(0.0, 0.0, 0.0, 0.0);
}
FN(KV2, mycoVolCellViewAt, KV2 uv, KF z) {
  VAR(KV4, p) = UNI(mycoVolProj);
  VAR(KV4, q) = UNI(mycoVolProj2);
  VAR(KF, w) = q.z * z + q.w;
  return KV2(((uv.x * 2.0 - 1.0) * w - p.z * z - q.x) / p.x, ((uv.y * 2.0 - 1.0) * w - p.w * z - q.y) / p.y);
}
FN(KV4, mycoVolCellsAt, KV2 uv) {
  VAR(KV4, n) = mycoVolCellCounts();
  VAR(KF, px) = floor(uv.x * n.x * ${CELL_TEXELS}.0);
  VAR(KF, py) = floor(uv.y * n.y * n.z * ${VOLUMETRIC_GPU_SYSTEMS}.0);
  VAR(KF, tx) = floor((px + 0.5) / ${CELL_TEXELS}.0);
  VAR(KF, row) = floor((py + 0.5) / n.y);
  VAR(KF, system) = floor((row + 0.5) / n.z);
  VAR(KF, cell) = row - system * n.z;
  VAR(KV2, t) = KV2(tx, py - row * n.y);
  VAR(KV2, uv0) = t * ${TILE_FROXELS}.0 / UNI(mycoVolGrid).xy;
  VAR(KV2, uv1) = (t + KV2(1.0, 1.0)) * ${TILE_FROXELS}.0 / UNI(mycoVolGrid).xy;
  VAR(KF, z0) = mycoFroxelDepth(cell * ${CELL_SLICES}.0, UNI(mycoVolInfo));
  VAR(KF, z1) = mycoFroxelDepth((cell + 1.0) * ${CELL_SLICES}.0, UNI(mycoVolInfo));
  VAR(KV2, a) = mycoVolCellViewAt(uv0, z0);
  VAR(KV2, b) = mycoVolCellViewAt(uv1, z0);
  VAR(KV2, c) = mycoVolCellViewAt(uv0, z1);
  VAR(KV2, d) = mycoVolCellViewAt(uv1, z1);
  VAR(KV3, lo) = KV3(min(min(a, b), min(c, d)), z0);
  VAR(KV3, hi) = KV3(max(max(a, b), max(c, d)), z1);
  VAR(KF, first) = (px - tx * ${CELL_TEXELS}.0) * ${CELL_TEXEL_SLOTS}.0;
  VAR(KV4, bits) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KF, bit) = 1.0;
  for (VAR(KI, i) = 0; i < 8; i++) {
    VAR(KV4, hit) = KV4(0.0, 0.0, 0.0, 0.0);
    for (VAR(KI, k) = 0; k < 4; k++) {
      VAR(KV4, s) = mycoVolCellSphere(system, first + KF(k * 8 + i));
      if (s.w > 0.0) {
        VAR(KV3, v) = mycoFroxelToView(s.xyz, UNI(mycoVolView)[0], UNI(mycoVolView)[1], UNI(mycoVolView)[2]);
        VAR(KV3, o) = max(max(lo - v, v - hi), KV3(0.0, 0.0, 0.0));
        if (dot(o, o) <= s.w * s.w * 1.001) {
          if (k == 0) { hit.x = bit; }
          if (k == 1) { hit.y = bit; }
          if (k == 2) { hit.z = bit; }
          if (k == 3) { hit.w = bit; }
        }
      }
    }
    bits = bits + hit;
    bit = bit * 2.0;
  }
  return bits / 255.0;
}
`);

/** GPU-executor systems' sphere reads, one function per texture (a texture is named, not indexed). */
function gpuSystemsKsl(): string {
  let s = "\nTEXTURE2D(mycoVolGpuCells);";
  for (let k = 0; k < VOLUMETRIC_GPU_SYSTEMS; k++) {
    s += `
TEXTURE2D(mycoVolGpu${k});
FN(KV4, mycoVolGpuParticles${k}, KV3 p, KV4 f) {
  VAR(KV4, acc) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KV4, bounds) = UNI(mycoVolGpuInfo)[${k * 2}];
  if (distance(p, bounds.xyz) > bounds.w) { return acc; }
  VAR(KV4, info) = UNI(mycoVolGpuInfo)[${k * 2 + 1}];
  VAR(KV4, n) = mycoVolCellCounts();
  VAR(KF, first) = floor(f.x / ${TILE_FROXELS}.0) * ${CELL_TEXELS}.0;
  VAR(KF, row) = ((${k}.0 * n.z + floor(f.z / ${CELL_SLICES}.0)) * n.y + floor(f.y / ${TILE_FROXELS}.0) + 0.5) / max(UNI(mycoVolAtlas).w, 1.0);
  for (VAR(KI, t) = 0; t < ${CELL_TEXELS}; t++) {
    if (KF(t * ${CELL_TEXEL_SLOTS}) >= info.x) { break; }
    VAR(KV4, texel) = floor(KTEX(mycoVolGpuCells, KV2((first + KF(t) + 0.5) / max(UNI(mycoVolAtlas).z, 1.0), row)) * 255.0 + 0.5);
    if (texel.x + texel.y + texel.z + texel.w > 0.0) {
      for (VAR(KI, c) = 0; c < 4; c++) {
        VAR(KF, bits) = mycoVolPick(texel, c);
        for (VAR(KI, b) = 0; b < 8; b++) {
          if (bits < 0.5) { break; }
          VAR(KF, rest) = floor(bits * 0.5);
          if (bits - rest * 2.0 > 0.5) {
            VAR(KF, u) = (KF(t * ${CELL_TEXEL_SLOTS} + c * 8 + b) + 0.5) / info.y;
            acc = acc + mycoVolSphereAt(p, KTEX(mycoVolGpu${k}, KV2(u, 0.5 / 3.0)), KTEX(mycoVolGpu${k}, KV2(u, 1.5 / 3.0)), KTEX(mycoVolGpu${k}, KV2(u, 2.5 / 3.0)).x);
          }
          bits = rest;
        }
      }
    }
  }
  return acc;
}
`;
  }
  return s;
}

/** The media pass's samplers for light probe volumes (ADR 0728), one per volume slot (3D textures, declared by the glue). */
export const VOLUMETRIC_PROBE_SAMPLERS: readonly string[] = Array.from({ length: PROBE_VOLUMES_PER_VIEW }, (_, i) => `mycoVolPV${i}`);

/**
 * The media pass's ambient (ADR 0728): as the PBR materials' irradiance (`probeVolumePlugin.ts`, ADR 0687), light probe
 * volumes replace the uniform ambient where a point lies inside them, the first that holds it winning and fading to the
 * next across its `blendDistance`, then to `mycoVolAmbient.xyz` (the scene's ambient radiance × the Fog's `ambient`).
 * Fog has no normal, so a volume gives its SH averaged over directions: the L0 term × the volume's scale `c.w` (the
 * materials' irradiance is `dot(texel, (1, n))`), × the Fog's `ambient` (`mycoVolAmbient.w`). `mycoVolProbeTap(i, uvw)`
 * samples slot i's 3D texture and is the language glue's (KSL has no 3D textures); here it reads nothing.
 */
const PROBE_AMBIENT = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolAmbient);
UNIFORM(KV4, mycoVolProbeInfo);
UNIFORM(KV4[${PROBE_VOLUMES_PER_VIEW * PROBE_VOLUME_VEC4S}], mycoVolProbes);
#ifndef VOL_PROBE_TAP
FN(KV4, mycoVolProbeTap, KI i, KV3 uvw) {
  return KV4(0.0, 0.0, 0.0, 0.0);
}
#endif
FN(KV3, mycoVolAmbientAt, KV3 p) {
  VAR(KV4, amb) = UNI(mycoVolAmbient);
  VAR(KI, n) = KI(UNI(mycoVolProbeInfo).x + 0.5);
  VAR(KV3, sum) = KV3(0.0, 0.0, 0.0);
  VAR(KF, left) = 1.0;
  for (VAR(KI, i) = 0; i < ${PROBE_VOLUMES_PER_VIEW}; i++) {
    if (i >= n) { break; }
    VAR(KV4, a) = UNI(mycoVolProbes)[i * ${PROBE_VOLUME_VEC4S}];
    VAR(KV4, b) = UNI(mycoVolProbes)[i * ${PROBE_VOLUME_VEC4S} + 1];
    VAR(KV4, c) = UNI(mycoVolProbes)[i * ${PROBE_VOLUME_VEC4S} + 2];
    VAR(KV3, d) = min(p - a.xyz, a.xyz + b.xyz - p);
    VAR(KF, edge) = min(min(d.x, d.y), d.z);
    VAR(KF, w) = 0.0;
    if (edge >= 0.0) { w = 1.0; }
    if (a.w > 0.0) { w = clamp(edge / max(a.w, 1e-4), 0.0, 1.0); }
    if (w > 0.0) {
      VAR(KV3, g) = clamp((p - a.xyz) / b.xyz, KV3(0.0, 0.0, 0.0), KV3(1.0, 1.0, 1.0)) * (c.xyz - KV3(1.0, 1.0, 1.0));
      VAR(KV3, uvw) = (g + KV3(0.5, 0.5, 0.5)) / KV3(3.0 * c.x, c.y, c.z);
      VAR(KF, third) = 1.0 / 3.0;
      VAR(KV3, e) = KV3(mycoVolProbeTap(i, uvw).x, mycoVolProbeTap(i, uvw + KV3(third, 0.0, 0.0)).x, mycoVolProbeTap(i, uvw + KV3(2.0 * third, 0.0, 0.0)).x);
      sum = sum + max(e, KV3(0.0, 0.0, 0.0)) * (c.w * amb.w * left * w);
      left = left * (1.0 - w);
    }
  }
  return sum + amb.xyz * left;
}
`);

/**
 * The sun through the clouds' shadow map at a froxel (ADR 0728), as the PBR materials read it (`cloudShadowMaterial.ts`,
 * ADR 0723): the point is on the sun's ray from the ground point `p.xz − sun.xz / sun.y · max(p.y, 0)`. `mycoVolCloudMap`:
 * the map's centre x, z, 1 / extent, the light let through at the camera (outside the map); `mycoVolCloudSun`:
 * sun.x / sun.y, sun.z / sun.y, whether there is a map (none: 1).
 */
const CLOUD_SHADOW = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolCloudMap);
UNIFORM(KV4, mycoVolCloudSun);
TEXTURE2D(mycoVolCloud);
FN(KF, mycoVolCloudShadow, KV3 p) {
  VAR(KV4, s) = UNI(mycoVolCloudSun);
  if (s.z < 0.5) { return 1.0; }
  VAR(KV4, m) = UNI(mycoVolCloudMap);
  VAR(KF, u) = (p.x - s.x * max(p.y, 0.0) - m.x) * m.z + 0.5;
  VAR(KF, v) = (p.z - s.y * max(p.y, 0.0) - m.y) * m.z + 0.5;
  if (u <= 0.0 || u >= 1.0 || v <= 0.0 || v >= 1.0) { return m.w; }
  return KTEX(mycoVolCloud, KV2(u, v)).x;
}
`);

/** The most points a froxel's media is read at through its slice (pass 1; `mycoVolSampling.x` says how many, ADR 0677). */
const MEDIA_SAMPLES = 4;

/**
 * Pass 1: media and lighting. Under the many-lights pass (ADR 0783 §7, T28; `VOL_MANY_LIGHTS`, WebGPU only) the local
 * lights' in-scatter is read from its froxel volume (`manyLights/volume.ts`: half this grid on each axis, its slices
 * tiled as this atlas) while `mycoVolManyLights.x` is 1: x on, y z w the volume's columns, rows and slices;
 * `mycoVolManyLightsAtlas` its tiles across, its texture's width and height, and this grid's slices. Else, and on
 * WebGL2, the nearest `VOLUMETRIC_LIGHT_MAX` lights' loop, unshadowed, each × its cookie (ADR 0785 §2.4, T22:
 * `mycoVolCookies`' row through `COOKIE_LOOKUP`, at the froxel's point, the level the froxel's footprint across the grid
 * spans on the cookie; kind 0 none). With the sun's shadow read (`VOL_SUN_CSM`,
 * `VOL_SUN_MAP`), `mycoVolShadowTap(uvz, layer)` is the language glue's (a depth-array or depth texture compared); without, it's lit. With the sun on virtual shadow maps
 * (`VOL_SUN_VSM`, WebGPU only: ADR 0782 §5, wave 3 T17) the WGSL glue replaces `mycoVolSunShadow` with a 2 × 2 compare
 * (`vsm/receiver.ts`'s lookup, with `mycoVolVsmPools` its levels and pool columns) at the level of the froxel's width,
 * whose pages the froxels marked (ADR 0812, as Unreal's page marking from froxels); the level above and then the coarse
 * pages, always resident within `shadowDistance`, answer where a page wasn't marked. GLSL never has the define. The ambient is `PROBE_AMBIENT`'s and
 * the sun passes the clouds' shadow map (`CLOUD_SHADOW`), both per froxel (ADR 0728).
 */
const MEDIA = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolSampling);
UNIFORM(KV4, mycoVolJitter);
UNIFORM(KV4, mycoVolAlbedo);
UNIFORM(KV4, mycoVolSun);
UNIFORM(KV4, mycoVolSunDir);
UNIFORM(KV4[16], mycoVolCascades);
UNIFORM(KV4, mycoVolShadowInfo);
UNIFORM(KV4, mycoVolVsm);
UNIFORM(KV4, mycoVolVsmPools);
UNIFORM(KV4, mycoVolLightInfo);
UNIFORM(KV4[${VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S}], mycoVolLights);
UNIFORM(KV4, mycoVolManyLights);
UNIFORM(KV4, mycoVolManyLightsAtlas);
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
#ifndef VOL_SUN_VSM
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
#endif
UNIFORM(KV4[${VOLUMETRIC_LIGHT_MAX * COOKIE_ROW_VEC4S}], mycoVolCookies);
#ifndef VOL_MANY_LIGHTS
TEXTURE2D(mycoVolCookieAtlas);
#endif
GLOBAL(KV3, mycoVolFootX);
GLOBAL(KV3, mycoVolFootY);
FN(KV3, mycoVolCookie, KI i, KV3 p) {
#ifdef VOL_MANY_LIGHTS
  return KV3(1.0, 1.0, 1.0);
#else
  VAR(KI, b) = i * ${COOKIE_ROW_VEC4S};
  VAR(KV4, r1) = UNI(mycoVolCookies)[b + 1];
  if (r1.w < 0.5) { return KV3(1.0, 1.0, 1.0); }
  VAR(KV4, l) = mycoCookieLookup(UNI(mycoVolCookies)[b], r1, UNI(mycoVolCookies)[b + 2], UNI(mycoVolCookies)[b + 3], UNI(mycoVolCookies)[b + 4], p, mycoVolFootX, mycoVolFootY);
  return mycoCookieValue(KTEXLOD(mycoVolCookieAtlas, KV2(l.x, l.y), l.z)) * l.w;
#endif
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
    VAR(KV3, c) = l1.xyz;
    if (att > 0.0) { c = c * mycoVolCookie(i, p); }
    sum = sum + c * (att * mycoHGPhase(dot(vdir, l), g));
  }
  return sum;
}
#ifdef VOL_MANY_LIGHTS
TEXTURE2D(mycoVolManyLightsVolume);
FN(KV4, mycoVolManyLightsTap, KV2 uv, KF k) {
  VAR(KV4, m) = UNI(mycoVolManyLights);
  VAR(KV4, a) = UNI(mycoVolManyLightsAtlas);
  VAR(KF, ty) = floor((k + 0.5) / max(a.x, 1.0));
  VAR(KF, tx) = k - ty * max(a.x, 1.0);
  VAR(KF, x) = tx * m.y + clamp(uv.x * m.y, 0.5, m.y - 0.5);
  VAR(KF, y) = ty * m.z + clamp(uv.y * m.z, 0.5, m.z - 0.5);
  return KTEX(mycoVolManyLightsVolume, KV2(x / max(a.y, 1.0), y / max(a.z, 1.0)));
}
FN(KV4, mycoVolManyLightsAt, KV2 uv, KF w) {
  VAR(KV4, m) = UNI(mycoVolManyLights);
  VAR(KF, kc) = clamp(w * m.w / max(UNI(mycoVolManyLightsAtlas).w, 1.0) - 0.5, 0.0, max(m.w - 1.0, 0.0));
  VAR(KF, k0) = floor(kc);
  return mix(mycoVolManyLightsTap(uv, k0), mycoVolManyLightsTap(uv, min(k0 + 1.0, max(m.w - 1.0, 0.0))), kc - k0);
}
#else
FN(KV4, mycoVolManyLightsAt, KV2 uv, KF w) {
  return KV4(0.0, 0.0, 0.0, 1.0);
}
#endif
FN(KV4, mycoVolMediaAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  if (f.z >= UNI(mycoVolInfo).y) { return KV4(0.0, 0.0, 0.0, 0.0); }
  // ADR 0771: the froxel's sample moves within its column each frame (mycoVolJitter.xy, the same for every froxel; the
  // middle without the temporal blend), which the blend averages over the column. The blend reprojects the column's
  // middle, so the history holds the column's mean, not a point in it.
  VAR(KV2, suv) = KV2((f.x + UNI(mycoVolJitter).x) / UNI(mycoVolGrid).x, (f.y + UNI(mycoVolJitter).y) / UNI(mycoVolGrid).y);
  // The media is the mean of n points through the slice, point i at (i + j) / n (ADR 0677; mycoVolSampling: n, the
  // frame's jitter, how much a froxel's own hash moves it, whether the lighting follows the point). Stable: four points,
  // j = 0.5, the centres of the slice's quarters every frame. Jittered: one point, j the frame's Halton step turned by a
  // hash of the froxel (Hoskins; interleaved gradient noise's structure shows as lines once a froxel spans many pixels),
  // for the temporal blend to average. Jittered supersampled: four points, each jittered within its quarter. The
  // lighting is read once: at the point when there's one (jittered), at the slice's middle otherwise.
  VAR(KV4, smp) = UNI(mycoVolSampling);
  VAR(KV3, h) = fract(KV3(f.x, f.y, f.x + f.z * 7.0) * 0.1031);
  VAR(KF, hd) = dot(h, KV3(h.y, h.z, h.x) + 33.33);
  h = h + hd;
  VAR(KF, j) = fract(smp.y + fract((h.x + h.y) * h.z) * smp.z);
  VAR(KF, n) = max(smp.x, 1.0);
  VAR(KF, wl) = f.z + mix(0.5, j, smp.w);
  VAR(KV3, p) = mycoFroxelWorld(suv, mycoFroxelDepth(wl, UNI(mycoVolInfo)));
  mycoVolEmit = KV3(0.0, 0.0, 0.0);
  VAR(KV4, g) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KV4, m) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KF, gpu) = UNI(mycoVolLightInfo).w;
  for (VAR(KI, i) = 0; i < ${MEDIA_SAMPLES}; i++) {
    if (KF(i) >= n) { break; }
    VAR(KV3, ps) = mycoFroxelWorld(suv, mycoFroxelDepth(f.z + (KF(i) + j) / n, UNI(mycoVolInfo)));
    g = g + mycoVolGlobalMedia(ps) + mycoVolVolumeMedia(ps);
    m = m + mycoVolCpuParticles(ps, f);
${Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => `    if (gpu > ${k}.5) { m = m + mycoVolGpuParticles${k}(ps, f); }`).join("\n")}
  }
  g = g / n;
  m = m / n;
  mycoVolEmit = mycoVolEmit / n;
  VAR(KF, sigma) = g.w + m.w;
  if (sigma <= 1e-7 && dot(mycoVolEmit, mycoVolEmit) <= 0.0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV3, vdir) = mycoFroxelViewDir(p);
  VAR(KF, aniso) = UNI(mycoVolAlbedo).w;
  // ADR 0783 §7 (T28): under the many-lights pass the local lights' in-scatter is its froxel volume's, shadowed (the
  // nearest sampling froxels' estimates, blended); else the nearest 8 lights, unshadowed.
  VAR(KV3, local) = KV3(0.0, 0.0, 0.0);
  if (UNI(mycoVolManyLights).x > 0.5) {
    local = mycoVolManyLightsAt(suv, wl).xyz;
  } else {
    // ADR 0785 T22: the cookies' footprint, the froxel's: its neighbours across the grid at this depth.
    VAR(KF, depth) = mycoFroxelDepth(wl, UNI(mycoVolInfo));
    mycoVolFootX = mycoFroxelWorld(suv + KV2(1.0 / UNI(mycoVolGrid).x, 0.0), depth) - p;
    mycoVolFootY = mycoFroxelWorld(suv + KV2(0.0, 1.0 / UNI(mycoVolGrid).y), depth) - p;
    local = mycoVolLocalLights(p, vdir, aniso);
  }
  VAR(KV3, light) = mycoVolAmbientAt(p) + local;
  VAR(KV4, sun) = UNI(mycoVolSun);
  if (sun.x + sun.y + sun.z > 0.0) {
    light = light + sun.xyz * (mycoHGPhase(dot(vdir, UNI(mycoVolSunDir).xyz), aniso) * mycoVolSunShadow(p) * mycoVolCloudShadow(p));
  }
  VAR(KV3, scat) = KV3(g.x, g.y, g.z) + KV3(m.x, m.y, m.z) * UNI(mycoVolAlbedo).xyz;
  VAR(KV3, ls) = scat * light + mycoVolEmit;
  return KV4(ls.x, ls.y, ls.z, sigma);
}
`);

/** Pass 2: the temporal blend with the reprojected history. */
const TEMPORAL = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolPrevInfo);
UNIFORM(KV4, mycoVolPrevGrid);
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
  VAR(KV4, cur) = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  if (UNI(mycoVolPrevInfo).x < 0.5) { return cur; }
  VAR(KV3, p) = mycoFroxelWorld(suv, mycoFroxelDepth(f.z + 0.5, UNI(mycoVolInfo)));
  VAR(KV3, v) = mycoFroxelToView(p, UNI(mycoVolPrevView)[0], UNI(mycoVolPrevView)[1], UNI(mycoVolPrevView)[2]);
  if (v.z <= 0.0) { return cur; }
  VAR(KV2, puv) = mycoFroxelUv(v, UNI(mycoVolPrevProj), UNI(mycoVolPrevProj2));
  VAR(KF, w) = mycoFroxelSliceOf(v.z, UNI(mycoVolPrevInfo));
  if (puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0 || w < 0.0 || w > n) { return cur; }
  VAR(KF, s) = clamp(w - 0.5, 0.0, n - 1.0);
  VAR(KF, k0) = floor(s);
  VAR(KV4, h0) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, k0, UNI(mycoVolPrevGrid), UNI(mycoVolAtlas)));
  VAR(KV4, h1) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, min(k0 + 1.0, n - 1.0), UNI(mycoVolPrevGrid), UNI(mycoVolAtlas)));
  VAR(KV4, h) = max(mix(h0, h1, s - k0), KV4(0.0, 0.0, 0.0, 0.0));
  // The history, clamped to what this frame has around the froxel (its six neighbours and itself). Reprojection holds
  // only for still fog; fog that moves (a graph's noise drifting with the wind) left its last frames behind as fading
  // echoes of its edges, lines along one side of a cloud. Clamped, history only steadies what this frame agrees with.
  VAR(KV2, d) = KV2(1.0 / UNI(mycoVolGrid).x, 1.0 / UNI(mycoVolGrid).y);
  VAR(KV4, lo) = cur;
  VAR(KV4, hi) = cur;
  VAR(KV4, nb) = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x - d.x, suv.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x + d.x, suv.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x, suv.y - d.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x, suv.y + d.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, max(f.z - 1.0, 0.0), UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, min(f.z + 1.0, n - 1.0), UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  return mix(cur, min(max(h, lo), hi), 0.9);
}
`);

/** Pass 3: one step of the prefix scan (the first forms each froxel's segment from its scattering and extinction). */
const SCAN = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolScan);
TEXTURE2D(mycoVolScanIn);
FN(KV4, mycoVolScanSegment, KV2 suv, KF k) {
  VAR(KV4, v) = KTEX(mycoVolScanIn, mycoFroxelAtlasUv(suv, k, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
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

/**
 * Pass 3 on WebGPU (ADR 0792): one compute invocation per froxel column walks its slices front to back, forming each
 * froxel's segment and composing it onto the column's running total, as Godot's `volumetric_fog_process.glsl` (MODE_FOG)
 * and Unreal's final integration do. One dispatch replaces the ⌈log₂ Z⌉ full-atlas scan passes; same maths
 * (`mycoFroxelSegment`, `mycoFroxelCompose`), so the same atlas. Texels of the unused tiles hold (0, 0, 0, 1), as the
 * scan leaves them.
 */
export const VOLUMETRIC_INTEGRATE_WGSL = /* wgsl */ `struct IntegrateParams {
  info: vec4f, // mycoVolInfo
  grid: vec4f, // mycoVolGrid
  proj: vec4f, // mycoVolProj
  proj2: vec4f, // mycoVolProj2
};
@group(0) @binding(0) var scanIn: texture_2d<f32>;
@group(0) @binding(1) var integrated: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> params: IntegrateParams;
${FROXEL_MATH.text("wgsl")}
${FROXEL_SEGMENTS.text("wgsl")}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let g = params.grid;
  let columns = u32(g.x);
  let rows = u32(g.y);
  if (id.x >= columns || id.y >= rows) { return; }
  let tiles = u32(g.z);
  let slices = u32(params.info.y);
  let suv = (vec2f(id.xy) + 0.5) / g.xy;
  let rayScale = mycoFroxelRayScale(suv, params.proj, params.proj2);
  var total = vec4f(0.0, 0.0, 0.0, 1.0);
  var near = mycoFroxelDepth(0.0, params.info);
  for (var k = 0u; k < slices; k++) {
    let far = mycoFroxelDepth(f32(k + 1u), params.info);
    let texel = vec2u((k % tiles) * columns + id.x, (k / tiles) * rows + id.y);
    total = mycoFroxelCompose(total, mycoFroxelSegment(textureLoad(scanIn, texel, 0), (far - near) * rayScale));
    textureStore(integrated, texel, total);
    near = far;
  }
  for (var k = slices; k < tiles * u32(g.w); k++) {
    textureStore(integrated, vec2u((k % tiles) * columns + id.x, (k / tiles) * rows + id.y), vec4f(0.0, 0.0, 0.0, 1.0));
  }
}
`;

/**
 * Pass 4: apply to the opaque scene from its view depth; the analytic fog beyond the grid. ADR 0780 §2.2: it draws this
 * frame's sub-rectangle of the camera's targets, `uv` is a whole-view UV (the grid's), and the colour and depth are read
 * through `mycoViewUv`. (The grid itself is addressed in screen fractions, ADR 0771, so passes 1-3 and the temporal
 * blend's reprojection don't depend on the scale.)
 */
const APPLY = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolApply);
TEXTURE2D(mycoVolColor);
TEXTURE2D(mycoVolDepth);
FN(KV4, mycoVolApplyAt, KV2 uv) {
  VAR(KV2, at) = mycoViewUv(uv);
  VAR(KV4, c) = KTEX(mycoVolColor, at);
  VAR(KF, z) = KTEX(mycoVolDepth, at).x;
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

/**
 * The froxel's sun visibility through the virtual shadow maps (no normal: a point in the medium; no darkness: VSM
 * shadows are full, as the lit materials'), at the level of the froxel's width at `p` (ADR 0812): its column's share of
 * the view across at its depth, `2w / (P00 · columns)`, the width marking requested the froxel's pages at
 * (`vsm/rules.ts`'s `vsmFroxelFootprint`). A froxel whose page isn't there (not drawn yet, or never marked: marking
 * stops at the column's furthest surface, and this pass has no depth test) reads the level above, then the coarse
 * level's pages, always resident (`mycoVsmSunOrCoarse`): the levels between hold no pages of the froxels', and walking
 * them cost every froxel behind a wall about ten levels' reads a frame.
 * `mycoVolVsm` is (1, 0, the sun's level bias, the coarse level), so the lookup's footprint is that width.
 */
const VOLUMETRIC_VSM_SUN = /* wgsl */ `fn mycoVolSunShadow(p: vec3f) -> f32 {
  let forward = vec3f(uniforms.mycoVolInvView[0].z, uniforms.mycoVolInvView[1].z, uniforms.mycoVolInvView[2].z);
  let w = uniforms.mycoVolProj2.z * dot(p - mycoFroxelEye(), forward) + uniforms.mycoVolProj2.w;
  let width = 2.0 * abs(w) / max(abs(uniforms.mycoVolProj.x) * uniforms.mycoVolGrid.x, 1e-6);
  return mycoVsmSunOrCoarse(p, width, i32(uniforms.mycoVolVsm.w), vec4f(uniforms.mycoVolVsm.xyz, 0.0), uniforms.mycoVolVsmPools);
}`;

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
#ifdef VOL_SUN_VSM
${VSM_RECEIVER_DECLARATIONS}${VSM_RECEIVER_FUNCTIONS}
${VOLUMETRIC_VSM_SUN}
#endif
`;

/** Slot i's probe volume texel at `uvw` (ADR 0728): a texture is named, not indexed, so one branch per slot. */
const probeTapBody = (tap: (i: number) => string): string =>
  VOLUMETRIC_PROBE_SAMPLERS.map((_, i) => `  if (i == ${i}) { return ${tap(i)}; }\n`).join("");

const PROBE_GLSL = `
#ifdef VOL_PROBE_TAP
${VOLUMETRIC_PROBE_SAMPLERS.map((s) => `uniform highp sampler3D ${s};\n`).join("")}vec4 mycoVolProbeTap(int i, vec3 uvw) {
${probeTapBody((i) => `textureLod(${VOLUMETRIC_PROBE_SAMPLERS[i]}, uvw, 0.0)`)}  return vec4(0.0);
}
#endif
`;

const PROBE_WGSL = `
#ifdef VOL_PROBE_TAP
${VOLUMETRIC_PROBE_SAMPLERS.map((s) => `var ${s}Sampler: sampler;\nvar ${s}: texture_3d<f32>;\n`).join("")}fn mycoVolProbeTap(i: i32, uvw: vec3f) -> vec4f {
${probeTapBody((i) => `textureSampleLevel(${VOLUMETRIC_PROBE_SAMPLERS[i]}, ${VOLUMETRIC_PROBE_SAMPLERS[i]}Sampler, uvw, 0.0)`)}  return vec4f(0.0);
}
#endif
`;

/** The GPU systems' sphere textures, by slot. */
export const VOLUMETRIC_GPU_SAMPLERS: readonly string[] = Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => `mycoVolGpu${k}`);

/** One froxel pass's shader: its name, KSL source, entry function, glue, uniforms and samplers. */
export interface PassShader {
  name: string;
  source: ShaderSource;
  entry: string;
  glsl?: string;
  wgsl?: string;
  uniforms: readonly string[];
  samplers: readonly string[];
  /** Defines the pass always compiles with (its glue's switches). */
  defines?: string;
}

const CAMERA_UNIFORMS = [...FROXEL_LOOKUP_UNIFORMS, "mycoVolInvView"];

/** The froxel passes' shaders around the media pass (which `mediaPass` builds for a set of fog graphs). */
export const VOLUMETRIC_PASSES: Readonly<Record<"cells" | "temporal" | "scan" | "apply", PassShader>> = {
  cells: {
    name: "mycoVolCells",
    source: shaderSource(FROXEL_MATH, FROXEL_CAMERA, GPU_CELLS, CELLS),
    entry: "mycoVolCellsAt",
    uniforms: [...FROXEL_LOOKUP_UNIFORMS, "mycoVolGpuInfo"],
    samplers: VOLUMETRIC_GPU_SAMPLERS,
  },
  temporal: {
    name: "mycoVolTemporal",
    source: shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, TEMPORAL),
    entry: "mycoVolTemporalAt",
    uniforms: [...CAMERA_UNIFORMS, "mycoVolPrevInfo", "mycoVolPrevGrid", "mycoVolPrevView", "mycoVolPrevProj", "mycoVolPrevProj2"],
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
    source: shaderSource(fogMediaShader(), FROXEL_LOOKUP, PASS_COMMON, FROXEL_SEGMENTS, VIEWPORT_SCALE_KSL, APPLY),
    entry: "mycoVolApplyAt",
    uniforms: [...CAMERA_UNIFORMS, ...FOG_MEDIA_UNIFORMS, "mycoVolApply", ...VIEWPORT_SCALE_UNIFORMS],
    samplers: ["mycoVolColor", "mycoVolDepth", FROXEL_ATLAS],
  },
};

/** The passes compile the analytic fog in always; its values (zero when off) are uniforms. */
export const MEDIA_DEFINES = "#define MYCO_HEIGHT_FOG\n#define MYCO_FOG_VOLUMES\n";

/**
 * Pass 1, media and lighting, for one set of fog graphs (ADR 0676): the graphs' code before the pass, called for the Fog
 * and each fog volume holding the froxel; named after the set's key, so each set registers its own shader.
 */
export function mediaPass(code: FogMediaCode): PassShader {
  if (code.volumes.length === 0) throw new Error("mediaPass: a set of fog graphs needs at least one fog-volume graph");
  return {
    name: `mycoVolMedia_${code.key}`,
    source: shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, FROXEL_SEGMENTS, GPU_CELLS, code.code, graphMediaKsl(code), PROBE_AMBIENT, CLOUD_SHADOW, COOKIE_LOOKUP, MEDIA),
    entry: "mycoVolMediaAt",
    glsl: SHADOW_GLSL + PROBE_GLSL,
    wgsl: SHADOW_WGSL + PROBE_WGSL,
    uniforms: [...CAMERA_UNIFORMS, ...GRAPH_UNIFORMS, ...code.uniforms, "mycoVolSampling", "mycoVolJitter", "mycoVolAlbedo", "mycoVolAmbient", "mycoVolProbeInfo", "mycoVolProbes", "mycoVolCloudMap", "mycoVolCloudSun", "mycoVolSun", "mycoVolSunDir", "mycoVolCascades", "mycoVolShadowInfo", "mycoVolVsm", "mycoVolVsmPools", "mycoVolLightInfo", "mycoVolLights", "mycoVolManyLights", "mycoVolManyLightsAtlas", "mycoVolGpuInfo", VOLUMETRIC_COOKIES],
    // At most 13 textures with the sun's shadow map (WebGPU allows 16 a stage): spheres, tiles, 4 GPU systems and their cells, 4 probe
    // volumes, the cloud shadow map, the shadow map; or 14 with the virtual shadow maps' two pools in its place
    // (`VOL_SUN_VSM`, read with textureLoad: no sampler). One more: the cookie atlas (`VOLUMETRIC_COOKIE_ATLAS`, added by
    // the effect without `VOL_MANY_LIGHTS`) or the many-lights volume (with it), so 15 at most.
    samplers: ["mycoVolSpheres", "mycoVolTiles", ...VOLUMETRIC_GPU_SAMPLERS, "mycoVolGpuCells", ...VOLUMETRIC_PROBE_SAMPLERS, "mycoVolCloud"],
    defines: "#define VOL_PROBE_TAP\n",
  };
}
