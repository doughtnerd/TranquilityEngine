// The scene reference's independent check (task H7): the depth bias, the normal bias and the cascades' fit as the
// design's text states them, written without reading the core's shaders or its shadow planning, and a comparison with
// the formulas the reference copied from the core (rays.mjs, views.mjs, scene.mjs). The copied formulas agree with the
// core by construction: a wrong bias or fit in the core would agree with itself. This module says, formula by formula,
// whether the design's text gives the same number, and where the design gives none.
//
// The design read (each formula below cites its line):
// - docs/design/0827-render-core/proof-layouts.md §2.7 (the cascade view's columns, lines 296, 302, 303) and §6 (the
//   GPU structs, lines 546 to 548): `depth_bias` and `normal_bias` are "as the generator's shader reads them": its
//   `biasAndScaleSM` x and y; `min_z`, `max_z` its `depthValuesSM`, "the pass divides by min_z + max_z"; `depth_clamp`:
//   "the generator clamps depth, so the fragment stage writes the depth"; `light_dir`: "the direction the light
//   travels"; the normal bias (the sentence task C22 corrected, which read "along it") moves a vertex against its normal
//   by the bias times the sine of its angle to the light. The section "Shadow constants as built" after §2.7 (task C22)
//   writes down the constants below reported "not stated"; it records the core as built, with each constant's source,
//   and is not read here as the design stating them (a check of the copy against a transcript of the copy is no check);
// - layouts.md, revision 10 (lines 2017 to 2028): the split as Babylon's `CascadedShadowGenerator` gives it, lambda 0.8;
//   "the kernel … derived from the light table's columns … as `babylon/lighting.ts` derives them";
// - core-frame.md line 421 (F8): "cascade splits and stabilised matrices … equal to Babylon's generator";
// - api-and-models.md line 638: a shadow view's `light_pos` "w the range: the point map's distance depth";
// - ADR 0688 line 37 (`shadowBias` 0.0005, `shadowNormalBias` 0.02), line 58 (the PCF kernel by `shadowSoftness`:
//   "below 0.15 low, up to 0.6 medium, above high"), lines 75 to 80 (a cascade's normal bias: the Light's plus 1, 1.5 or
//   2 of its own texels, PCSS as medium; "single maps (spot, a non-cascaded sun) keep the Light's bias");
// - ADR 0719 lines 36 to 39 (a sun's single map: fitted to the sphere of the camera's frustum out to the shadow
//   distance, at most `shadowArea` wide, its centre snapped to whole texels; its depth reaches `shadowArea` / 2, at
//   least the box's width, toward and away from the light) and line 42 (its normal bias "grows with its texel, by the
//   rule each cascade's does"), which supersedes 0688's "a non-cascaded sun keeps the Light's bias";
// - ADR 0741 line 21: "a cascade is drawn 10 % wider than it needs to be and stays where it is until the view leaves it".
//
// Where the design names Babylon's generator as the definition (the bias columns, the stabilised fit), the text states
// no formula of its own: such a formula is reported "not stated", never filled from the core's code. Babylon's shaders
// were read for the report only (@babylonjs/core 9.32.0, ShadersWGSL/ShadersInclude/shadowMapVertexMetric.js,
// shadowMapFragment.js, shadowMapVertexNormalBias.js; Lights/Shadows/cascadedShadowGenerator.pure.js 403, 413 to 415,
// 480), to say which side the source the design names supports.
import { castMap, biasedVertices, halfStep } from "./rays.mjs";
import { captureCamera, cascadeHistory, layerReference, lightRow } from "./scene.mjs";
import { CASCADE_GUARD, CASCADE_LAMBDA, CascadePlacement, cascade, cascadeNormalBias, fitDirectionalShadow, followedCamera, kernelTexels, plainReach, plainView, shadowMaxZ, splits } from "./views.mjs";
import { UP, lookAtLH, multiply, orthoOffCenterLH, perspectiveFovLH, transformCoordinates } from "./matrix.mjs";

/**
 * What the design states of each formula: `source` (where), `stated` (what the text says, or null), `unstated` (what
 * it leaves to Babylon's code or to nothing: a constant of the core with no written source).
 */
