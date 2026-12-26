// The reference harness (task F6; core-frame.md §4.2): the stations a camera is held at and the part of a shared target
// a camera draws. Pure. A station is the camera as the scene places it, turned by a yaw and a pitch in degrees, set
// through the public Transform API in the page (page.mjs `holdStation`), so both renderers draw the same views.

/** The stations when none are named: the scene's camera, and the same camera turned 15° each way. */
export const DEFAULT_STATIONS = Object.freeze(["scene", "yaw15", "yaw-15"]);

/**
 * A station from its name: `scene` (the camera as authored), or the authored camera turned: `yaw<deg>` about the
 * vertical (positive turns left, the engine's right-handed y-up rotation), `pitch<deg>` about the camera's own x axis,
 * or both, `yaw15pitch-5`. Throws for a name that is neither.
 */
export function parseStation(name) {
  if (name === "scene") return { name, yaw: 0, pitch: 0 };
  const m = /^(?:yaw(-?\d+(?:\.\d+)?))?(?:pitch(-?\d+(?:\.\d+)?))?$/.exec(name);
  if (!m || (m[1] === undefined && m[2] === undefined)) throw new Error(`"${name}" is not a station: scene, yaw<degrees>, pitch<degrees> or yaw<degrees>pitch<degrees>`);
  const yaw = Number(m[1] ?? 0), pitch = Number(m[2] ?? 0);
  if (Math.abs(yaw) > 180 || Math.abs(pitch) > 89) throw new Error(`station "${name}": the yaw is at most 180° and the pitch at most 89° either way`);
  return { name, yaw, pitch };
}

/** A comma-separated list of stations (`--stations`), each named once. */
export function parseStations(list) {
  const names = String(list).split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new Error("--stations names no station");
  if (new Set(names).size !== names.length) throw new Error(`--stations names a station twice: ${names.join(",")}`);
  return names.map(parseStation);
}

const unit = (n) => (n > 0 ? Math.min(1, n) : 0);

/**
 * Where a camera draws on a surface of `width` × `height` pixels, from its `viewportPosition` and `viewportSize`
 * (fractions, origin bottom-left; `[x, y]` each): the clamp of `src/engine/render/viewportRect.ts` and the rounding of
 * `render-core/src/passes/present.rs` `viewport_pixels` (each edge rounded to a whole pixel, so views that share an edge
 * share it exactly), as `{ x, y, width, height }` in pixels from the top left. Null for a rectangle that covers no pixel.
 */
export function cameraRect(position, size, width, height) {
  const x = unit(position[0]), y = unit(position[1]);
  const w = Math.max(0.001, Math.min(unit(size[0]), 1 - x));
  const h = Math.max(0.001, Math.min(unit(size[1]), 1 - y));
  const edge = (f, n) => {
    const p = f * n;
    return Number.isNaN(p) || p <= 0 ? 0 : Math.min(n, Math.round(p));
  };
  const left = edge(x, width), right = edge(x + w, width);
  const top = edge(1 - (y + h), height), bottom = edge(1 - y, height);
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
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
