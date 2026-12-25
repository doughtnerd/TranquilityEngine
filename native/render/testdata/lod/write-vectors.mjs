// Writes `vectors.txt` beside it: what the engine's TypeScript LOD selection (`src/engine/render/visibility/select.ts`,
// `selectLevels` and `followLevels`, the real module, imported as it is) answers for seeded scenes over sequences of
// frames, per drawable and per view. The render core's LOD stage (task B4, `render-core/src/lod/`) is tested against
// this file by `render-core/tests/lod_vectors.rs`, which must equal it.
//
//   node native/render/testdata/lod/write-vectors.mjs
//
// Node runs the TypeScript itself (type stripping); a resolve hook adds the `.ts` the module's own imports leave out.
// No dependency, no build.
//
// **What the script adds to the TypeScript**, each the visibility service's own rule (`service.ts`), written here
// because the service needs a World:
// - A drawable outside any group is a group of one for the TypeScript (`membership.ts`: size 0, heights [0], no forced
//   level, no fade); in the file it names group 0, which is the core's "no group".
// - A drawable's values are its group's (`VisibilityService.run`'s scatter); its caster level is its group's when it
//   casts and 255 otherwise, and 255 in every view but one with the casters flag (the core's rule, `LodOut`).
// - `fading`: the fade is not 0 and the two levels differ. `changed`: the level differs from the one the same view
//   key gave the drawable in the frame before it was last selected, or the key has none (first time, or forgotten).
// - A view key not selected for more than 120 frames is forgotten (`VIEW_EXPIRY_GATHERS`, a frame a gather), as the
//   service's `forgetView` does: the selection state's `dropView`.
//
// # Format (`vectors.txt`)
//
// Lines of tokens separated by single spaces; `#` starts a comment line. Numbers are JavaScript's shortest decimal
// that reads back to the same double; a fade is the bits of its 32-bit float, as an unsigned integer.
//
//   scene <name> <groups> <drawables>              groups are rows 1..=groups; the core's group row = TS index + 1
//   tier <lodBias> <lodFirstLevel> <shadowDistance> <crossfade 0|1>
//   group <row> <x> <y> <z> <r> <size> <forceLevel> <fadeDuration> <n> <h0> .. <h(n-1)>   (also inside a frame: an edit)
//   forget <row>                                    inside a frame, before its views: a new group took the row
//   drawable <index> <groupRow or 0> <casts 0|1>    drawables 0..drawables, in the order they are created
//   frame <number> <time> <views>
//   view <v> <keyHash> <casters 0|1> <persistent 0|1> <orthographic 0|1> <fovY> <orthoHalfHeight> <px> <py> <pz>
//        <levelOffset> <parent or 255> <previewGroupRow or 0> <previewLevel>
//   k <v> <k>                                       the view's height scale, bias / (2 tan(fovY / 2)) or its ortho form
//   expect <v> then, for each drawable in order, six tokens: <level> <fadeLevel> <fadeBits> <casterLevel> <fading> <changed>
//   end                                             the scene's last frame
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith(".ts")) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..", "..");
const select = await import(new URL(`file:///${join(root, "src/engine/render/visibility/select.ts").replace(/\\/g, "/")}`).href);
const { SelectionState, selectLevels, followLevels } = select;

const LOD_CULLED = 255;
const MAX_LEVELS = 8;
const EXPIRY = 120;
const lines = ["# Written by write-vectors.mjs from src/engine/render/visibility/select.ts; do not edit."];
const out = (s) => lines.push(s);
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (x) => ((f32[0] = x), u32[0]);
const fr = Math.fround;

/** Park-Miller, as the core's cull tests seed their scenes. */
function sequence(seed) {
  let s = seed;
  const next = () => ((s = (s * 16807) % 2147483647), s / 2147483647);
  return { next, between: (lo, hi) => lo + (hi - lo) * next(), int: (lo, hi) => Math.min(hi, lo + Math.floor(next() * (hi - lo + 1))) };
}

const EVERYTHING = new Float32Array(24).fill(0).map((_, i) => (i % 4 === 3 ? 1 : 0));