export const DESIGN = Object.freeze({
  depthBias: Object.freeze({
    source: "proof-layouts.md §2.7 line 302, §6 lines 546 to 548; ADR 0688 line 37",
    stated: "the light's shadowBias (0.0005), a value in stored depth read as Babylon's generator reads biasAndScaleSM.x; a clamped map's fragment stage writes the depth, the pass dividing by min_z + max_z",
    unstated: "how many times the bias is added and where (vertex, fragment or both): no factor is written; read literally, a depth bias of b moves the stored depth by b",
  }),
  kernel: Object.freeze({ source: "ADR 0688 lines 58 and 78", stated: "1 texel below softness 0.15, 1.5 up to 0.6, 2 above; PCSS as 1.5", unstated: null }),
  normalBiasSize: Object.freeze({
    source: "ADR 0688 lines 75 to 80, ADR 0719 line 42",
    stated: "a cascade's and a plain sun map's: the Light's shadowNormalBias plus the kernel's texels of the map's own texel; a spot map's: the Light's",
    unstated: "a point face's (0688 names spot maps and a non-cascaded sun; nothing names a point light)",
  }),
  normalBiasDirection: Object.freeze({
    source: "proof-layouts.md §2.7 line 303 (its sentence corrected by task C22)",
    stated: "the normal bias moves each vertex against its normal by normal_bias times the sine of the angle between the normal and light_dir (a local light: the direction to its position)",
    unstated: null,
  }),
  cascadeFit: Object.freeze({
    source: "ADR 0741 line 21; core-frame.md line 421; layouts.md lines 2017 to 2020",
    stated: "drawn 10 % wider than the slice needs; kept until the view leaves it; split and stabilised as Babylon's generator",
    unstated: "the bounding radius rounded up to 1/16 m, the depth range (the casters' box and a tenth of the radius beyond it, at least 1 m deep), the snap of the world origin to a texel, the kept view's depth tests",
  }),
  plainFit: Object.freeze({
    source: "ADR 0719 lines 36 to 39 and 42",
    stated: "the frustum's sphere to the shadow distance, at most shadowArea wide, centre snapped to whole texels; depth shadowArea / 2 (at least the box's width) each way; normal bias by the map's texel",
    // task C22: the core no longer widens the map beyond the fitted box (Babylon's shadowOrthoScale), so nothing is left unstated
    unstated: null,
  }),
  localNear: Object.freeze({ source: null, stated: null, unstated: "a local light's near plane (the reference's 0.05 m)" }),
  pointEncoding: Object.freeze({ source: "api-and-models.md line 638", stated: "a point face holds the distance depth, light_pos.w the range", unstated: "the near term: (d + near) / (near + far)" }),
});

// --- the design's formulas ------------------------------------------------------------------------------------------

/** The PCF kernel's texels (ADR 0688 line 58, 78), on the Light's `shadowSoftness` as given. */
export function designKernelTexels(softness, pcss = false) {
  if (pcss) return 1.5;
  return softness < 0.15 ? 1 : softness <= 0.6 ? 1.5 : 2;
}

/**
 * A map's normal bias in metres (ADR 0688 lines 75 to 80, ADR 0719 line 42): a cascade's and a plain sun map's the
 * Light's plus the kernel's texels of `texel` (the map's own texel, metres); a spot map's the Light's. A point face's:
 * not stated (the Light's is returned, flagged by `DESIGN.normalBiasSize.unstated`).
 */
export function designNormalBias({ kind, normalBias, softness, pcss = false, texel = 0 }) {
  if (kind === "cascade" || kind === "plain") return normalBias + designKernelTexels(softness, pcss) * texel;
  return normalBias;
}

/** The stored depth's move by a depth bias `b` (proof-layouts.md line 302, read literally: once, in stored depth). */
export const designDepthOffset = (b) => b;

/**
 * A vertex's move by the normal bias `nb` for a sun travelling along unit `travel`, its unit normal `normal`
 * (proof-layouts.md line 303 as corrected): against the normal by `nb` times the sine of the angle between them.
 */
export function designNormalOffset(travel, normal, nb) {
  const c = normal[0] * travel[0] + normal[1] * travel[1] + normal[2] * travel[2];
  const sine = Math.sqrt(Math.max(0, 1 - c * c));
  return [-normal[0] * nb * sine, -normal[1] * nb * sine, -normal[2] * nb * sine];
}

/** A cascade's half-width for a slice whose bounding radius is `radius` (ADR 0741 line 21: 10 % wider). */
export const designCascadeHalfWidth = (radius) => radius * (1 + 0.1);

