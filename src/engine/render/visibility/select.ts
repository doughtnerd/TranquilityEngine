/**
 * LOD selection (ADR 0542 §2–3): for one view, each group's level from its screen-relative height, the frustum test,
 * shadow casters' levels and hysteresis. Pure TypeScript over flat arrays, no backend imports, no allocation per call
 * (`spikes/lod-select/`: about 0.23 ms a view for 10,000 groups with cached world spheres). Not public API.
 *
 * Screen-relative height h is the group's size as a share of the view's height: size / (2·d·tan(fovY / 2)) in
 * perspective (d the distance from the view to the group's sphere centre), size / (2·orthoHalfHeight) in
 * orthographic, then times the tier's `lodBias`. Level i draws while h ≥ heights[i]; below the last height the group is
 * LOD-culled. A view's `levelOffset` (a planar reflection's mirrored view: ADR 0785 §1.2's `lodBias` +1) then draws that
 * many levels coarser, never past the group's last level and never culling what the height draws.
 *
 * **Crossfade (ADR 0542 §4).** In a persistent view, a group whose `fadeDuration` is above 0 (its `fade` is
 * `"crossfade"`) fades from its old level to its new one over that many seconds while the tier's `lodCrossfade` is on:
 * both levels draw, each discarding a complementary dither pattern. A fade reversed midway runs back from its progress;
 * a change to a third level fades from whichever of the two showed more. Other views, and groups with no duration, snap.
 * Shadow casters switch at the fade's midpoint.
 */
import { LOD_CULLED, type ViewKey, type VisibilityView } from "./types";

/** The groups selection reads, as flat arrays indexed by group (`count` used). */
export interface SelectionGroups {
  readonly count: number;
  /** World bounding sphere per group: x, y, z, radius. */
  readonly sphere: Float32Array;
  /** World size per group, the measure h is taken of. */
  readonly size: Float32Array;
  /** Every group's transition heights, descending, one per level: group g's are `heightCount[g]` values from `heightStart[g]`. */
  readonly heights: Float32Array;
  readonly heightStart: Uint32Array;
  /** At least 1 per group; at most 253. */
  readonly heightCount: Uint8Array;
  /** -1 chooses; n ≥ 0 always draws level n (`LODGroup.forceLevel`). */
  readonly forceLevel: Int16Array;
  /** Seconds a level change crossfades over per group; 0 (or absent) snaps (`LODGroup.fade` `"none"`). */
  readonly fadeDuration?: Float32Array;
}

/** The quality tier's fields selection reads. */
export interface SelectionTier {
  readonly lodBias: number;
  readonly lodFirstLevel: number;
  /** How far LOD-culled groups keep casting shadows at their coarsest level, in world units. */
  readonly shadowDistance: number;
  /** Whether level changes may crossfade (ADR 0542 §5); absent: off. */
  readonly lodCrossfade?: boolean;
}

/** What selection writes, per group. */
export interface SelectionOut {
  /** The level to draw, or `LOD_CULLED`. Written for off-screen groups too (their shadows still draw). */
  readonly levels: Uint8Array;
  /** The level shadow casters draw, or `LOD_CULLED` (ADR 0542 §3). */
  readonly casterLevels: Uint8Array;
  /** 1 when the group's sphere is outside the view's frustum. */
  readonly hidden: Uint8Array;
  /**
   * The crossfade value of the level in `levels` (the incoming one), 0 while steady: during a fade it is
   * `fadeIn(t)`, never 0, and the outgoing level in `fadeFrom` draws with `fadeOut(t)` (ADR 0542 §4).
   */
  readonly fade: Float32Array;
  /** During a fade, the outgoing level (or `LOD_CULLED` when fading in from culled); `LOD_CULLED` while steady. */
  readonly fadeFrom?: Uint8Array;
}

/**
 * An incoming level's fade value at progress t (0–1): the complement of the outgoing one, encoded negative. At t = 0 it
 * is a tiny negative, as -0 isn't < 0 and would draw the incoming level whole (ADR 0542 §4, `spikes/lod-crossfade/`).
 * The shader keeps the pixels whose 4×4 Bayer rank is below round(16·|f|).
 */
