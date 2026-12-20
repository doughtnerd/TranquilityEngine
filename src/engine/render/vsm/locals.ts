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
 * - **`VsmLocalLights`**: the frame's drawn shadowed local lights (id, kind, pose, softness, normal bias).
 * - **`VsmViewLocals`**: a view's 16 slots from them (`VirtualShadowSlots`: the nearest candidates, with hysteresis),
 *   as `VsmViewState.slots`, `shadowMethod` first (ADR 0783 T21: each light's `SLOT_METHOD`); the union of every view's slotted lights is what `VsmLocalMaps` gets.
 *
 * References: Unreal Engine's VSM documentation (local lights: one map with mips per spot, six per point light; their
 * pages invalidated when the light moves).
 */
import { SLOT_METHOD, VirtualShadowSlots } from "../lights/virtualShadowRules";
import type { VsmLocalState } from "./index";
import { MAX_SLOTS } from "./layout";
import { LOCAL_NEAR, LOCAL_POSE, localTexel, pointClip, POINT_FACE_ANGLE, POINT_FACES, spotClip } from "./pageMath";

/**
 * The farthest a local map reaches, metres: a light with no range (Babylon's `Number.MAX_VALUE`) still needs a far
 * plane, and past a kilometre a 16k map's coarsest mip is coarser than anything a local light shadows.
 */
export const LOCAL_MAX_RANGE = 1000;

/** How far (m) a light given again on a rebase frame may sit from its moved pose and keep its maps. */
const SAME_PLACE = 1e-3;

/** One light's state and the pose it was made from. */
interface Kept {
  readonly state: { -readonly [K in keyof VsmLocalState]: VsmLocalState[K] } & { toClip: Float32Array; position: Float32Array; normalBias: number };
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

