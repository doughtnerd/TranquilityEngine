/**
 * The light writer (ADR 0827; `api-and-models.md` section 9's (b) row; task B24): the page's side of the core's
 * light table (14) and of the light lists the core builds from it (`render_core::lights`, task B9).
 *
 * **Rows.** A light's row is made with {@link LightWriter.alloc} (after {@link LightWriter.reserve}: the table has no
 * row until asked for, seam T13), written with {@link LightWriter.write} from a {@link LightRow} the caller fills
 * (the layout's columns the light stage reads, and the light's colour, direction and cone), and given back with
 * {@link LightWriter.free}. A write marks the row in the table's log (`MeshWriter.markWritten`), so the core reads
 * only rows written this frame; a writer that writes only what changed costs nothing for a still light. `LIVE` is the
 * writer's to set: every written row is live.
 *
 * **Lists.** The core builds them only while a feed asks for the `LIGHTS` stage ({@link LightWriter.request}, in its
 * `prepare`; only while `extraction` is on, `CoreHost.requestStages`). After the frame's `plan`,
 * {@link LightWriter.read} looks up where each column the page uses is (`lights_block`): the views listed, each view's
 * lights (light rows, its clustered lights first, by depth), how many of them are clustered, its depth slicing and its
 * slices' first and last places. The accessors then read the core's memory in place. What `read` found holds until the
 * next `frame_begin` and until the memory grows: read again before using it after any call on the may-grow list (a
 * seam or group call runs between the core's frame and Babylon's draws), which costs six calls into the module.
 *
 * Allocates nothing per frame. Internal to the render core: never part of the public API. Imports nothing of the
 * renderer.
 */
import {
  FRAME_FLAGS,
  LIGHT,
  LIGHT_FLAGS,
  LIGHTS_BLOCK_CLUSTERED,
  LIGHTS_BLOCK_COUNTS,
  LIGHTS_BLOCK_LIGHT_FIRST,
  LIGHTS_BLOCK_LIGHTS,
  LIGHTS_BLOCK_SLICE_RANGES,
  LIGHTS_BLOCK_SLICES,
  STATUS_OK,
  TABLE_LIGHT,
} from "./abi";
import type { CoreHost } from "./CoreHost";

/**
 * One light's row as the writer writes it: fill it and pass it to {@link LightWriter.write}. Positions are in the
 * render's space (origin-relative metres, the space the view rows' planes and matrices are in).
 */
export interface LightRow {
  /** One of `LIGHT_KIND_*`. */
  kind: number;
  /** Bits of `LIGHT_FLAGS` (`LIVE` is set by the writer). */
  flags: number;
  x: number;
  y: number;
  z: number;
  /** Its reach in metres; 0 or less: no limit. */
  range: number;
  /** The layers it lights (`1 << layer`); all ones for every layer. */
  layerMask: number;
  /** The order a view keeps its non-clustered lights in: larger first. */
  importance: number;
  /** The way it points, a unit vector (a spot's axis, an ambient light's up). */
  dx: number;
  dy: number;
  dz: number;
  /** Its colour as the component gives it, and its intensity. */
  r: number;
  g: number;
  b: number;
  intensity: number;
  /** A spot's whole cone in radians, and the inner cone at full strength. */
  spotOuter: number;
  spotInner: number;
  /** Its cookie's row in the cookie atlas plus one (layout revision 15's `CookieRect`) and its IES profile's row plus one; 0: none. */
  cookie: number;
  ies: number;
}

/** A row to fill: every field 0 but an all-layers mask. */
export function lightRow(): LightRow {
  return { kind: 0, flags: 0, x: 0, y: 0, z: 0, range: 0, layerMask: 0xffffffff, importance: 0, dx: 0, dy: 0, dz: 1, r: 1, g: 1, b: 1, intensity: 0, spotOuter: 0, spotInner: 0, cookie: 0, ies: 0 };
}

/**
 * The smallest positive `f32`: the reach written for a light whose range is 0 or less but that must not read as "no
 * limit" (Babylon culls a light of range 0 to its centre). See {@link LightWriter.write}.
 */
const LEAST_RANGE = 1.401298464324817e-45;

/** See the file's header. */
export class LightWriter {
  /** Rows reserved so far: the table is asked for again only when more are wanted. */
  private reserved = 0;
  // Where the last `read` found each column, as word indices into the memory (0: none).
  private viewsListed = 0;
  private mainLight = 0;
  private lightFirstAt = 0;
  private lightsAt = 0;
  private clusteredAt = 0;
  private slicesAt = 0;
  private sliceRangesAt = 0;
  private words: Uint32Array = new Uint32Array(0);
  private data: DataView = new DataView(new ArrayBuffer(0));

  /** Asks the host for the `LIGHTS` stage this frame (a feed's `prepare`; only while `extraction` is on). */
  request(host: CoreHost): void {
    host.requestStages(FRAME_FLAGS.LIGHTS);
  }

  /**
   * Has the light table hold `lights` rows (a feed's `prepare`, before the first {@link alloc}). Asks the host only
   * when more are wanted than were asked; false when the host refused (the next frame asks again).
   */
  reserve(host: CoreHost, lights: number): boolean {
    if (lights <= this.reserved) return true;
    if (!host.reserve(TABLE_LIGHT, lights)) return false;
    this.reserved = lights;
    return true;
  }

  /** A new light row's handle, 0 when the table has no row for it this frame (reserve, and ask the next frame). */
  alloc(host: CoreHost): number {
    return host.alloc(TABLE_LIGHT);
  }