/**
 * One scene: `groups` (each { at:[x,y,z], r, size, force, fade, heights }), `drawables` (each { group: row or 0,
 * casts }), `tier`, and `frames`, each { time, views: [view], edits?: [{ row, group }], forget?: [row] }. A view is
 * { key, keyHash, casters, persistent, ortho, fovY, orthoHalfHeight, at, levelOffset, parent, preview: {row, level} }.
 */
function scene(name, s) {
  const groups = s.groups.map((g) => ({ ...g }));
  const real = groups.length;
  // The TypeScript's groups: the scene's, then a group of one for each drawable outside any.
  const singleton = [];
  s.drawables.forEach((d, i) => {
    if (d.group === 0) {
      singleton[i] = groups.length;
      groups.push({ at: [0, 0, 0], r: 0, size: 0, force: -1, fade: 0, heights: [0] });
    }
  });
  const n = groups.length;
  const input = { count: n, sphere: new Float32Array(n * 4), size: new Float32Array(n), heights: new Float32Array(n * MAX_LEVELS), heightStart: new Uint32Array(n), heightCount: new Uint8Array(n), forceLevel: new Int16Array(n), fadeDuration: new Float32Array(n) };
  const setGroup = (g, v) => {
    input.sphere.set([...v.at, v.r], g * 4);
    input.size[g] = v.size;
    input.heightStart[g] = g * MAX_LEVELS;
    input.heightCount[g] = v.heights.length;
    input.heights.fill(0, g * MAX_LEVELS, g * MAX_LEVELS + MAX_LEVELS);
    input.heights.set(v.heights, g * MAX_LEVELS);
    input.forceLevel[g] = v.force;
    input.fadeDuration[g] = v.fade;
  };
  const groupLine = (row, v) => out(["group", row, ...v.at.map(fr), fr(v.r), fr(v.size), v.force, fr(v.fade), v.heights.length, ...v.heights.map(fr)].join(" "));
  groups.forEach((g, i) => setGroup(i, g));
  const tier = s.tier;
  out(`scene ${name} ${real} ${s.drawables.length}`);
  out(`tier ${tier.lodBias} ${tier.lodFirstLevel} ${tier.shadowDistance} ${tier.lodCrossfade ? 1 : 0}`);
  for (let g = 0; g < real; g++) groupLine(g + 1, groups[g]);
  s.drawables.forEach((d, i) => out(`drawable ${i} ${d.group} ${d.casts ? 1 : 0}`));

  const state = new SelectionState();
  const lastLevels = new Map(); // key -> Uint8Array (per drawable) of the levels last given
  const lastFrame = new Map(); // key -> frame number last selected
  let number = 0;
  for (const f of s.frames) {
    number += f.skip ?? 1;
    for (const [key, at] of lastFrame) {
      if (number - at > EXPIRY) {
        state.dropView(key);
        lastLevels.delete(key);
        lastFrame.delete(key);
      }
    }
    out(`frame ${number} ${f.time} ${f.views.length}`);
    for (const e of f.edits ?? []) {
      setGroup(e.row - 1, e.group);
      groupLine(e.row, e.group);
    }
    for (const row of f.forget ?? []) {
      state.forget(row - 1);
      out(`forget ${row}`);
    }
    const results = [];
    f.views.forEach((v, vi) => {
      const fovY = fr(v.fovY ?? Math.PI / 3);
      const at = (v.at ?? [0, 0, 0]).map(fr);
      const ortho = !!v.ortho;
      const view = {
        key: v.key,
        kind: v.preview ? "sceneView" : "camera",
        position: at,
        viewProjection: new Float32Array(16),
        planes: EVERYTHING,
        projection: ortho ? "orthographic" : "perspective",
        fovY,
        orthoHalfHeight: v.orthoHalfHeight ?? 5,
        heightPx: 1080,
        persistent: v.persistent ?? true,
        occlusion: false,
        near: 0.1,
        far: 1000,
        sx: 1,
        sy: 1,
        levelOffset: v.levelOffset ?? 0,
      };
      const o = { levels: new Uint8Array(n), casterLevels: new Uint8Array(n), hidden: new Uint8Array(n), fade: new Float32Array(n), fadeFrom: new Uint8Array(n) };
      const parent = v.parent ?? 255;
      if (parent !== 255) followLevels(view, input, results[parent], o);
      else {
        const preview = v.preview ? { group: v.preview.row - 1, level: v.preview.level } : null;
        selectLevels(view, input, tier, state, o, f.time, preview);
      }
      results.push(o);
      const k = ortho ? tier.lodBias / (2 * Math.max(view.orthoHalfHeight, 1e-9)) : tier.lodBias / (2 * Math.tan(fovY / 2));
      out(["view", vi, v.keyHash, v.casters ? 1 : 0, view.persistent ? 1 : 0, ortho ? 1 : 0, fovY, view.orthoHalfHeight, ...at, view.levelOffset, parent, v.preview ? v.preview.row : 0, v.preview ? v.preview.level : 0].join(" "));
      out(`k ${vi} ${k}`);
      let last = lastLevels.get(v.key);
      const fresh = !last;
      if (!last) lastLevels.set(v.key, (last = new Uint8Array(s.drawables.length)));
      lastFrame.set(v.key, number);
      const tokens = ["expect", vi];
      s.drawables.forEach((d, i) => {
        const g = d.group === 0 ? singleton[i] : d.group - 1;
        const level = o.levels[g];
        const from = o.fadeFrom[g];
        const fade = o.fade[g];
        const caster = v.casters && d.casts ? o.casterLevels[g] : LOD_CULLED;
        const fading = fade !== 0 && level !== from ? 1 : 0;
        const changed = fresh || last[i] !== level ? 1 : 0;
        last[i] = level;
        tokens.push(level, from, bits(fade), caster, fading, changed);
      });
      out(tokens.join(" "));
    });
  }
  out("end");
}