  /** A rebase this frame (`rebase`): poses within `SAME_PLACE` of a light's moved one are the same pose. */
  private rebasing = false;

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) m (new − old; ADR 0786 §3.2): every kept light's pose and maps move
   * by the opposite, as the space did, without invalidating (its casters moved alike, so its pages hold). Until `end`, a
   * light given at the same place in the new space (f32 rounding apart, at most `SAME_PLACE`) keeps its maps.
   */
  rebase(dx: number, dy: number, dz: number): void {
    if (dx === 0 && dy === 0 && dz === 0) return;
    this.rebasing = true;
    this.kept.forEach((k) => {
      const p = k.pose, s = k.state;
      p[LOCAL_POSE.X] -= dx;
      p[LOCAL_POSE.Y] -= dy;
      p[LOCAL_POSE.Z] -= dz;
      s.position[0] = p[LOCAL_POSE.X]!;
      s.position[1] = p[LOCAL_POSE.Y]!;
      s.position[2] = p[LOCAL_POSE.Z]!;
      if (p[LOCAL_POSE.WORDS] === 1) pointClip(p, LOCAL_NEAR, s.toClip, 0);
      else spotClip(p, LOCAL_NEAR, s.toClip, 0);
    });
  }

  /** Starts a frame: no light given yet. */
  begin(): void {
    this.frame++;
    this.count = 0;
  }

  /** The pose `add` reads (`LOCAL_POSE`). */
  readonly pose = new Float64Array(LOCAL_POSE.WORDS);
  /**
   * The Light's `shadowNormalBias` (metres) `add` reads, for forward lookups (`VsmLocalState.normalBias`). An array, as
   * the pose, so a caller passes no fractional number (an argument can box one each call).
   */
  readonly normalBias = new Float64Array(1);

  /**
   * Gives light `id` (the renderer's, kept while the light lives) a map this frame from `pose` and `normalBias`; a second
   * call for the same id does nothing.
   */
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
      k = this.spare.pop() ?? { state: { id: 0, kind: "spot", position: new Float32Array(3), range: 0, toClip: new Float32Array(16 * POINT_FACES), texel: 0, invalidate: false, normalBias: 0 }, pose: new Float64Array(LOCAL_POSE.WORDS + 1), seen: 0 };
      this.kept.set(id, k);
    } else {
      changed = k.pose[LOCAL_POSE.WORDS] !== (point ? 1 : 0);
      for (let i = 0; i < LOCAL_POSE.WORDS && !changed; i++) changed = k.pose[i] !== pose[i] && !(this.rebasing && i <= LOCAL_POSE.Z && Math.abs(k.pose[i]! - pose[i]!) <= SAME_PLACE);
    }
    k.seen = this.frame;
    const s = k.state;
    s.invalidate = changed;
    // Stored only when changed: a fractional number stored each frame can box (W1-A). Not part of the pose: a new bias
    // redraws no page (the maps hold the casters' depth; the bias is the receiver's).
    const normalBias = this.normalBias[0]!;
    if (s.normalBias !== normalBias) s.normalBias = normalBias;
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

  /** Light `id`'s place in this frame's `states` (its forward row, `VirtualShadows.firstForwardLight`), or −1. */
  indexOf(id: number): number {
    for (let i = 0; i < this.count; i++) if (this.states[i]!.id === id) return i;
    return -1;
  }

  /** Ends a frame: lights not given since `begin` are forgotten (their next map is made afresh, `invalidate` set). */
  end(): void {
    this.rebasing = false;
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
 * A light's sphere (the pose at `poses[at …]`, `LOCAL_POSE`: its position and range) as a view sees it, into
 * `out[o … o + 5]`: ndc x0, y0, x1, y1 (clamped to −1…1, y up) and the view-depth range. `viewProjection` is world to
 * clip (16, column-major: Babylon's `getTransformationMatrix().m`); `view` the view depth of a world point as
 * `view[0..3]·(x, y, z, 1)`, then the near and far planes (6). False when the view doesn't see the sphere (beside or
 * behind it, or past far). A sphere reaching behind the eye's plane takes the whole view. Arrays, so a caller boxes no
 * number.
 */
export function localScreenRect(viewProjection: ArrayLike<number>, view: ArrayLike<number>, poses: ArrayLike<number>, at: number, out: Float32Array | number[], o: number): boolean {
  const cx = poses[at + LOCAL_POSE.X]!, cy = poses[at + LOCAL_POSE.Y]!, cz = poses[at + LOCAL_POSE.Z]!, radius = poses[at + LOCAL_POSE.RANGE]!;
  const zc = view[0]! * cx + view[1]! * cy + view[2]! * cz + view[3]!;
  const z0 = Math.max(zc - radius, 0), z1 = zc + radius;
  if (z1 <= view[4]! || z0 >= view[5]!) return false;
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
  out[o] = x0;
  out[o + 1] = y0;
  out[o + 2] = x1;
  out[o + 3] = y1;
  out[o + 4] = z0;
  out[o + 5] = z1;
  return true;
}

/**
 * The frame's shadowed local lights, as the renderer gives them (every drawn one, slotted or not): id, kind, pose
 * (`LOCAL_POSE` words at `i × LOCAL_POSE.WORDS`), SMRT sphere radius (`VsmViewSlot.softness`) and normal bias. Typed
 * arrays that grow (doubling) and are kept, so a steady frame allocates nothing.
 */
export class VsmLocalLights {
  count = 0;
  ids = new Int32Array(8);
  /** 1 for a point light, 0 for a spot. */
  points = new Uint8Array(8);
  poses = new Float64Array(8 * LOCAL_POSE.WORDS);
  softness = new Float32Array(8);
  normalBias = new Float32Array(8);
  /** Each light's place in line for a slot (`virtualShadowRules.ts`'s `SLOT_METHOD`; ADR 0783 T21), `AUTO` by default. */
  methods = new Uint8Array(8);
  /**
   * 1 for a light the many-lights pass samples (ADR 0783 T22): its samples request its pages, so its slots mark no
   * pixel range (an empty `rect`) and the local mask never holds it. 0 by default.
   */
  sampled = new Uint8Array(8);

  /** Starts the frame's list. */
  clear(): void {
    this.count = 0;
  }

  /** The index of light `id`, or −1. */
  indexOf(id: number): number {
    for (let i = 0; i < this.count; i++) if (this.ids[i] === id) return i;
    return -1;
  }

  /** Adds light `id` (its pose, softness and normal bias left for the caller to write at the index returned). */
  add(id: number, kind: "spot" | "point"): number {
    const i = this.count++;
    if (i >= this.ids.length) this.grow(this.ids.length * 2);
    this.ids[i] = id;
    this.points[i] = kind === "point" ? 1 : 0;
    this.methods[i] = SLOT_METHOD.AUTO;
    this.sampled[i] = 0;
    return i;
  }

  private grow(n: number): void {
    const ids = new Int32Array(n), points = new Uint8Array(n), poses = new Float64Array(n * LOCAL_POSE.WORDS), softness = new Float32Array(n), normalBias = new Float32Array(n), methods = new Uint8Array(n), sampled = new Uint8Array(n);
    methods.set(this.methods);
    sampled.set(this.sampled);
    ids.set(this.ids);
    points.set(this.points);
    poses.set(this.poses);
    softness.set(this.softness);
    normalBias.set(this.normalBias);
    this.ids = ids;
    this.points = points;
    this.poses = poses;
    this.softness = softness;
    this.normalBias = normalBias;
    this.methods = methods;
    this.sampled = sampled;
  }
}

/** One slot as `markView` takes it (`VsmViewSlot`), kept and rewritten. */
interface Slot {
  light: number;
  readonly rect: Float32Array;
  depthMin: number;
  depthMax: number;
  softness: number;
  normalBias: number;
}

/**
 * One view's local-light slots (ADR 0782 §7): the lights whose sphere it sees are candidates, by the distance from the
 * eye to the sphere; `VirtualShadowSlots` keeps the 16 nearest (with hysteresis); each slot carries its light's screen
 * rectangle (in the view's depth texels, `texels`) and depth range for marking's tiles, and its softness and normal
 * bias. A free slot below the last used one has light −1 (no maps: marking and the projection skip it).
 */
export class VsmViewLocals {
  /** This frame's slots by slot index (`VsmViewState.slots`); `slotCount` of them in use (the last used one + 1). */
  readonly slots: readonly Slot[];
  slotCount = 0;
  private readonly rule: VirtualShadowSlots;
  private readonly candidates = { count: 0, ids: new Int32Array(8) as Int32Array, distances: new Float32Array(8) as Float32Array, methods: new Uint8Array(8) as Uint8Array };
  /** Each candidate's index in the lights, and its ndc rectangle and depth range (6 each). */
  private at = new Int32Array(8);
  private rects = new Float32Array(48);
  /** Each slot's ndc rectangle (4 each), for `texels`. */
  private readonly ndc: Float32Array;
  /** Each slot's light is sampled (`VsmLocalLights.sampled`): `texels` gives it an empty rectangle. */
  private readonly sampledSlots: Uint8Array;

  constructor(slots = MAX_SLOTS) {
    this.rule = new VirtualShadowSlots(slots);
    const list: Slot[] = [];
    for (let i = 0; i < slots; i++) list.push({ light: -1, rect: new Float32Array(4), depthMin: 0, depthMax: 0, softness: 0, normalBias: 0 });
    this.slots = list;
    this.ndc = new Float32Array(slots * 4);
    this.sampledSlots = new Uint8Array(slots);
  }

  /** The slot `light` holds this frame, or −1. */
  slotOf(light: number): number {
    const s = this.rule.slotOf(light);
    return s >= 0 && s < this.slotCount ? s : -1;
  }

  /**
   * This frame's slots from `lights` seen by the view: `viewProjection` world to clip, `view` its depth row, near and far
   * (`localScreenRect`), `eye` its world position (3). Rectangles stay in ndc until `texels`.
   */
  update(lights: VsmLocalLights, viewProjection: ArrayLike<number>, view: ArrayLike<number>, eye: ArrayLike<number>): void {
    const n = lights.count;
    if (this.at.length < n) {
      const size = Math.max(n, this.at.length * 2);
      this.at = new Int32Array(size);
      this.rects = new Float32Array(size * 6);
      (this.candidates as { ids: Int32Array }).ids = new Int32Array(size);
      (this.candidates as { distances: Float32Array }).distances = new Float32Array(size);
      (this.candidates as { methods: Uint8Array }).methods = new Uint8Array(size);
    }
    const c = this.candidates, poses = lights.poses;
    const ex = eye[0]!, ey = eye[1]!, ez = eye[2]!;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const p = i * LOCAL_POSE.WORDS;
      if (!localScreenRect(viewProjection, view, poses, p, this.rects, count * 6)) continue;
      const dx = poses[p + LOCAL_POSE.X]! - ex, dy = poses[p + LOCAL_POSE.Y]! - ey, dz = poses[p + LOCAL_POSE.Z]! - ez;
      c.ids[count] = lights.ids[i]!;
      c.distances[count] = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - poses[p + LOCAL_POSE.RANGE]!);
      c.methods[count] = lights.methods[i]!;
      this.at[count] = i;
      count++;
    }
    c.count = count;
    this.rule.update(c);
    let used = 0;
    const held = this.rule.lights;
    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s]!;
      const id = held[s]!;
      let k = -1;
      if (id >= 0) for (let j = 0; j < count && k < 0; j++) if (c.ids[j] === id) k = j;
      if (k < 0) {
        slot.light = -1;
        continue;
      }
      const i = this.at[k]!, r = k * 6;
      slot.light = id;
      for (let q = 0; q < 4; q++) this.ndc[s * 4 + q] = this.rects[r + q]!;
      slot.depthMin = this.rects[r + 4]!;
      slot.depthMax = this.rects[r + 5]!;
      slot.softness = lights.softness[i]!;
      slot.normalBias = lights.normalBias[i]!;
      this.sampledSlots[s] = lights.sampled[i]!;
      used = s + 1;
    }
    this.slotCount = used;
  }

  /**
   * The slots' rectangles in depth texels of a `width` × `height` viewport from the texture's first texel (x0, y0, x1,
   * y1; exclusive; rows up from the bottom of the view, as Babylon's WebGPU render targets store the image, ADR 0810),
   * widened to whole texels. A sampled light's is empty (0, 0, 0, 0: no tile meets it, ADR 0783 T22).
   */
  texels(width: number, height: number): void {
    for (let s = 0; s < this.slotCount; s++) {
      const rect = this.slots[s]!.rect, n = s * 4;
      if (this.sampledSlots[s]) {
        rect.fill(0);
        continue;
      }
      rect[0] = Math.max(0, Math.floor((this.ndc[n]! * 0.5 + 0.5) * width));
      rect[1] = Math.max(0, Math.floor((this.ndc[n + 1]! * 0.5 + 0.5) * height));
      rect[2] = Math.min(width, Math.ceil((this.ndc[n + 2]! * 0.5 + 0.5) * width));
      rect[3] = Math.min(height, Math.ceil((this.ndc[n + 3]! * 0.5 + 0.5) * height));
    }
  }
}
