/**
 * Visibility views (ADR 0542 §3): a view's inputs to selection and occlusion, built from a `Camera` component or from
 * a bare camera frame (the editor's scene view, a probe face), with no renderer types. Not public API.
 *
 * Conventions: left-handed, the view looks along its forward axis (a node's +Z, ADR 0164). The view-projection matrix is
 * column-major and maps the view volume to x, y in -1..1 (+y up) and depth z in 0..1 (near to far). Frustum planes are
 * built from the frame directly, normalised, inside where ax + by + cz + d ≥ 0, in the order near, far, left, right,
 * bottom, top.
 */
import type { Camera } from "../components";
import type { ViewKey, ViewKind, VisibilityView } from "./types";
import { renderSpace } from "../renderOrigin";

/** A view described by its frame and projection, in world space. The axes are unit length and orthogonal. */
export interface ViewSpec {
  readonly key: ViewKey;
  readonly kind: ViewKind;
  readonly position: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  readonly projection: "perspective" | "orthographic";
  /** Vertical field of view in radians (perspective). */
  readonly fovY: number;
  /** Half the view's height in world units (orthographic). */
  readonly orthoHalfHeight: number;
  readonly near: number;
  readonly far: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly persistent: boolean;
  readonly occlusion: boolean;
}

/** A view as this module fills it in place (its readers see `VisibilityView`). */
type MutableView = { -readonly [K in keyof VisibilityView]: VisibilityView[K] } & { position: [number, number, number] };

/** A view with its arrays made, to be filled. */
function emptyView(): MutableView {
  return { key: "", kind: "camera", position: [0, 0, 0], viewProjection: new Float32Array(16), planes: new Float32Array(24), projection: "perspective", fovY: 0.5, orthoHalfHeight: 0.5, heightPx: 0, persistent: false, occlusion: false, near: 0.5, far: 0.5, sx: 0.5, sy: 0.5 };
}

/**
 * The frame and projection `writeView` reads: position, right, up and forward (3 each), then fovY, orthoHalfHeight,
 * near, far, widthPx and heightPx. Passed in one kept array: a number handed to a call V8 doesn't inline is boxed.
 */
const IN = new Float64Array(18);
const FOV = 12, HALF = 13, NEAR = 14, FAR = 15, WIDTH = 16, HEIGHT = 17;

/**
 * Fill `out` from `IN` (W2-A's open list: about 400 KB over 240 frames before, the arrays, the frame and closures each
 * call). One body with no helpers, for the same reason as `IN`.
 */
function writeView(out: MutableView, key: ViewKey, kind: ViewKind, projection: "perspective" | "orthographic", persistent: boolean, occlusion: boolean): MutableView {
  const v = IN;
  const px = v[0]!, py = v[1]!, pz = v[2]!;
  const rx = v[3]!, ry = v[4]!, rz = v[5]!;
  const ux = v[6]!, uy = v[7]!, uz = v[8]!;
  const fx = v[9]!, fy = v[10]!, fz = v[11]!;
  const near = v[NEAR]!, far = v[FAR]!, widthPx = v[WIDTH]!, heightPx = v[HEIGHT]!;
  const aspect = widthPx > 0 && heightPx > 0 ? widthPx / heightPx : 1;
  const perspective = projection === "perspective";
  const pl = out.planes as Float32Array;
  const fp = fx * px + fy * py + fz * pz, rp = rx * px + ry * py + rz * pz, up = ux * px + uy * py + uz * pz;
  // Near and far.
  pl[0] = fx;
  pl[1] = fy;
  pl[2] = fz;
  pl[3] = -fp - near;
  pl[4] = -fx;
  pl[5] = -fy;
  pl[6] = -fz;
  pl[7] = fp + far;
  let sx: number, sy: number; // projection scale of x and y
  if (perspective) {
    const ty = Math.tan(v[FOV]! / 2), tx = ty * aspect;
    const hx = Math.sqrt(1 + tx * tx), hy = Math.sqrt(1 + ty * ty);
    // Inside the left side: x ≥ -tx·z, i.e. (right + tx·forward)·(q - p) ≥ 0; and so on: (±a + t·f) / len through p.
    for (let i = 2; i < 6; i++) {
      const sign = i & 1 ? -1 : 1;
      const side = i < 4;
      const ax = side ? rx : ux, ay = side ? ry : uy, az = side ? rz : uz;
      const t = side ? tx : ty, len = side ? hx : hy;
      const nx = (sign * ax + t * fx) / len, ny = (sign * ay + t * fy) / len, nz = (sign * az + t * fz) / len;
      const o = i * 4;
      pl[o] = nx;
      pl[o + 1] = ny;
      pl[o + 2] = nz;
      pl[o + 3] = -(nx * px + ny * py + nz * pz);
    }
    sy = 1 / ty;
    sx = sy / aspect;
  } else {
    const hh = v[HALF]!, hw = hh * aspect;
    pl[8] = rx;
    pl[9] = ry;
    pl[10] = rz;
    pl[11] = -rp + hw;
    pl[12] = -rx;
    pl[13] = -ry;
    pl[14] = -rz;
    pl[15] = rp + hw;
    pl[16] = ux;
    pl[17] = uy;
    pl[18] = uz;
    pl[19] = -up + hh;
    pl[20] = -ux;
    pl[21] = -uy;
    pl[22] = -uz;
    pl[23] = up + hh;
    sx = 1 / Math.max(hw, 1e-9);
    sy = 1 / Math.max(hh, 1e-9);
  }
  // View-projection, column-major: rows are (sx·right, -sx·r·p), (sy·up, …), (a·forward, -a·f·p + b) and the w row.
  const range = Math.max(far - near, 1e-9);
  const a = perspective ? far / range : 1 / range;
  const b = perspective ? (-near * far) / range : -near / range;
  const m = out.viewProjection as Float32Array;
  m[0] = sx * rx;
  m[4] = sx * ry;
  m[8] = sx * rz;
  m[12] = -sx * rp;
  m[1] = sy * ux;
  m[5] = sy * uy;
  m[9] = sy * uz;
  m[13] = -sy * up;
  m[2] = a * fx;
  m[6] = a * fy;
  m[10] = a * fz;
  m[14] = -a * fp + b;
  m[3] = perspective ? fx : 0;
  m[7] = perspective ? fy : 0;
  m[11] = perspective ? fz : 0;
  m[15] = perspective ? -fp : 1;
  out.key = key;
  out.kind = kind;
  const pos = out.position;
  pos[0] = px;
  pos[1] = py;
  pos[2] = pz;
  out.projection = projection;
  out.fovY = v[FOV]!;
  out.orthoHalfHeight = v[HALF]!;
  out.heightPx = heightPx;
  out.persistent = persistent;
  out.occlusion = occlusion;
  out.near = near;
  out.far = far;
  out.sx = sx;
  out.sy = sy;
  return out;
}

