// The reference harness (task F6; core-frame.md §4.2): the stations a camera is held at and the part of a shared target
// a camera draws. Pure. A station is the camera as the scene places it, turned by a yaw and a pitch in degrees, set
// through the public Transform API in the page (page.mjs `holdStation`), so both renderers draw the same views.

/** The stations when none are named: the scene's camera, and the same camera turned 15° to its right. */
export const DEFAULT_STATIONS = Object.freeze(["scene", "yaw15"]);

/**
 * A station from its name: `scene` (the camera as authored), or the authored camera turned: `yaw<deg>` about the
 * vertical (positive turns right: `Transform.rotateY`, "positive yaws right"; the engine is left-handed, +Y up, +Z
 * forward, its screen's right the camera's +X, fixtures/instances3d.mjs `viewAt`), `pitch<deg>` about the camera's own x axis,
 * or both, `yaw15pitch-5`. Throws for a name that is neither.
 */
export function parseStation(name, own = {}) {
  if (Object.hasOwn(own, name)) return ownStation(name, own[name]);
  if (name === "scene") return { name, yaw: 0, pitch: 0 };
  const m = /^(?:yaw(-?\d+(?:\.\d+)?))?(?:pitch(-?\d+(?:\.\d+)?))?$/.exec(name);
  if (!m || (m[1] === undefined && m[2] === undefined)) throw new Error(`"${name}" is not a station: scene, yaw<degrees>, pitch<degrees> or yaw<degrees>pitch<degrees>`);
  const yaw = Number(m[1] ?? 0), pitch = Number(m[2] ?? 0);
  if (Math.abs(yaw) > 180 || Math.abs(pitch) > 89) throw new Error(`station "${name}": the yaw is at most 180° and the pitch at most 89° either way`);
  return { name, yaw, pitch };
}

/**
 * A kind's own station (task H5: the shared code a kind's stations go through; kinds/<fixture>.mjs `stations`): a
 * name of its own, not one of the built-in forms, for the authored camera moved by `move` (metres, world axes, every
 * camera of the scene the same) and then turned as a built-in station turns it (`yaw`, `pitch`), with `says` (what
 * the station is for: an LOD's distance, a cell streamed in) for the report. A kind's task adds the station in its
 * own file and touches no shared code; `holdStation` (page.mjs) applies it as it applies the others.
 */
export function ownStation(name, s) {
  if (name === "scene" || /^(?:yaw-?\d|pitch-?\d)/.test(name)) throw new Error(`a kind's own station "${name}" takes a built-in station's name or form`);
  if (!/^[A-Za-z][\w-]*$/.test(name)) throw new Error(`a kind's own station "${name}": a letter, then letters, digits, - or _`);
  const move = s?.move ?? [0, 0, 0];
  if (!Array.isArray(move) || move.length !== 3 || !move.every(Number.isFinite)) throw new Error(`station "${name}": move wants [x, y, z] in metres`);
  const yaw = s?.yaw ?? 0, pitch = s?.pitch ?? 0;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || Math.abs(yaw) > 180 || Math.abs(pitch) > 89) throw new Error(`station "${name}": the yaw is at most 180° and the pitch at most 89° either way`);
  if (typeof s?.says !== "string" || !s.says) throw new Error(`station "${name}" says nothing of what it is for`);
  return { name, yaw, pitch, move: [...move], says: s.says };
}

/**
 * A comma-separated list of stations (`--stations`), each named once; `own` a kind's own stations by name
 * (`ownStation`), which the list may name beside the built-in ones.
 */
export function parseStations(list, own = {}) {
  const names = String(list).split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error("--stations names no station");
  if (new Set(names).size !== names.length) throw new Error(`--stations names a station twice: ${names.join(",")}`);
  return names.map((n) => parseStation(n, own));
}

const unit = (n) => (n > 0 ? Math.min(1, n) : 0);

/** A camera's rectangle in fractions (`[x, y, w, h]`, origin bottom-left) with the clamp of `src/engine/render/viewportRect.ts`. */
function fractions(position, size) {
  const x = unit(position[0]), y = unit(position[1]);
  return [x, y, Math.max(0.001, Math.min(unit(size[0]), 1 - x)), Math.max(0.001, Math.min(unit(size[1]), 1 - y))];
}

/**
 * The slack `render-core/src/passes/rect.rs` adds before a floor (`SNAP`, a 256th of a pixel): the core's `View.rect`
 * holds `f32`s, so an edge whole in doubles (0.7 × 1000) can land just under it (699.99999).
 */
const SNAP = 1 / 256;
/** `fraction × size` floored as rect.rs `floored` does: the fraction as the core's `f32`, the product in doubles, plus `SNAP`. */
const floored = (fraction, size) => Math.floor(Math.fround(fraction) * size + SNAP);

