/**
 * Shadowed local lights on the CPU (ADR 0782 §1, §2, §7; wave 4, T23): what the Babylon side hands the core for them,
 * kept renderer-neutral so it is tested without a device. Internal: not public API.
 *
 * - **`VsmLocalMaps`**: each frame's `VsmLocalState`s (`VirtualShadows.setMaps`'s `locals`) from the lights' poses: the
 *   map's world-to-clip (`spotClip`, or `pointClip`'s six faces), its mip-0 texel, and `invalidate` when the pose moved,
 *   turned, or changed range, angle or kind since the light was last given (Unreal invalidates a light's pages when it
 *   moves; ADR 0782 §3 step 1). A light keeps its state object while it stays, so a steady frame allocates nothing.
 * - **`localScreenRect`**: a light's sphere seen by a view, as the ndc rectangle and view-depth range marking's tiles
 *   test (`VsmViewSlot.rect`, `depthMin`, `depthMax`, ADR 0782 §2's per-tile light lists), or nothing when the view
 *   doesn't see it: the slot rule's candidates (`virtualShadowRules.ts`, "whose range meets the view").
 *
 * References: Unreal Engine's VSM documentation (local lights: one map with mips per spot, six per point light; their
 * pages invalidated when the light moves).
 */
import type { VsmLocalState } from "./index";
import { LOCAL_NEAR, LOCAL_POSE, localTexel, pointClip, POINT_FACE_ANGLE, POINT_FACES, spotClip } from "./pageMath";

/**
 * The farthest a local map reaches, metres: a light with no range (Babylon's `Number.MAX_VALUE`) still needs a far
 * plane, and past a kilometre a 16k map's coarsest mip is coarser than anything a local light shadows.
 */
export const LOCAL_MAX_RANGE = 1000;

/** One light's state and the pose it was made from. */
interface Kept {
  readonly state: { -readonly [K in keyof VsmLocalState]: VsmLocalState[K] } & { toClip: Float32Array; position: Float32Array };
  /** `LOCAL_POSE`'s words as last made, then the kind (0 spot, 1 point). */
  readonly pose: Float64Array;
  /** The frame it was last given. */
  seen: number;
}

/** Each frame's local map states from the lights' poses (see the head of this file). */
export class VsmLocalMaps {
  /** This frame's states, `count` of them (`VsmMapsState.locals`, `localCount`). The same array every frame. */
  readonly states: VsmLocalState[] = [];
  count = 0;
  private readonly kept = new Map<number, Kept>();
  private readonly spare: Kept[] = [];
  private frame = 0;

  /** Starts a frame: no light given yet. */
  begin(): void {
    this.frame++;
    this.count = 0;
  }

  /** The pose `add` reads (`LOCAL_POSE`). */
  readonly pose = new Float64Array(LOCAL_POSE.WORDS);