/** `IN`'s axis `at` (0 position, 3 right, 6 up, 9 forward) from a three-number array. */
function setAxis(at: number, a: readonly number[]): void {
  IN[at] = a[0]!;
  IN[at + 1] = a[1]!;
  IN[at + 2] = a[2]!;
}

/** Build a view from its frame and projection. */
export function makeView(spec: ViewSpec): VisibilityView {
  setAxis(0, spec.position);
  setAxis(3, spec.right);
  setAxis(6, spec.up);
  setAxis(9, spec.forward);
  IN[FOV] = spec.fovY;
  IN[HALF] = spec.orthoHalfHeight;
  IN[NEAR] = spec.near;
  IN[FAR] = spec.far;
  IN[WIDTH] = spec.widthPx;
  IN[HEIGHT] = spec.heightPx;
  return writeView(emptyView(), spec.key, spec.kind, spec.projection, spec.persistent, spec.occlusion);
}

/** The key a camera's view has: its node's id and its output kind. */
export function cameraViewKey(camera: Camera, kind: ViewKind = camera.targetTexture ? "texture" : "camera"): ViewKey {
  return `${camera.gameObject.id}/${kind}`;
}

/** Overrides for `cameraView`. */
export interface CameraViewOptions {
  readonly kind?: ViewKind;
  readonly key?: ViewKey;
  readonly persistent?: boolean;
  readonly occlusion?: boolean;
}

const NO_OPTIONS: CameraViewOptions = Object.freeze({});

/**
 * The view of a `Camera` drawing `widthPx` × `heightPx` device pixels: its node's world position and axes (scale
 * ignored), its projection, and a pixel-perfect camera's effective size. Kind `"texture"` when it draws into a render
 * texture, else `"camera"`; persistent; occlusion when `occlusionCulling` is on for a perspective camera drawing to the
 * canvas (render-texture cameras default off, ADR 0543 §4). Filled into `into` when given (a view this module made, which
 * the caller owns and passes back each frame: nothing is allocated), else a new view.
 */
export function cameraView(camera: Camera, widthPx: number, heightPx: number, options: CameraViewOptions = NO_OPTIONS, into?: VisibilityView | null): VisibilityView {
  const kind = options.kind ?? (camera.targetTexture ? "texture" : "camera");
  const node = camera.gameObject;
  const v = IN;
  v.fill(0, 0, 12);
  v[3] = 1; // right
  v[7] = 1; // up
  v[11] = 1; // forward
  if (node.transform) {
    const m = renderSpace(node.world).matrix(node.world, node.entity), o = node.entity * 16;
    // Columns 0, 1 and 2 of the world matrix, normalised (scale ignored), then its translation.
    for (let c = 0; c < 3; c++) {
      const x = m[o + c * 4]!, y = m[o + c * 4 + 1]!, z = m[o + c * 4 + 2]!;
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      v[3 + c * 3] = x / l;
      v[4 + c * 3] = y / l;
      v[5 + c * 3] = z / l;
    }
    v[0] = m[o + 12]!;
    v[1] = m[o + 13]!;
    v[2] = m[o + 14]!;
  }
  const perspective = camera.projection === "perspective";
  v[FOV] = (camera.fieldOfView * Math.PI) / 180;
  v[HALF] = perspective ? 0 : camera._effectiveOrthographicSize(heightPx);
  v[NEAR] = camera.near;
  v[FAR] = camera.far;
  v[WIDTH] = widthPx;
  v[HEIGHT] = heightPx;
  const out = (into as MutableView | null | undefined) ?? emptyView();
  const key = options.key ?? (into && out.kind === kind && out.key !== "" ? cachedKey(out.key, camera, kind) : cameraViewKey(camera, kind));
  return writeView(out, key, kind, camera.projection, options.persistent ?? true, options.occlusion ?? (camera.occlusionCulling && perspective && kind === "camera"));
}

/** `previous` while it is still `camera`'s key for `kind` (its node's id hasn't changed), else the key made anew. */
function cachedKey(previous: ViewKey, camera: Camera, kind: ViewKind): ViewKey {
  const id = camera.gameObject.id;
  return previous.length === id.length + 1 + kind.length && previous.startsWith(id) && previous.endsWith(kind) && previous.charCodeAt(id.length) === 47 ? previous : cameraViewKey(camera, kind);
}