const STEP = 1 / 60;
/** A camera on the z axis at each of `zs`, one frame each, `dt` apart. */
const along = (zs, dt = STEP, view = {}) => {
  let time = 1;
  return zs.map((z) => ({ time: (time += dt), views: [{ key: "cam", keyHash: 0x1001, casters: true, at: [0, 0, z], ...view }] }));
};
const ramp = (from, to, steps) => Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);

// 1. A camera moving out through every threshold and back: the hysteresis band both ways, culled by size at the far end.
{
  const g = { at: [0, 0, 0], r: 1, size: 2, force: -1, fade: 0, heights: [0.5, 0.25, 0.1, 0.02] };
  const zs = [...ramp(-1.5, -120, 60), ...ramp(-120, -1.5, 60)];
  scene("thresholds_both_ways", { groups: [g], drawables: [{ group: 1, casts: true }], tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 60 }, frames: along(zs) });
}

// 2. Stationary drawables exactly on a threshold (orthographic: h = size · bias / (2 · orthoHalfHeight), exact), and
//    just inside each side of the hysteresis band.
{
  const groups = [
    { at: [0, 0, 5], r: 0.5, size: 1, force: -1, fade: 0, heights: [2, 1, 0.5] }, // h = 1: on heights[1]
    { at: [0, 0, 5], r: 0.5, size: 1, force: -1, fade: 0, heights: [1, 0.5] }, // on heights[0]
    { at: [0, 0, 5], r: 0.5, size: 1, force: -1, fade: 0, heights: [4, 2, 1] }, // on the last: drawn, not culled
    { at: [0, 0, 5], r: 0.5, size: 0.97, force: -1, fade: 0, heights: [1, 0.5] }, // inside the band below heights[0]
    { at: [0, 0, 5], r: 0.5, size: 1.03, force: -1, fade: 0, heights: [1, 0.5] }, // inside the band above it
  ];
  const drawables = groups.map((_, i) => ({ group: i + 1, casts: i % 2 === 0 }));
  // The ortho half height swings the scale so each group crosses its threshold and comes back into the band.
  const halves = [0.5, 0.5, 0.5, 0.45, 0.5, 0.55, 0.5, 0.505, 0.495, 0.5, 0.5];
  let time = 1;
  const frames = halves.map((h) => ({ time: (time += STEP), views: [{ key: "ortho", keyHash: 0x2001, casters: true, ortho: true, orthoHalfHeight: h }] }));
  scene("on_a_threshold", { groups, drawables, tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 50 }, frames });
}