  /** Gives light `id` (the renderer's, kept while the light lives) a map this frame from `pose`; a second call for the same id does nothing. */
  add(id: number, kind: "spot" | "point"): void {
    let k = this.kept.get(id);
    if (k && k.seen === this.frame) return;
    const point = kind === "point";
    const pose = this.pose;
    pose[LOCAL_POSE.RANGE] = Math.min(Math.max(pose[LOCAL_POSE.RANGE]!, LOCAL_NEAR * 2), LOCAL_MAX_RANGE);
    if (point) {
      pose[LOCAL_POSE.DX] = pose[LOCAL_POSE.DY] = pose[LOCAL_POSE.DZ] = pose[LOCAL_POSE.ANGLE] = 0;
    } else {
      pose[LOCAL_POSE.ANGLE] = Math.min(Math.max(pose[LOCAL_POSE.ANGLE]!, 1e-3), Math.PI - 1e-3);
    }
    let changed = true;
    const fresh = !k;
    if (!k) {
      k = this.spare.pop() ?? { state: { id: 0, kind: "spot", position: new Float32Array(3), range: 0, toClip: new Float32Array(16 * POINT_FACES), texel: 0, invalidate: false }, pose: new Float64Array(LOCAL_POSE.WORDS + 1), seen: 0 };
      this.kept.set(id, k);
    } else {
      changed = k.pose[LOCAL_POSE.WORDS] !== (point ? 1 : 0);
      for (let i = 0; i < LOCAL_POSE.WORDS && !changed; i++) changed = k.pose[i] !== pose[i];
    }
    k.seen = this.frame;
    const s = k.state;
    s.invalidate = changed;
    if (changed) {
      // The texel only with the angle: a number field, whose store would box a double on every move.
      if (fresh || k.pose[LOCAL_POSE.ANGLE] !== pose[LOCAL_POSE.ANGLE] || k.pose[LOCAL_POSE.WORDS] !== (point ? 1 : 0)) s.texel = localTexel(point ? POINT_FACE_ANGLE : pose[LOCAL_POSE.ANGLE]!);
      k.pose.set(pose);
      k.pose[LOCAL_POSE.WORDS] = point ? 1 : 0;
      s.id = id;
      s.kind = kind;
      s.position[0] = pose[LOCAL_POSE.X]!;
      s.position[1] = pose[LOCAL_POSE.Y]!;
      s.position[2] = pose[LOCAL_POSE.Z]!;
      s.range = pose[LOCAL_POSE.RANGE]!;
      if (point) pointClip(pose, LOCAL_NEAR, s.toClip, 0);
      else spotClip(pose, LOCAL_NEAR, s.toClip, 0);
    }
    const states = this.states;
    if (this.count < states.length) states[this.count] = s;
    else states.push(s);
    this.count++;
  }

  /** Ends a frame: lights not given since `begin` are forgotten (their next map is made afresh, `invalidate` set). */
  end(): void {
    if (this.kept.size === this.count) return;
    this.kept.forEach(this.sweep);
  }

  private readonly sweep = (k: Kept, id: number): void => {
    if (k.seen === this.frame) return;
    this.kept.delete(id);
    this.spare.push(k);
  };
}

/**
 * A light's sphere (`sphere`: centre x, y, z, radius) as a view sees it, into `out`: ndc x0, y0, x1, y1 (clamped to
 * −1…1, y up) and the view-depth range (`out[4]`, `out[5]`). `viewProjection` is world to clip (16, column-major:
 * Babylon's `getTransformationMatrix().m`); `view` the view depth of a world point as `view[0..3]·(x, y, z, 1)`, then
 * the near and far planes (6). False when the view doesn't see the sphere (beside or behind it, or past far). A sphere
 * reaching behind the eye's plane takes the whole view. Arrays, so a caller boxes no number.
 */
export function localScreenRect(viewProjection: ArrayLike<number>, view: ArrayLike<number>, sphere: ArrayLike<number>, out: Float32Array | number[]): boolean {
  const cx = sphere[0]!, cy = sphere[1]!, cz = sphere[2]!, radius = sphere[3]!;
  const zc = view[0]! * cx + view[1]! * cy + view[2]! * cz + view[3]!;
  const z0 = Math.max(zc - radius, 0), z1 = zc + radius;
  if (z1 <= view[4]! || z0 >= view[5]!) return false;
  out[4] = z0;
  out[5] = z1;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const m = viewProjection;
  for (let c = 0; c < 8; c++) {
    const x = cx + (c & 1 ? radius : -radius), y = cy + (c & 2 ? radius : -radius), z = cz + (c & 4 ? radius : -radius);
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    if (!(w > 1e-6)) {
      // A corner behind the eye: the box's projection is unbounded; the whole view is conservative.
      x0 = y0 = -1;
      x1 = y1 = 1;
      break;
    }
    const px = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w, py = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  }
  x0 = Math.max(x0, -1);
  y0 = Math.max(y0, -1);
  x1 = Math.min(x1, 1);
  y1 = Math.min(y1, 1);
  if (x0 >= x1 || y0 >= y1) return false;
  out[0] = x0;
  out[1] = y0;
  out[2] = x1;
  out[3] = y1;
  return true;
}