export function fadeIn(t: number): number {
  return -Math.max(t, FADE_EPSILON);
}

/** An outgoing (or steady) level's fade value at progress t: the shader keeps the pixels whose rank is at least round(16·f). */
export function fadeOut(t: number): number {
  return Math.max(t, 0);
}

/** The outgoing level's value for an incoming value `f` from `fadeIn` (the same progress, positive). */
export function outgoingOf(f: number): number {
  return fadeOut(-f);
}

/** The magnitude of an incoming fade value at t = 0: far below the shader's 1/32 rounding step. */
const FADE_EPSILON = 1e-6;

/** A level change needs h to cross the threshold by this share (ADR 0542 §3). */
export const HYSTERESIS = 0.04;
/** In `SelectionState`: no level chosen yet; in a fade's `from`: not fading. */
const NONE = 254;

/** One persistent view's crossfades, by group. */
interface FadeState {
  /** The level last drawn (the incoming one during a fade), or `NONE`. */
  level: Uint8Array;
  /** The outgoing level during a fade, else `NONE`. */
  from: Uint8Array;
  /** The fade's progress, 0–1. */
  t: Float32Array;
  /** The time the view was last selected at (seconds), or NaN. */
  time: number;
  /** Seconds since the selection before (this selection's step, read by `stepFade`). */
  dt: number;
}

/**
 * The level each group last had per persistent view, for hysteresis (ADR 0542 §3). Group indices must be stable across
 * frames; `forget` a group's index before giving it to another group.
 */
export class SelectionState {
  /**
   * The clock `selectLevels` reads when its caller gives no `time` (seconds). The visibility service sets it each frame
   * rather than passing it: a number handed to a call V8 doesn't inline is boxed, an allocation a frame (W2-A).
   */
  clock = 0.5;
  private readonly views = new Map<ViewKey, Uint8Array>();
  private readonly fades = new Map<ViewKey, FadeState>();

  /** The previous levels for `key`, sized for at least `count` groups (new entries: none). */
  levelsFor(key: ViewKey, count: number): Uint8Array {
    let a = this.views.get(key);
    if (!a || a.length < count) {
      const grown = new Uint8Array(Math.max(count, a ? a.length * 2 : 16)).fill(NONE);
      if (a) grown.set(a);
      this.views.set(key, (a = grown));
    }
    return a;
  }

  /** The crossfades for `key`, sized for at least `count` groups (new entries: none). */
  fadesFor(key: ViewKey, count: number): FadeState {
    let f = this.fades.get(key);
    if (!f || f.level.length < count) {
      const n = Math.max(count, f ? f.level.length * 2 : 16);
      const level = new Uint8Array(n).fill(NONE), from = new Uint8Array(n).fill(NONE), t = new Float32Array(n);
      if (f) {
        level.set(f.level);
        from.set(f.from);
        t.set(f.t);
      }
      this.fades.set(key, (f = { level, from, t, time: f?.time ?? NaN, dt: 0.5 }));
    }
    return f;
  }

  /** Clear group `index`'s history (and any fade) in every view. */
  forget(index: number): void {
    for (const a of this.views.values()) if (index < a.length) a[index] = NONE;
    for (const f of this.fades.values()) {
      if (index >= f.level.length) continue;
      f.level[index] = NONE;
      f.from[index] = NONE;
      f.t[index] = 0;
    }
  }

  /** Drop a view's history. */
  dropView(key: ViewKey): void {
    this.views.delete(key);
    this.fades.delete(key);
  }
}

/** The first level index whose height × `scale` h reaches, or `n` (culled). */
function pick(h: number, heights: Float32Array, start: number, n: number, scale: number): number {
  for (let i = 0; i < n; i++) if (h >= heights[start + i] * scale) return i;
  return n;
}