// 3. Crossfades: starting, finishing, reversed midway, a third level midway, from and to culled, a zero time step and a
//    long stall.
{
  const g = { at: [0, 0, 0], r: 1, size: 2, force: -1, fade: 0.25, heights: [0.5, 0.25, 0.1, 0.02] };
  const plain = { ...g, fade: 0 };
  const zs = [];
  const dts = [];
  const push = (z, dt = STEP) => (zs.push(z), dts.push(dt));
  push(-2); // level 0, new
  push(-2);
  push(-5); // h ≈ 0.35: level 1, a fade from 0 starts
  for (let i = 0; i < 20; i++) push(-5); // runs to the end (0.25 s = 15 frames)
  push(-2); // back to 0: a new fade
  push(-2);
  push(-2);
  push(-5); // reversed midway
  push(-5);
  push(-5, 0); // a zero time step: no progress
  push(-5);
  push(-12); // a third level midway (level 2)
  push(-12);
  push(-12, 10); // a long stall: finishes at once
  push(-12);
  push(-200); // to culled: fades out
  for (let i = 0; i < 18; i++) push(-200);
  push(-12); // from culled: fades in
  for (let i = 0; i < 6; i++) push(-12);
  push(-2); // a jump of two levels midway through the fade in
  for (let i = 0; i < 18; i++) push(-2);
  let time = 2;
  const frames = zs.map((z, i) => ({ time: (time += dts[i]), views: [{ key: "cam", keyHash: 0x3001, casters: true, at: [0, 0, z] }] }));
  scene("crossfades", { groups: [g, plain, { ...g, fade: 0.1, at: [0.5, 0, 0] }], drawables: [{ group: 1, casts: true }, { group: 2, casts: true }, { group: 3, casts: false }, { group: 0, casts: true }], tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 100, lodCrossfade: true }, frames });
  // The same moves with the tier's crossfade off: every group snaps.
  const off = zs.map((z, i) => ({ time: 2 + i * STEP, views: [{ key: "cam", keyHash: 0x3002, casters: true, at: [0, 0, z] }] }));
  scene("crossfade_off", { groups: [g], drawables: [{ group: 1, casts: true }], tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 100, lodCrossfade: false }, frames: off });
}

// 4. Several views with different results for one drawable: two persistent cameras, a probe (not persistent), a
//    mirrored view that follows the first (levelOffset 1), an orthographic view and a scene view previewing a group.
{
  const groups = [
    { at: [0, 0, 0], r: 1, size: 2, force: -1, fade: 0.2, heights: [0.5, 0.25, 0.1, 0.02] },
    { at: [10, 0, 0], r: 1.5, size: 3, force: -1, fade: 0, heights: [0.4, 0.1, 0.03] },
    { at: [-6, 2, 4], r: 0.5, size: 1, force: -1, fade: 0.3, heights: [0.6, 0.3, 0.15, 0.07, 0.03] },
  ];
  const drawables = [{ group: 1, casts: true }, { group: 1, casts: false }, { group: 2, casts: true }, { group: 3, casts: true }, { group: 0, casts: true }, { group: 0, casts: false }];
  let time = 3;
  const frames = [];
  for (let i = 0; i < 40; i++) {
    const z = -2 - i * 0.6;
    frames.push({
      time: (time += STEP),
      views: [
        { key: "main", keyHash: 0x4001, casters: true, at: [0, 0, z] },
        { key: "second", keyHash: 0x4002, at: [12 - i * 0.3, 1, -4] },
        { key: "probe", keyHash: 0x4003, persistent: false, at: [3, 0, -3 - i * 0.2], fovY: Math.PI / 2 },
        { key: "mirror", keyHash: 0x4004, parent: 0, levelOffset: 1 },
        { key: "top", keyHash: 0x4005, ortho: true, orthoHalfHeight: 2 + i * 0.25 },
        { key: "scene", keyHash: 0x4006, at: [0, 3, z * 0.5], preview: i < 20 ? { row: 2, level: i < 10 ? 1 : -1 } : { row: 0, level: 0 } },
      ],
    });
  }
  scene("several_views", { groups, drawables, tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 40, lodCrossfade: true }, frames });
}