/**
 * Whether a kept cascade stays (ADR 0741 line 21: until the view leaves it): the new slice's sphere (`centre`, light
 * view x and y, and `radius`) inside the kept box (`keptCentre`, `keptHalf`).
 */
export function designCascadeStays(keptCentre, keptHalf, centre, radius) {
  return Math.abs(centre[0] - keptCentre[0]) <= keptHalf - radius && Math.abs(centre[1] - keptCentre[1]) <= keptHalf - radius;
}

/** A cascade's slice of the camera's frustum: its eight `corners` (near four, far four) cut at `split` (`{ prev, brk }`, shares of the frustum's depth). */
export function sliceOf(corners, split) {
  const out = [];
  for (let k = 0; k < 4; k++) {
    const n = corners[k], f = corners[k + 4], at = (s) => [n[0] + (f[0] - n[0]) * s, n[1] + (f[1] - n[1]) * s, n[2] + (f[2] - n[2]) * s];
    out[k] = at(split.prev);
    out[k + 4] = at(split.brk);
  }
  return out;
}

/**
 * The eight corners of the camera's frustum (`cam`: views.mjs `followedCamera`'s) from its near to `far`: near top left,
 * top right, bottom right, bottom left, then far, each from the eye along the camera's axes by the lens's slopes.
 */
export function frustumCorners(cam, far) {
  const v = cam.view, out = [];
  for (const z of [cam.near, far]) {
    for (const [sx, sy] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) {
      const x = (sx * z) / cam.sx, y = (sy * z) / cam.sy;
      out.push([0, 1, 2].map((a) => cam.eye[a] + x * v[a * 4] + y * v[a * 4 + 1] + z * v[a * 4 + 2]));
    }
  }
  return out;
}

/** The bounding radius of a cascade's slice (its eight corners): the farthest corner from their mean. */
export function sliceRadius(slice) {
  const c = [0, 1, 2].map((a) => slice.reduce((s, p) => s + p[a], 0) / slice.length);
  return Math.max(...slice.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])));
}

/** A plain sun map's half-width and texel (ADR 0719 line 37: the fitted box, no widening stated). */
export const designPlainTexel = (half, size) => (2 * half) / size;

/** A plain sun map's depth each way from its centre (ADR 0719 lines 38 to 39). */
export const designPlainReach = (area, half) => Math.max(area / 2, 2 * half);

// --- the copied formulas, run ---------------------------------------------------------------------------------------

const f32 = Math.fround;

/**
 * The copied encoding's move of the stored depth by a depth bias `b`, measured by running rays.mjs `castMap` on one
 * triangle facing the view, with the bias and without: `{ offset, factor }`. A point face is measured near the half
 * floats' finest steps (a stored value about 0.04), and its factor rounded to a quarter.
 */
export function copiedDepthOffset(encoding, b) {
  const near = 0.05, far = 7;
  const at = encoding === "point" ? 0.232 : encoding === "spot" ? 2 : 1;
  const tri = { id: 0, positions: [-50, -50, at, 50, -50, at, 0, 80, at], normals: [0, 0, -1, 0, 0, -1, 0, 0, -1], uvs: [0, 0, 1, 0, 0, 1], indices: [0, 1, 2], world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], twoSided: false, cutout: null };
  const view = lookAtLH([0, 0, 0], [0, 0, 1], UP);
  const transform = encoding === "spot" || encoding === "point" ? multiply(view, perspectiveFovLH(Math.PI / 2, 1, near, far)) : multiply(view, orthoOffCenterLH(-1, 1, -1, 1, 0, 2));
  const run = (bias) => castMap({ transform, encoding, depthBias: bias, normalBias: 0, light: { position: [0, 0, 0], direction: [0, 0, 1] }, near, far }, [tri], 1, 1).depth[0];
  const offset = run(b) - run(0);
  const factor = encoding === "point" ? Math.round((offset / b) * 4) / 4 : Math.round((offset / b) * 1e4) / 1e4;
  return { offset, factor };
}

/**
 * The copied normal bias's move of one vertex of a face whose normal leans `tilt` radians from the light, for a sun
 * travelling straight down: rays.mjs `biasedVertices` on one triangle. Returns the move `[x, y, z]`.
 */