/**
 * The editor's "preview a level" (ADR 0542 §7): group `group` draws `level` (-1: culled) in a scene view, as
 * `forceLevel` would, without changing the group. The caller gives it only for the scene view's own selection.
 */
export interface LevelPreview {
  readonly group: number;
  readonly level: number;
}

/**
 * The screen-relative height h of a sphere of `size` at `distance` in `view` (the quantity the transition heights are
 * compared with), scaled by the tier's `lodBias`. Orthographic views ignore the distance.
 */
export function screenHeightOf(view: VisibilityView, size: number, distance: number, bias: number): number {
  return view.projection === "perspective"
    ? (size * bias) / (2 * Math.tan(view.fovY / 2) * Math.max(distance, 1e-9))
    : (size * bias) / (2 * Math.max(view.orthoHalfHeight, 1e-9));
}

/**
 * Choose every group's level for `view` (ADR 0542 §3) into `out`, by group index. Hysteresis and crossfades are kept in
 * `state` when the view is persistent; other views (probe faces, thumbnails) choose from h alone, snap, and leave `state`
 * untouched. `time` is the engine's clock in seconds: fades advance by the time since the view was last selected.
 */
export function selectLevels(view: VisibilityView, groups: SelectionGroups, tier: SelectionTier, state: SelectionState, out: SelectionOut, time = state.clock, preview: LevelPreview | null = null): void {
  const { count, sphere, size, heights, heightStart, heightCount, forceLevel, fadeDuration } = groups;
  const planes = view.planes;
  const position = view.position;
  const px = position[0], py = position[1], pz = position[2];
  const perspective = view.projection === "perspective";
  const bias = tier.lodBias;
  // h = size × k / d in perspective, size × k in orthographic.
  const k = perspective ? bias / (2 * Math.tan(view.fovY / 2)) : bias / (2 * Math.max(view.orthoHalfHeight, 1e-9));
  const firstLevel = tier.lodFirstLevel;
  const levelOffset = view.levelOffset ?? 0;
  const shadowDistance = tier.shadowDistance;
  const prev = view.persistent ? state.levelsFor(view.key, count) : null;
  const down = 1 - HYSTERESIS, up = 1 + HYSTERESIS;
  const fades = view.persistent ? state.fadesFor(view.key, count) : null;
  if (fades) {
    fades.dt = Number.isNaN(fades.time) ? 0 : Math.max(0, time - fades.time);
    fades.time = time;
  }
  const crossfade = !!tier.lodCrossfade && !!fadeDuration;
  const durations = crossfade ? fadeDuration! : null;
  const fadeFrom = out.fadeFrom;
  const previewGroup = preview ? preview.group : -1;
  const { hidden, fade: fadeOut, levels: outLevels, casterLevels } = out;
  for (let g = 0; g < count; g++) {
    const s = g * 4;
    const x = sphere[s], y = sphere[s + 1], z = sphere[s + 2], r = sphere[s + 3];
    let outside = 0;
    for (let p = 0; p < 24; p += 4) {
      if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -r) {
        outside = 1;
        break;
      }
    }
    hidden[g] = outside;
    fadeOut[g] = 0;
    const dx = x - px, dy = y - py, dz = z - pz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const h = perspective ? (size[g] * k) / Math.max(d, 1e-9) : size[g] * k;
    const start = heightStart[g], n = heightCount[g];
    let index: number;
    if (prev) {
      const was = prev[g];
      if (was === NONE) index = pick(h, heights, start, n, 1);
      else {
        const p = Math.min(was === LOD_CULLED ? n : was, n);
        // Both picks in one walk: the first level h reaches at the ×down and at the ×up thresholds (with heights ≥ 0 the
        // ×down one comes first; a negative height falls back to its own walk).
        let coarser = n, finer = n;
        for (let i = 0; i < n; i++) {
          const t = heights[start + i]!;
          if (coarser === n && h >= t * down) coarser = i;
          if (h >= t * up) {
            finer = i;
            break;
          }
        }
        if (coarser === n && finer < n) coarser = pick(h, heights, start, n, down);
        index = p < coarser ? coarser : p > finer ? finer : p;
      }
      prev[g] = index >= n ? LOD_CULLED : index;
    } else index = pick(h, heights, start, n, 1);
    let level: number;
    const previewed = g === previewGroup;
    const forced = previewed ? preview!.level : forceLevel[g];
    if (previewed && forced < 0) level = LOD_CULLED;
    else if (forced >= 0) level = Math.min(forced, LOD_CULLED - 1);
    else if (index >= n) level = LOD_CULLED;
    else level = Math.min(Math.max(index + levelOffset, Math.min(firstLevel, n - 1)), n - 1);
    outLevels[g] = level;
    // Casters draw the level shown more: the outgoing one until a fade's midpoint (ADR 0542 §3).
    let cast = level;
    let from: number = NONE;
    if (fades) {
      if (durations && durations[g]! > 0) {
        from = stepFade(fades, g, level, durations);
        if (from !== NONE) {
          const t = fades.t[g];
          fadeOut[g] = fadeIn(t);
          if (t < 0.5) cast = from;
        }
      } else {
        // `stepFade` with no duration: it snaps (most groups, every frame).
        fades.level[g] = level;
        fades.from[g] = NONE;
        fades.t[g] = 0;
      }
    }
    if (fadeFrom) fadeFrom[g] = from === NONE ? LOD_CULLED : from;
    if (cast !== LOD_CULLED) casterLevels[g] = cast;
    else casterLevels[g] = d - r <= shadowDistance ? n - 1 : LOD_CULLED;
  }
}