// 5. Level counts from 1 to the most, forced levels, the tier's first level and bias, and a view's level offset.
{
  const groups = [];
  for (let n = 1; n <= MAX_LEVELS; n++) {
    const heights = Array.from({ length: n }, (_, i) => (n === 1 ? 0.05 : 0.6 * Math.pow(0.55, i)));
    groups.push({ at: [n * 3, 0, 0], r: 1, size: 2, force: -1, fade: 0, heights });
  }
  groups.push({ at: [0, 3, 0], r: 1, size: 2, force: 2, fade: 0, heights: [0.5, 0.25, 0.1, 0.02] }); // forced
  groups.push({ at: [0, 3, 0], r: 1, size: 2, force: 9, fade: 0, heights: [0.5, 0.25, 0.1] }); // forced past its last
  groups.push({ at: [0, 3, 0], r: 1, size: 2, force: 0, fade: 0, heights: [0.5, 0.25, 0.1, 0.02] }); // forced, then edited
  const drawables = groups.map((_, i) => ({ group: i + 1, casts: true }));
  const zs = ramp(-1, -120, 40);
  let time = 1;
  const frames = zs.map((z, i) => ({
    time: (time += STEP),
    views: [
      { key: "cam", keyHash: 0x5001, casters: true, at: [12, 0, z] },
      { key: "far", keyHash: 0x5002, at: [12, 0, z * 0.5], levelOffset: 2 },
    ],
    edits: i === 20 ? [{ row: groups.length, group: { ...groups[groups.length - 1], force: -1 } }] : [],
  }));
  scene("level_counts", { groups, drawables, tier: { lodBias: 2, lodFirstLevel: 1, shadowDistance: 30 }, frames });
}

// 6. Casters: LOD-culled groups cast at their last level within the shadow distance and not past it; a drawable that
//    does not cast; a view without the casters flag.
{
  const groups = [
    { at: [0, 0, 0], r: 1, size: 0.5, force: -1, fade: 0, heights: [0.5, 0.25, 0.1] },
    { at: [0, 0, 30], r: 4, size: 0.5, force: -1, fade: 0, heights: [0.5, 0.25, 0.1] },
  ];
  const drawables = [{ group: 1, casts: true }, { group: 1, casts: false }, { group: 2, casts: true }];
  const zs = ramp(-1, -60, 30);
  let time = 1;
  const frames = zs.map((z) => ({ time: (time += STEP), views: [{ key: "cam", keyHash: 0x6001, casters: true, at: [0, 0, z] }, { key: "other", keyHash: 0x6002, at: [0, 0, z] }] }));
  scene("casters", { groups, drawables, tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 20 }, frames });
}

// 7. State: a group row given to a new group in the middle of a fade (forget), and a view key that comes back after
//    more than 120 frames (forgotten) and after fewer (kept).
{
  const g = { at: [0, 0, 0], r: 1, size: 2, force: -1, fade: 0.5, heights: [0.5, 0.25, 0.1, 0.02] };
  const drawables = [{ group: 1, casts: true }, { group: 2, casts: true }];
  const cam = (z, extra = {}) => ({ key: "cam", keyHash: 0x7001, casters: true, at: [0, 0, z], ...extra });
  const side = (z) => ({ key: "side", keyHash: 0x7002, at: [0, 0, z] });
  const frames = [];
  let time = 1;
  const f = (views, extra = {}) => frames.push({ time: (time += STEP), views, ...extra });
  f([cam(-2), side(-2)]);
  f([cam(-5), side(-5)]); // both fade
  f([cam(-5), side(-5)]);
  f([cam(-5), side(-5)], { forget: [1], edits: [{ row: 1, group: { ...g, at: [0, 0, 1] } }] }); // row 1: a new group
  f([cam(-5), side(-5)]);
  f([cam(-2)]);
  f([cam(-2)], { skip: 100 }); // side unselected for 100 frames: kept
  f([cam(-2), side(-2)]);
  f([cam(-5), side(-5)]);
  f([cam(-5)]);
  f([cam(-5)], { skip: 130 }); // side unselected for 131 frames: forgotten
  f([cam(-5), side(-5)]);
  f([cam(-2), side(-2)]);
  f([cam(-2), side(-2)]);
  scene("state", { groups: [g, { ...g, at: [0, 0, 2] }], drawables, tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 50, lodCrossfade: true }, frames });
}