  /** Gives back the row `handle` names (its columns are the core's to clear; the row comes back two frames later). */
  free(host: CoreHost, handle: number): void {
    if (handle !== 0) host.free(TABLE_LIGHT, handle);
  }

  /**
   * Writes `light` into the row `handle` names and logs it, between a `plan` and the next `plan` (the write window).
   * Returns the row, 0 for the null handle or a stale one (counted by the host, nothing written).
   *
   * A range of 0 or less is written as the smallest positive `f32`, not as 0 (which the layout reads as "no limit"):
   * the light reaches its centre only, as Babylon's culling has it for such a light.
   */
  write(host: CoreHost, handle: number, light: LightRow): number {
    const row = host.meshes.markWritten(LIGHT, handle);
    if (row === 0) return 0;
    const t = host.table(LIGHT);
    t.flags[row] = (light.flags | LIGHT_FLAGS.LIVE) & 0xffff;
    t.kind[row] = light.kind;
    const p = row * 4;
    t.positionRange[p] = light.x;
    t.positionRange[p + 1] = light.y;
    t.positionRange[p + 2] = light.z;
    t.positionRange[p + 3] = light.range > 0 ? light.range : LEAST_RANGE;
    t.layerMask[row] = light.layerMask >>> 0;
    t.importance[row] = light.importance;
    t.direction[p] = light.dx;
    t.direction[p + 1] = light.dy;
    t.direction[p + 2] = light.dz;
    t.color[p] = light.r;
    t.color[p + 1] = light.g;
    t.color[p + 2] = light.b;
    t.intensity[row] = light.intensity;
    t.spotAngles[row * 2] = light.spotOuter;
    t.spotAngles[row * 2 + 1] = light.spotInner;
    t.cookie[row] = light.cookie >>> 0;
    t.ies[row] = light.ies >>> 0;
    return row;
  }

  /**
   * Looks up the core's lists of the last `plan` (see the file's header). False when the core has none this frame:
   * the stage did not run (not asked, `extraction` off, the frame refused) or the module does not answer; the
   * accessors then read as no view.
   */
  read(host: CoreHost): boolean {
    const memory = host.memory;
    const out = memory.call.args_ptr() >>> 0;
    memory.sync();
    this.viewsListed = 0;
    if (memory.call.lights_block(LIGHTS_BLOCK_COUNTS, out) !== STATUS_OK) return false;
    const w = memory.u32;
    const at = out >>> 2;
    const views = w[at]!;
    this.mainLight = w[at + 1]!;
    if (views === 0) return false;
    if ((this.lightFirstAt = this.column(host, LIGHTS_BLOCK_LIGHT_FIRST, out, views + 1)) === 0) return false;
    if ((this.clusteredAt = this.column(host, LIGHTS_BLOCK_CLUSTERED, out, views)) === 0) return false;
    if ((this.slicesAt = this.column(host, LIGHTS_BLOCK_SLICES, out, views)) === 0) return false;
    if ((this.sliceRangesAt = this.column(host, LIGHTS_BLOCK_SLICE_RANGES, out, -1)) === 0) return false;
    // A frame whose views list no light has no lights column: every view's list is empty then.
    this.lightsAt = this.column(host, LIGHTS_BLOCK_LIGHTS, out, -1);
    this.words = memory.u32;
    this.data = memory.data;
    this.viewsListed = views;
    return true;
  }

  /** `which`'s column as a word index, 0 for none or for one whose count is not `count` (−1: any count). */
  private column(host: CoreHost, which: number, out: number, count: number): number {
    const memory = host.memory;
    if (memory.call.lights_block(which, out) !== STATUS_OK) return 0;
    const w = memory.u32, at = out >>> 2;
    const address = w[at]!, n = w[at + 1]!;
    if (address === 0 || (count >= 0 && n !== count)) return 0;
    return address >>> 2;
  }

  /** Views the last {@link read} found lists for (view rows `0..views`); 0 when it found none. */
  get views(): number {
    return this.viewsListed;
  }

  /** The frame's main light (the sun), a light row; 0 for none. */
  get main(): number {
    return this.viewsListed ? this.mainLight : 0;
  }

  /** How many lights view `view` lists (its clustered ones first); 0 past the views. */
  count(view: number): number {
    if (view < 0 || view >= this.viewsListed || this.lightsAt === 0) return 0;
    const w = this.words, f = this.lightFirstAt + view;
    return w[f + 1]! - w[f]!;
  }

  /** How many of view `view`'s lights are clustered: the first that many of its list. */
  clustered(view: number): number {
    if (view < 0 || view >= this.viewsListed || this.lightsAt === 0) return 0;
    return this.words[this.clusteredAt + view]!;
  }

  /** The light row at place `place` of view `view`'s list (`0..count(view)`). */
  light(view: number, place: number): number {
    const w = this.words;
    return w[this.lightsAt + w[this.lightFirstAt + view]! + place]!;
  }

  /** View `view`'s depth slicing: slice `floor(ln(depth) × scale + bias)`. */
  sliceScale(view: number): number {
    return this.data.getFloat32((this.slicesAt + view * 2) << 2, true);
  }
  sliceBias(view: number): number {
    return this.data.getFloat32((this.slicesAt + view * 2 + 1) << 2, true);
  }

  /**
   * Copies view `view`'s slices' `[first, last]` places in its list into `out` (`slices × 2` entries, `slices` the
   * core's slices a view: Babylon's `vSliceRanges`).
   */
  sliceRanges(view: number, out: Float32Array, slices: number): void {
    const w = this.words, from = this.sliceRangesAt + view * slices * 2;
    for (let i = 0; i < slices * 2; i++) out[i] = w[from + i]!;
  }
}