/**
 * Advance group `g`'s fade in one view by the share of its duration (`durations`, null when nothing crossfades) that
 * `f.dt` is, towards `level`; with no duration it snaps. Returns the outgoing level while it fades, else `NONE`.
 */
function stepFade(f: FadeState, g: number, level: number, durations: ArrayLike<number> | null): number {
  const duration = durations ? durations[g]! : 0;
  const step = duration > 0 ? f.dt / duration : -1;
  const shown = f.level[g];
  f.level[g] = level;
  if (step < 0 || shown === NONE) {
    f.from[g] = NONE;
    f.t[g] = 0;
    return NONE;
  }
  let from = f.from[g];
  let t = f.t[g];
  if (from !== NONE) t += step;
  if (level !== shown) {
    if (from === NONE) {
      from = shown;
      t = 0;
    } else if (level === from && t < 1) {
      // Reversed: run back from where it is.
      from = shown;
      t = 1 - t;
    } else {
      // A third level: fade to it from the one that showed more.
      from = t < 0.5 ? from : shown;
      t = 0;
    }
  }
  if (from !== NONE && t >= 1) {
    from = NONE;
    t = 0;
  }
  f.from[g] = from;
  f.t[g] = t;
  return from;
}

/** Automatic heights' last value: culled below 1 % of the view's height (ADR 0542 §2). */
export const AUTOMATIC_CULL_HEIGHT = 0.01;
/** The reference view height automatic heights are measured at. */
const REFERENCE_HEIGHT_PX = 1080;
/** An automatic height for a level with no error (it may draw at any size). */
const NO_ERROR_HEIGHT = 1e6;

/** One mesh's generated levels, as automatic heights read them (`ModelLods`). */
export interface MeshLevelErrors {
  /** Level 0's is 0. */
  readonly levels: readonly { readonly drawError: number }[];
  readonly pixelError: number;
  /** ADR 0770: its model's impostor, the level after its last (`frames` per side of a `resolution` px atlas). */
  readonly impostor?: { readonly frames: number; readonly resolution: number };
}

/**
 * ADR 0770 §4: the height at which an impostor takes over, the object about a frame's size on a 1080-line view
 * (`resolution / frames` px), so its texels are no larger than pixels.
 */
export function impostorHeight(impostor: { readonly frames: number; readonly resolution: number }): number {
  return impostor.resolution / Math.max(1, impostor.frames) / REFERENCE_HEIGHT_PX;
}