export function copiedNormalOffset(tilt, nb) {
  const n = [Math.sin(tilt), Math.cos(tilt), 0];
  const tri = { positions: [0, 0, 0, 1, 0, 0, 0, 0, 1], normals: [...n, ...n, ...n], world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const moved = biasedVertices(tri, nb, { direction: [0, -1, 0] }).p;
  return [moved[0], moved[1], moved[2]];
}

// --- the comparison -------------------------------------------------------------------------------------------------

/** One step of depth32float at a stored value `v` (the spacing of the floats around it). */
export const depthStep = (v) => 2 ** (Math.floor(Math.log2(Math.max(Math.abs(v), 2 ** -126))) - 23);

/**
 * A comparison row: `{ light, formula, copied, design, equal, difference, steps, texels, stated, supports }`.
 * `difference` design − copied; `steps` that in depth steps (depth32float, or half floats for a point face) where it
 * is a depth; `texels` in the map's texels where it is a length; `stated` whether the design's text gives the formula
 * (false: the design's number is its literal reading, or there is none); `supports` which side the design's sources
 * support where they differ ("copied", "design", or a sentence).
 */
function row(light, formula, copied, design, extra = {}) {
  const equal = copied === design || (typeof copied === "number" && typeof design === "number" && Math.abs(copied - design) <= 1e-9 * Math.max(1, Math.abs(copied)));
  return { light, formula, copied, design, equal, difference: typeof copied === "number" && typeof design === "number" ? design - copied : null, steps: null, texels: null, stated: true, supports: null, ...extra };
}

/** The stored value a map's depth differences are counted at (the fixtures' regions: shadowplane3d's README). */
const DEPTH_AT = Object.freeze({ cascade: 0.5, plain: 0.5, spot: 0.9946, point: 0.58 });

/**
 * The depth bias: the copied encoding's move against the design's, for a light of `depthBias` drawn in `encoding`.
 * Babylon's shaders (the design's named source, read for this task) add half the bias in the vertex stage on a half-Z
 * depth target and the whole bias in the fragment stage of a clamped or distance map: 1.5 for a cascade, 0.5 for a
 * plain or spot depth map, 1 for a point face, as copied (the core's plain map is clamped too, and keeps the 0.5).
 */
export function compareDepthBias(light, encoding, depthBias) {
  const copied = copiedDepthOffset(encoding, depthBias);
  const design = designDepthOffset(depthBias);
  const r = row(light, `depth bias (${encoding})`, copied.offset, design, { stated: false });
  if (encoding === "point") r.equal = Math.abs(design - copied.offset) <= halfStep(0.04 + depthBias);
  const step = encoding === "point" ? halfStep(DEPTH_AT.point) : depthStep(DEPTH_AT[encoding]);
  r.steps = Math.round((design - copied.offset) / step);
  r.factor = copied.factor;
  r.supports = r.equal ? null : `not stated: the copy adds ${copied.factor} × the bias, which is what Babylon's ${encoding === "cascade" ? "clamped depth" : encoding === "point" ? "distance" : "depth-texture"} map does (the generator the design names); the design's literal reading, once`;
  return r;
}

/** The kernel's texels for `softness`: the copy's (on the f32 the light table holds) against the design's. */
export function compareKernel(light, softness, pcss = false) {
  return row(light, `kernel texels (softness ${softness}${pcss ? ", PCSS" : ""})`, kernelTexels(softness, pcss), designKernelTexels(softness, pcss), {
    supports: "design: ADR 0688 line 58 puts 0.6 itself in medium and 0.15 itself in medium",
  });
}

/** A cascade's or plain map's normal bias: the copy's (`cascadeNormalBias` as the core calls it) against the design's on the drawn map's texel `texel`. */
export function compareNormalBias(light, { kind, normalBias, softness, pcss = false, projection0, size, texel }) {
  const copied = f32(cascadeNormalBias(f32(normalBias), projection0, size, kernelTexels(softness, pcss)));
  const design = designNormalBias({ kind, normalBias, softness, pcss, texel });
  const r = row(light, `normal bias (${kind})`, copied, design);
  r.equal = Math.abs(design - copied) <= 1e-6 * Math.max(1, Math.abs(design));
  r.texels = (design - copied) / texel;
  if (!r.equal) r.supports = "design: ADR 0719 line 42, the map's own texel; the copy's texel is not the drawn map's";
  return r;
}

/** The normal bias's direction, for a face leaning `tilt` from a sun straight down: the copy's move against the design's. */
export function compareNormalDirection(light, tilt, nb) {
  const copied = copiedNormalOffset(tilt, nb);
  const design = designNormalOffset([0, -1, 0], [Math.sin(tilt), Math.cos(tilt), 0], nb);
  const diff = Math.hypot(copied[0] - design[0], copied[1] - design[1], copied[2] - design[2]);
  const r = row(light, `normal bias direction (a face ${Math.round((tilt * 180) / Math.PI)}° from the light)`, `[${copied.map((v) => v.toFixed(5)).join(", ")}] m`, `[${design.map((v) => v.toFixed(5)).join(", ")}] m`, { stated: true });
  r.equal = diff <= 1e-9;
  r.difference = diff;
  r.supports = r.equal ? null : "design: proof-layouts.md line 303, against the normal by the bias times the sine";
  return r;
}

/** A cascade's half-width: the copy's (`max[0]`, the radius rounded up to 1/16 m, widened 10 %) against 10 % over the slice's radius `radius`. */
export function compareCascadeFit(light, k, drawnHalf, radius, size) {
  const design = designCascadeHalfWidth(radius);
  const r = row(light, `cascade half-width (cascade ${k})`, drawnHalf, design, { stated: false });
  r.equal = Math.abs(design - drawnHalf) <= 1e-6 * drawnHalf;
  // where the design's box edge falls in the copy's map, in texels from its edge
  r.texels = ((drawnHalf - design) / drawnHalf) * (size / 2);
  r.supports = r.equal ? null : "not stated: the 10 % is ADR 0741's; the rounding to 1/16 m is Babylon's stabilised fit (cascadedShadowGenerator.pure.js 480), which core-frame.md line 421 names without stating";
  return r;
}

/**
 * Whether a kept cascade stays for a new slice of radius one 1/16 m less, centred where the kept one was: the copy
 * (views.mjs `CascadePlacement`) against the design (`designCascadeStays`). `view`, `centre`, `radius` the kept cascade.
 */
export function compareCascadeStays(light, view, centre, radius, depth) {
  const kept = new CascadePlacement();
  const want = { view, centre, radius, near: depth[0], far: depth[1], casters: null, clamped: true };
  kept.place(want);
  const smaller = radius - 1 / 16;
  const copied = kept.holds({ ...want, radius: smaller });
  const design = designCascadeStays([0, 0], radius * (1 + CASCADE_GUARD), [0, 0], smaller);
  const r = row(light, "a kept cascade's stay (the slice 1/16 m smaller)",copied ? "stays" : "redrawn", design ? "stays" : "redrawn", { stated: true });
  r.supports = r.equal ? null : "design: ADR 0741 line 21 keeps a cascade until the view leaves it; the copy redraws on any change of radius (unreachable while the camera's projection holds: the radius follows only its field of view, aspect and splits)";
  return r;
}

/**
 * A plain map's snap (ADR 0719 line 37: the centre snapped to whole texels of the map), measured on the copy: the
 * camera of `fit` (`fitDirectionalShadow`'s input, its `maxWidth` the light's area) moved twelve times by 0.37, 0.11
 * and 0.53 of a drawn texel along the world's axes, and three world points followed in the drawn map. `copied` the
 * largest distance of a point's move from a whole number of drawn texels, `design` 0 (a move by whole texels only).
 */
export function comparePlainSnap(light, fit, size) {
  const at = (eye) => {
    const f = fitDirectionalShadow({ ...fit, eye, mapSize: size });
    return plainView(f.centre, f.half, fit.maxWidth, fit.direction).transform;
  };
  const first = at(fit.eye);
  const texel = 2 / (Math.hypot(first[0], first[4], first[8]) * size);
  const points = [[1, 0, 3], [-7, 2, 15], [4.5, 0.25, -2]].map((p) => [p[0] + fit.eye[0], p[1] + fit.eye[1], p[2] + fit.eye[2]]);
  const place = (m, p) => transformCoordinates(p, m).slice(0, 2).map((v) => (v * size) / 2);
  let off = 0;
  for (let k = 1; k <= 12; k++) {
    const m = at([fit.eye[0] + 0.37 * k * texel, fit.eye[1] + 0.11 * k * texel, fit.eye[2] + 0.53 * k * texel]);
    for (const p of points) {
      const [a, b] = [place(first, p), place(m, p)];
      for (let axis = 0; axis < 2; axis++) {
        const d = b[axis] - a[axis];
        off = Math.max(off, Math.abs(d - Math.round(d)));
      }
    }
  }
  const r = row(light, "plain map snap step", off, 0);
  // the matrices are f32: a whole-texel move is whole to about 1e-4 of a texel
  r.equal = off < 1e-3;
  r.texels = off;
  r.supports = r.equal ? null : "design: ADR 0719 line 37 snaps the centre to whole texels of the map; the copy moves the map's content by fractions of a drawn texel as the camera moves (it shimmers)";
  return r;
}

/**
 * Every formula over a scene's lights (reference/scene.mjs `loadScene`'s) at one capture (`{ held, shadowScene: { tier
 * } }`, the tier's values as project.mjs gives them): the cascades as the copy places them for that capture, the plain
 * map a one-cascade tier would draw, the spot map and point faces. `sizes` the maps' sizes; `prefix` names the scene in
 * each row's light.
 */
export function compareScene(scene, capture, { sizes = { cascade: 1024, spot: 512, point: 256 }, prefix = "" } = {}) {
  const rows = [];
  const tier = capture.shadowScene.tier;
  const drawn = cascadeHistory(scene, [{ arm: "core", load: 0, set: "check", shadowLayers: [], ...capture }], () => sizes.cascade);
  const cascades = [...drawn.values()][0] ?? [];
  const cam = captureCamera(scene, capture.held);
  for (const light of scene.lights) {
    const label = `${prefix}${light.name}`;
    const nb = f32(light.normalBias), b = f32(light.depthBias);
    if (light.type === "directional") {
      rows.push(compareDepthBias(label, "cascade", b), compareKernel(label, light.softness));
      const maxZ = shadowMaxZ(tier.shadowDistance, cam.near, cam.far);
      const corners = frustumCorners(cam,cam.far !== 0 ? cam.far : maxZ);
      const parts = splits(cam.near, cam.far, maxZ, CASCADE_LAMBDA, tier.shadowCascades);
      cascades.forEach((c, k) => {
        const texel = 2 / (Math.abs(c.projection[0]) * sizes.cascade);
        rows.push(compareNormalBias(`${label} cascade ${k}`, { kind: "cascade", normalBias: nb, softness: light.softness, projection0: c.projection[0], size: sizes.cascade, texel }));
        rows.push(compareCascadeFit(label, k, c.max[0], sliceRadius(sliceOf(corners, parts[k])), sizes.cascade));
      });
      // the plain map a one-cascade tier draws for this sun (scene.mjs `layerReference`'s arguments)
      const dir = lightRow(light).direction;
      const area = f32(light.area) > 1 ? f32(light.area) : 1;
      const fitIn = { eye: cam.eye, forward: [cam.view[2], cam.view[6], cam.view[10]], tanV: 1 / cam.sy, aspect: cam.sy / cam.sx, distance: plainReach(1 / cam.sy, cam.sy / cam.sx, tier.shadowDistance, area), maxWidth: area, direction: dir };
      const fit = fitDirectionalShadow({ ...fitIn, mapSize: sizes.cascade });
      const plain = plainView(fit.centre, fit.half, area, dir);
      const drawnTexel = 2 / (Math.abs(plain.projection[0]) * sizes.cascade);
      rows.push(compareDepthBias(label, "plain", b));
      // the core's plan (mod.rs) sizes the plain map's normal bias on 1 / half
      rows.push(compareNormalBias(`${label} plain`, { kind: "plain", normalBias: nb, softness: light.softness, projection0: 1 / fit.half, size: sizes.cascade, texel: drawnTexel }));
      rows.push(comparePlainSnap(label, fitIn, sizes.cascade));
      const reach = row(label, "plain map reach (metres each way)", 1 / (2 * plain.projection[10]),designPlainReach(area, fit.half));
      reach.equal = Math.abs(reach.copied - reach.design) <= 1e-5 * reach.design;
      rows.push(reach);
    } else {
      const encoding = light.type === "spot" ? "spot" : "point";
      const layer = encoding === "spot" ? { map: "shadow.spot", light: light.name, width: 1, height: 1 } : { map: "shadow.point", light: light.name, face: 0, width: 1, height: 1 };
      const made = layerReference(scene, capture, layer, drawn);
      rows.push(compareDepthBias(label, encoding, b));
      const r = row(label, `normal bias (${encoding})`, made.view.normalBias, f32(designNormalBias({ kind: encoding, normalBias: light.normalBias })), { stated: encoding === "spot" });
      if (!r.stated) r.supports = "not stated: ADR 0688 line 80 names spot maps and a non-cascaded sun as keeping the Light's bias, not point faces";
      rows.push(r);
    }
  }
  return rows;
}

/** The light-independent rows (the header line's): every formula on a light of the design's defaults. */
export function structuralRows() {
  const b = 0.0005, nb = 0.02;
  const rows = [];
  for (const e of ["cascade", "plain", "spot", "point"]) rows.push(compareDepthBias("any", e, b));
  for (const s of [0.1, 0.15, 0.3, 0.6, 0.61]) rows.push(compareKernel("any", s));
  rows.push(compareKernel("any", 0.3, true));
  rows.push(compareNormalDirection("any", Math.PI / 4, nb));
  // a camera 2 m up looking along +Z, 60° at 16:9, 40 m of shadow: a slanting sun and one within 2.6° of vertical
  for (const direction of [[0.3, -0.9, 0.316], [0.02, -0.9998, 0.01]]) {
    rows.push(comparePlainSnap("any", { eye: [0.5, 2, -8], forward: [0, 0, 1], tanV: Math.tan(Math.PI / 6), aspect: 16 / 9, distance: 40, maxWidth: 250, direction }, 1024));
  }
  const pv = plainView([0, 0, 0], 10, 20, [0.3, -0.9, 0.316]);
  rows.push(compareNormalBias("any", { kind: "plain", normalBias: nb, softness: 0.3, projection0: 1 / 10, size: 1024, texel: 2 / (Math.abs(pv.projection[0]) * 1024) }));
  // the whole view, 1 m to 1.5 m, of a square 90° camera at the origin: the copied cascade (views.mjs `cascade`) against
  // 10 % over the corners' radius from their mean, 2.14 m
  const cam = followedCamera({ position: [0, 0, 0], rotation: [0, 0, 0, 1], fov: 90, aspect: 1, near: 1, far: 1.5 });
  const drawn = cascade(cam, { split: { prev: 0, brk: 1, farZ: 1.5, length: 0.5 }, lightDir: [0, -1, 1e-13], mapSize: 1024, casters: null });
  rows.push(compareCascadeFit("any", 0, drawn.max[0], sliceRadius(frustumCorners(cam, 1.5)), 1024));
  const view = lookAtLH([0, 10, 0], [0, 0, 0.0001], UP);
  rows.push(compareCascadeStays("any", view, [0, 0, 10], 2, [0, 20]));
  rows.push(row("any", "local near plane", 0.05, null, { equal: false, stated: false, supports: "not stated: the design gives no near plane for a local light's view" }));
  rows.push(row("any", "point face's near term", "(d + near) / (near + far)", "a distance depth over the range", { equal: false, stated: false, supports: "not stated: api-and-models.md line 638 says the range only" }));
  return rows;
}

/** The report's header line from comparison rows: "yes" when every row is equal and stated, else what differs and what is not stated. */
export function designCheckLine(rows = structuralRows()) {
  const differ = [...new Set(rows.filter((r) => r.stated && !r.equal).map((r) => r.formula.replace(/ \(.*\)$/, "")))];
  const unstated = [...new Set(rows.filter((r) => !r.stated && !r.equal).map((r) => r.formula.replace(/ \(.*\)$/, "")))];
  if (!differ.length && !unstated.length) return "the reference's bias and fit checked against the design: yes";
  const parts = [];
  if (differ.length) parts.push(`differs from the design's text in ${differ.join(", ")}`);
  if (unstated.length) parts.push(`not stated by the design: ${unstated.join(", ")}`);
  return `the reference's bias and fit checked against the design: NO: ${parts.join("; ")} (reference/independent.mjs)`;
}

/** A comparison row as one line of text. */
export function rowText(r) {
  const what = r.equal ? "equal" : `differs${r.difference !== null && typeof r.difference === "number" ? ` by ${r.difference.toExponential(3)}` : ""}${r.steps !== null ? ` (${r.steps} depth steps)` : ""}${r.texels !== null ? ` (${r.texels.toFixed(3)} texels)` : ""}`;
  return `${r.light}: ${r.formula}: copied ${typeof r.copied === "number" ? r.copied.toPrecision(7) : r.copied}, design ${typeof r.design === "number" ? r.design.toPrecision(7) : r.design}: ${what}${r.stated ? "" : " [not stated by the design]"}${!r.equal && r.supports ? `; ${r.supports}` : ""}`;
}