/**
 * Where a camera draws on a surface of `width` × `height` pixels, from its `viewportPosition` and `viewportSize`
 * (fractions, origin bottom-left; `[x, y]` each): the clamp of `src/engine/render/viewportRect.ts`, then Babylon's
 * rounding as the core mirrors it (`render-core/src/passes/rect.rs` `view_pixels`; Babylon's `_applyViewport`): x, y
 * (from the bottom), the width and the height **each floored on its own**, so the right edge is `floor(x·W) +
 * floor(w·W)` and views that share an edge never overlap (an odd width's split screen leaves the last column undrawn).
 * As `{ x, y, width, height }` in pixels from the top left, clamped to the surface. Null for a rectangle that covers no
 * pixel. On 1280 × 720 the cameras3d inset (0.66, 0.62, 0.32 × 0.34) is 409 × 244 at 844, 30.
 */
export function cameraRect(position, size, width, height) {
  const [x, y, w, h] = fractions(position, size);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const clamp = (v, n) => Math.min(n, Math.max(0, v));
  const left0 = floored(x, width), low0 = floored(y, height);
  const left = clamp(left0, width), right = clamp(left0 + floored(w, width), width);
  const low = clamp(low0, height), high = clamp(low0 + floored(h, height), height);
  const top = height - high, bottom = height - low;
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/**
 * The size of the texture a camera with targets of its own draws into (rect.rs `view_target_size`; Babylon's
 * `viewSize`, `src/engine/render/babylon/cameraView.ts`): its rectangle's width and height times the surface's, each
 * rounded half up, at least 1 and at most 65,535, as `{ width, height }`. Null when `cameraRect` has no pixel for it.
 * The cameras3d inset's is 410 × 245 where its rectangle on the canvas is 409 × 244.
 */
export function cameraTextureSize(position, size, width, height) {
  if (!cameraRect(position, size, width, height)) return null;
  const [, , w, h] = fractions(position, size);
  const side = (f, n) => Math.min(65535, Math.max(1, Math.floor(Math.fround(f) * n + 0.5)));
  return { width: side(w, width), height: side(h, height) };
}

/** The own-target sets the core's frame has at most (`render-core/src/passes/scene.rs` `MAX_OWN`). */
export const MAX_OWN_SETS = 6;

/** Whether two pixel rectangles share a pixel (scene.rs `overlap`): rectangles that only touch do not. */
export const rectsOverlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The core's rule for which cameras get targets of their own (`render-core/src/passes/scene.rs` `own_sets`), over
 * `rects` (each camera's `cameraRect` or null, in the renderers' camera order: `cameraOrder`): a camera whose rectangle
 * shares a pixel with an earlier camera's gets the next own set (1 and up, at most `MAX_OWN_SETS`); the first always
 * shares, and so does a camera past the sets. A camera with no pixel is skipped (no set, and later cameras are not
 * tested against it). Returns each camera's set, 0 for the surface's shared targets.
 */
export function ownSets(rects) {
  const seen = [];
  let count = 0;
  return rects.map((rect) => {
    if (!rect) return 0;
    const over = seen.some((earlier) => rectsOverlap(earlier, rect));
    seen.push(rect);
    if (over && count < MAX_OWN_SETS) return ++count;
    return 0;
  });
}

/** `image` (`{ width, height, channels, sample, data }`, rows packed, top row first) cut to `rect`; the image itself when the rectangle is all of it. */
export function cropImage(image, rect) {
  if (rect.x === 0 && rect.y === 0 && rect.width === image.width && rect.height === image.height) return image;
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > image.width || rect.y + rect.height > image.height) {
    throw new Error(`the rectangle ${rect.width}x${rect.height} at ${rect.x},${rect.y} is not inside a ${image.width}x${image.height} image`);
  }
  const c = image.channels;
  const data = new image.data.constructor(rect.width * rect.height * c);
  for (let row = 0; row < rect.height; row++) {
    const from = ((rect.y + row) * image.width + rect.x) * c;
    data.set(image.data.subarray(from, from + rect.width * c), row * rect.width * c);
  }
  return { width: rect.width, height: rect.height, channels: c, sample: image.sample, data };
}

/**
 * The order the renderers number cameras in (Babylon's tasks are `geometry${i}`, `finish${i}`): the cameras that draw
 * to the canvas (no render texture), by `depth` and then as the World lists them. `cameras`: `{ depth, target }` in the
 * World's order; returns their indices in the renderers' order.
 */
export function cameraOrder(cameras) {
  return cameras
    .map((c, i) => ({ i, depth: Number.isFinite(c.depth) ? c.depth : 0, canvas: !c.target }))
    .filter((c) => c.canvas)
    .sort((a, b) => a.depth - b.depth || a.i - b.i)
    .map((c) => c.i);
}
