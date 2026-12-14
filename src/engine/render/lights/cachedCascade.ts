/**
 * One cascade of a directional light's shadow map, kept from frame to frame (ADR 0741), as Unreal caches a movable
 * light's cascades and Unity HDRP a directional light's: its still casters are drawn once, and again when the cascade has
 * to move or one of them changed; what moves is drawn over them, where last frame's movers are first taken away.
 *
 * The box is drawn a little wider than the view needs (`CASCADE_GUARD`) and stays where it is until the view has used
 * that up. A cascade that can't stay (a fast camera, a light that turns) is drawn whole, as without a cache.
 *
 * Renderer-neutral: says what to draw, keep and restore. Matrices are row-vector (a point times the matrix), boxes are
 * world min x, y, z, max x, y, z. Not public API.
 */

/** How much wider than it needs to be a cascade is drawn, as a share of its width. */
export const CASCADE_GUARD = 0.1;
/** Frames a caster counts as moving after it last moved. */
export const CASCADE_SETTLE_FRAMES = 30;
/** The same for one that moved again after it had settled: twice as long each time, so one that fidgets stays a mover. */
export const settleAgain = (frames: number): number => Math.min(frames * 2, 16 * CASCADE_SETTLE_FRAMES);
/** The still casters are drawn again after this many frames whatever happened: some changes aren't seen (a cutout edited). */
export const CASCADE_REFRESH_FRAMES = 240;
/** More rectangles than this are restored as one. */
export const MOST_RECTS = 64;
/** A box that held for fewer frames than this is followed by one drawn whole: keeping it would cost more than it saves. */
const BRIEF = 3;
/** Texels around a mover taken away with it: its edges, and rounding. */
const MARGIN = 3;
/** The numbers of a matrix that turn and scale. */
const TURN = [0, 1, 2, 4, 5, 6, 8, 9, 10] as const;

/** Where a cascade is wanted: a ball to hold, as the light sees it. */
export interface WantedCascade {
  /** The ball's centre in the world, and its radius. */
  centre: { readonly x: number; readonly y: number; readonly z: number };
  radius: number;
  /** World to light (16 numbers), and the depths it would be drawn between: below 0 where casters are nearer the light. */
  view: ArrayLike<number>;
  near: number;
  far: number;
}

export class CachedCascade {
  private view: Float64Array | null = null;
  private radius = 0;
  private near = 0;
  private far = 0;
  /** Frames the box has stayed, and frames since its still casters were drawn. */
  private age = 0;
  private since: number;
  private whole = false;
  private stale = true;
  /** Whether what the still casters drew is saved, and where movers were drawn over it. */
  private saved = false;
  private over: readonly number[] = [];

  /** `size`: texels across. `stagger` (0 to 1) spreads the refreshes of a light's cascades over time. */
  constructor(
    private readonly size: number,
    private readonly stagger = 0,
  ) {
    this.since = Math.floor(stagger * CASCADE_REFRESH_FRAMES);
  }

  /** A frame starts. Whether the cascade stays where it was drawn last; when not, it is drawn at `want` from now on. */
  place(want: WantedCascade): boolean {
    if (this.holds(want)) {
      this.age++;
      this.whole = false;
      if (++this.since >= CASCADE_REFRESH_FRAMES) this.stale = true;
      return true;
    }
    this.whole = this.view !== null && this.age < BRIEF;
    this.age = 0;
    this.stale = true;
    this.view = Float64Array.from(want.view);
    this.radius = want.radius;
    this.near = want.near;
    this.far = want.far;
    return false;
  }

  private holds(want: WantedCascade): boolean {
    const v = this.view;
    if (!v || want.radius !== this.radius) return false;
    for (const i of TURN) if (Math.abs(v[i]! - want.view[i]!) > 1e-5) return false;
    const { x, y, z } = want.centre, slack = this.radius * CASCADE_GUARD;
    const along = (m: ArrayLike<number>, a: number) => x * m[a]! + y * m[4 + a]! + z * m[8 + a]! + m[12 + a]!;
    if (Math.abs(along(v, 0)) > slack || Math.abs(along(v, 1)) > slack) return false;
    const depth = along(v, 2);
    if (depth + this.radius > this.far + 1e-3) return false;
    // In front of the box only casters matter; those just past its near side are clamped to it.
    return want.near >= 0 || want.near + depth - along(want.view, 2) >= this.near - slack;
  }

  /** The still casters in `boxes` (six numbers each) came, went or changed. */
  changed(boxes: ArrayLike<number>): void {
    for (let o = 0; o < boxes.length && !this.stale; o += 6) if (this.reach(boxes, o)) this.stale = true;
  }

  /** What the map holds is of no use any more. */
  forget(): void {
    this.stale = true;
    this.saved = false;
    this.over = [];
  }

  /** What to draw first: every caster (and nothing after), the still ones on a cleared map, or nothing. */
  first(): "all" | "still" | "nothing" {
    if (this.whole) {
      this.forget();
      return "all";
    }
    return this.stale ? "still" : "nothing";
  }

  /** The still casters were drawn; `complete` false when some couldn't be yet. */
  drew(complete: boolean): void {
    this.forget();
    this.stale = !complete;
    // The first time round, refreshes start apart.
    this.since = this.since >= CASCADE_REFRESH_FRAMES ? 0 : Math.floor(this.stagger * CASCADE_REFRESH_FRAMES);
  }

  /**
   * The movers to draw next are in `boxes`. Says whether the map is to be saved first (it holds only still casters), and
   * which rectangles of it to restore from what was saved (x, y, then the far x, y, in texels from the light's lower left).
   */
  movers(boxes: ArrayLike<number>): { save: boolean; restore: readonly number[] } {
    const restore = this.over, save = boxes.length > 0 && !this.saved;
    if (save) this.saved = true;
    const rects: number[] = [];
    for (let o = 0; o < boxes.length; o += 6) {
      const r = this.reach(boxes, o);
      if (r) rects.push(...r);
    }
    this.over = rects.length > MOST_RECTS * 4 ? [0, 0, this.size, this.size] : rects;
    return { save, restore };
  }

  /** The texels a box can shade, or null when it doesn't reach the cascade. */
  private reach(box: ArrayLike<number>, o: number): [number, number, number, number] | null {
    const v = this.view;
    if (!v) return null;
    const cx = (box[o]! + box[o + 3]!) / 2, cy = (box[o + 1]! + box[o + 4]!) / 2, cz = (box[o + 2]! + box[o + 5]!) / 2;
    const ex = (box[o + 3]! - box[o]!) / 2, ey = (box[o + 4]! - box[o + 1]!) / 2, ez = (box[o + 5]! - box[o + 2]!) / 2;
    const at = (a: number) => cx * v[a]! + cy * v[4 + a]! + cz * v[8 + a]! + v[12 + a]!;
    const by = (a: number) => ex * Math.abs(v[a]!) + ey * Math.abs(v[4 + a]!) + ez * Math.abs(v[8 + a]!);
    if (at(2) - by(2) > this.far) return null;
    const half = this.radius * (1 + CASCADE_GUARD), texels = this.size / 2 / half;
    const lo = (a: number) => Math.max(0, Math.floor((at(a) - by(a) + half) * texels) - MARGIN);
    const hi = (a: number) => Math.min(this.size, Math.ceil((at(a) + by(a) + half) * texels) + MARGIN);
    const x0 = lo(0), y0 = lo(1), x1 = hi(0), y1 = hi(1);
    return x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null;
  }
}