/**
 * Transition heights derived from members' measured errors (ADR 0542 §2), for a group whose `levels` is empty. A level
 * is good enough while 99 % of its surface strays under `pixelError` pixels at 1080p (ADR 0745): the group leaves level i
 * for i + 1 once h < pixelError / (1080 × drawError of i + 1). Every member must be good enough, so each height is the
 * smallest over the members (one past its last level, a member draws its last). The last value is 0.01. With no member
 * levels: `[0]`, LOD0 and never culled. A member's impostor (ADR 0770 §4) is one more level after the last mesh level,
 * taken once the object is about a frame's size (`impostorHeight`, the smallest over the members that have one), as
 * Unreal's impostor LOD takes its screen size: mesh levels that would start below that height are skipped.
 */
export function automaticHeights(meshes: readonly MeshLevelErrors[]): number[] {
  let n = 0;
  let impostor = Infinity;
  for (const m of meshes) {
    n = Math.max(n, m.levels.length);
    if (m.impostor) impostor = Math.min(impostor, impostorHeight(m.impostor));
  }
  if (impostor < Infinity) {
    const out = n <= 1 ? [] : automaticHeights(meshes.map((m) => ({ levels: m.levels, pixelError: m.pixelError }))).slice(0, n - 1);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], impostor);
    out.push(impostor);
    out.push(Math.min(AUTOMATIC_CULL_HEIGHT, out[out.length - 1]));
    return out;
  }
  if (n <= 1) return [0];
  const out: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    let hgt = NO_ERROR_HEIGHT;
    for (const m of meshes) {
      const last = m.levels.length - 1;
      if (last < 1) continue;
      const error = m.levels[Math.min(i + 1, last)].drawError;
      if (error > 0) hgt = Math.min(hgt, m.pixelError / (REFERENCE_HEIGHT_PX * error));
    }
    out.push(i > 0 ? Math.min(hgt, out[i - 1]) : hgt);
  }
  out.push(Math.min(AUTOMATIC_CULL_HEIGHT, out[n - 2]));
  return out;
}

/**
 * ADR 0801: a view that takes its levels from another's selection this frame (`from`, the main camera's), as Unreal's
 * shadow and dependent views take the main view's LOD: only the frustum test is its own. Each level is `from`'s plus the
 * view's `levelOffset` (clamped to the group's last level; a forced or culled level is kept), its fade, outgoing level
 * and casters too. No hysteresis or fade state of its own is kept.
 */
export function followLevels(view: VisibilityView, groups: SelectionGroups, from: SelectionOut, out: SelectionOut): void {
  const { count, sphere, heightCount, forceLevel } = groups;
  const planes = view.planes;
  const offset = view.levelOffset ?? 0;
  const { hidden, fade, levels, casterLevels } = out;
  const fadeFrom = out.fadeFrom, sourceFrom = from.fadeFrom;
  const fl = from.levels, ff = from.fade, fc = from.casterLevels;
  for (let g = 0; g < count; g++) {
    const s = g * 4;
    const x = sphere[s]!, y = sphere[s + 1]!, z = sphere[s + 2]!, r = sphere[s + 3]!;
    let outside = 0;
    for (let p = 0; p < 24; p += 4) {
      if (planes[p]! * x + planes[p + 1]! * y + planes[p + 2]! * z + planes[p + 3]! < -r) {
        outside = 1;
        break;
      }
    }
    hidden[g] = outside;
    const last = heightCount[g]! - 1;
    const shift = offset !== 0 && forceLevel[g]! < 0;
    const level = fl[g]!;
    levels[g] = shift && level !== LOD_CULLED ? Math.min(level + offset, last) : level;
    fade[g] = ff[g]!;
    if (fadeFrom) {
      const was = sourceFrom ? sourceFrom[g]! : LOD_CULLED;
      fadeFrom[g] = shift && was !== LOD_CULLED ? Math.min(was + offset, last) : was;
    }
    casterLevels[g] = fc[g]!;
  }
}