// 8. A seeded scene: many groups and drawables, three moving views, random durations and time steps.
{
  const r = sequence(20261225);
  const groups = [];
  for (let i = 0; i < 48; i++) {
    const n = r.int(1, MAX_LEVELS);
    let h = r.between(0.3, 1.2);
    const heights = [];
    for (let k = 0; k < n; k++) heights.push(fr((h *= r.between(0.3, 0.8))));
    groups.push({
      at: [fr(r.between(-40, 40)), fr(r.between(-5, 5)), fr(r.between(-40, 40))],
      r: fr(r.between(0.2, 3)),
      size: fr(r.between(0.5, 6)),
      force: r.next() < 0.08 ? r.int(0, 9) : -1,
      fade: r.next() < 0.6 ? fr(r.between(0.05, 0.6)) : 0,
      heights,
    });
  }
  const drawables = [];
  for (let i = 0; i < 80; i++) drawables.push({ group: r.next() < 0.15 ? 0 : r.int(1, groups.length), casts: r.next() < 0.7 });
  const frames = [];
  let time = 5;
  const paths = [0, 1, 2].map(() => ({ at: [r.between(-30, 30), r.between(0, 5), r.between(-30, 30)], v: [r.between(-1.5, 1.5), 0, r.between(-1.5, 1.5)] }));
  for (let i = 0; i < 40; i++) {
    const dt = r.next() < 0.1 ? 0 : r.next() < 0.05 ? 2 : r.between(0.005, 0.05);
    time += dt;
    for (const p of paths) for (let a = 0; a < 3; a++) p.at[a] += p.v[a];
    frames.push({
      time,
      views: [
        { key: "a", keyHash: 0x8001, casters: true, at: [...paths[0].at] },
        { key: "b", keyHash: 0x8002, at: [...paths[1].at], fovY: Math.PI / 4 },
        { key: "c", keyHash: 0x8003, at: [...paths[2].at], persistent: i % 7 !== 3 },
      ],
    });
  }
  scene("seeded", { groups, drawables, tier: { lodBias: 1.5, lodFirstLevel: 0, shadowDistance: 35, lodCrossfade: true }, frames });
}

// 9. Precision: groups placed where the height in doubles is on one side of a threshold (plain, or the hysteresis
//    band's lower or upper edge) and the same height rounded to 32 bits is on the other, so a selection in 32-bit
//    floats would choose another level. Found by searching distances near each threshold.
{
  const fovY = fr(Math.PI / 3);
  const k = 1 / (2 * Math.tan(fovY / 2));
  const heights = [0.3, 0.1, 0.02].map(fr);
  const groups = [];
  const scales = [1, 0.96, 1.04];
  for (const t of heights) {
    for (const scale of scales) {
      const threshold = t * scale;
      for (const below of [true, false]) {
        // A plain threshold is a 32-bit number, so a height at or above it rounds to at or above it: only one way.
        if (scale === 1 && !below) continue;
        for (let j = 0; j < 20000; j++) {
          const size = fr(1 + j * 1.3e-7);
          const z = fr((size * k) / threshold);
          const h = (size * k) / z;
          if (below ? h < threshold && fr(h) >= threshold : h >= threshold && fr(h) < threshold) {
            groups.push({ at: [0, 0, z], r: 0.5, size, force: -1, fade: 0, heights });
            break;
          }
        }
      }
    }
  }
  const drawables = groups.map((_, i) => ({ group: i + 1, casts: true }));
  let time = 1;
  // A probe (no hysteresis: the plain thresholds) and a persistent camera. The camera's field of view narrows for a
  // frame (every group finer), so the next frame's level is decided at the band's lower edges; then it widens (every
  // group coarser), so the next is decided at the upper edges.
  const frames = [];
  for (const camFov of [fovY, fr(Math.PI / 12), fovY, fr(2.6), fovY, fovY]) {
    frames.push({ time: (time += STEP), views: [{ key: "probe", keyHash: 0x9001, persistent: false, casters: true, fovY }, { key: "cam", keyHash: 0x9002, fovY: camFov }] });
  }
  scene("precision", { groups, drawables, tier: { lodBias: 1, lodFirstLevel: 0, shadowDistance: 50 }, frames });
}

writeFileSync(join(here, "vectors.txt"), `${lines.join("\n")}\n`);
console.log(`vectors.txt: ${lines.length} lines`);
