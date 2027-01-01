/**
 * The light table (ADR 0783 §2): every local light the many-lights pass holds, one `LIGHT` row each (`layout.ts`), in a
 * storage buffer the grid, sampling and shading read. Rows are packed from `ManyLightDescription`s (renderer-neutral;
 * `babylon/` fills them from the scene's lights), compared with what the GPU holds, and only the changed span is
 * uploaded. Internal.
 *
 * - **Packing** follows Babylon's own light maths so the shading kernels match its PBR (`lightEval.ts`): a spot's cone as
 *   Babylon's glTF `lightAngleScale` and `lightAngleOffset` (`spotLight.pure.js:331-332`, the angle clamped to 1–179° and
 *   the inner angle `angle × (1 − softness)` as `babylon/lighting.ts` poses it); a point light's cone is 0 and 1 (none).
 *   A range of 0 is `UNLIMITED_RANGE`. An area light's half-axes are its axes × half its width and height. A point or
 *   spot sample's sphere is `sourceRadius × shadowSoftness / 0.3` (§3: the shadow-map softness the editor shows at 0.3
 *   is the radius itself).
 * - **Cookies** (ADR 0785 §2.4, T20): a light's atlas rectangle packs into `LIGHT.COOKIE` (`COOKIE_PACKED`); a point or
 *   spot light's cookie axes (its node's X and Y) go in the half-axes it doesn't otherwise use.
 * - **Growth**: the buffer starts at `initialCapacity` rows and doubles when a frame brings more lights (to
 *   `MAX_LIGHTS`), a new buffer each time, and `version` counts the replacements so the kernels' bind groups follow.
 * - **Changes** (`changesSince`, K129): the lights that went and came since a view was last lit, in a buffer of their own
 *   (`changes`), which the temporal filter reads (`lightChanges.ts`).
 * - **Per frame** nothing is allocated when no light changed; a change uploads the rows from the first changed to the
 *   last, in one write.
 */
import type { GpuCommands } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { toHalf } from "../probeVolume/halfFloat";
import { AREA_SHAPE_IDS } from "../lights/areaShapes";
import type { CookieRect } from "../lights/cookies";
import type { ManyLightDescription } from "./index";
import { LightChanges, MAX_CHANGES } from "./lightChanges";
import { COOKIE_PACKED, LIGHT, LIGHT_FLAGS, LIGHT_TYPE, MAX_LIGHTS, NONE, UNLIMITED_RANGE } from "./layout";

/** The shadow softness at which a sample's sphere is the light's `sourceRadius` (the inspector's default). */
const SOFTNESS_AT_RADIUS = 0.3;
const TYPES = { point: LIGHT_TYPE.POINT, spot: LIGHT_TYPE.SPOT, area: LIGHT_TYPE.AREA } as const;

/** log₂ of a power-of-two side, as `COOKIE_PACKED`'s 3 bits (sides 4–512). */
function sideBits(side: number): number {
  const b = Math.round(Math.log2(Math.max(side, 1))) - COOKIE_PACKED.MIN_LOG2;
  return Math.min(Math.max(b, 0), COOKIE_PACKED.SIDE_MASK);
}

/** A cookie rectangle as `LIGHT.COOKIE` holds it (`COOKIE_PACKED`). */
function packCookie(rect: CookieRect): number {
  return (
    ((rect.x & COOKIE_PACKED.X_MASK) |
      ((rect.y & COOKIE_PACKED.X_MASK) << COOKIE_PACKED.Y_SHIFT) |
      (sideBits(rect.width) << COOKIE_PACKED.WIDTH_SHIFT) |
      (sideBits(rect.height) << COOKIE_PACKED.HEIGHT_SHIFT)) >>>
    0
  );
}

/** Packs `light` into `row` (a `LIGHT.WORDS` float view, with `bits` its u32 view). */
function pack(light: ManyLightDescription, row: Float32Array, bits: Uint32Array): void {
  row.fill(0);
  const type = TYPES[light.type];
  const put = (at: number, v: ArrayLike<number>, scale = 1) => {
    row[at] = v[0]! * scale;
    row[at + 1] = v[1]! * scale;
    row[at + 2] = v[2]! * scale;
  };
  put(LIGHT.POSITION, light.position);
  row[LIGHT.RANGE] = light.range > 0 ? light.range : UNLIMITED_RANGE;
  put(LIGHT.COLOR, light.color);
  bits[LIGHT.TYPE] = type;
  put(LIGHT.DIRECTION, light.direction);
  let flags = light.castShadows ? LIGHT_FLAGS.CASTS_SHADOWS : 0;
  if (type === LIGHT_TYPE.AREA) {
    put(LIGHT.AXIS_X, light.axisX, light.width / 2);
    put(LIGHT.AXIS_Y, light.axisY, light.height / 2);
    flags |= AREA_SHAPE_IDS[light.areaShape] << LIGHT_FLAGS.SHAPE_SHIFT;
  } else {
    row[LIGHT.SOURCE_RADIUS] = (light.sourceRadius * light.shadowSoftness) / SOFTNESS_AT_RADIUS;
  }
  if (type === LIGHT_TYPE.SPOT) {
    const angle = (Math.min(Math.max(light.spotAngle, 1), 179) * Math.PI) / 180;
    const inner = angle * (1 - Math.min(Math.max(light.spotSoftness, 0), 1));
    const cosHalf = Math.cos(angle / 2);
    const scale = 1 / Math.max(0.001, Math.cos(inner / 2) - cosHalf);
    row[LIGHT.CONE_SCALE] = scale;
    row[LIGHT.CONE_OFFSET] = -cosHalf * scale;
  } else {
    row[LIGHT.CONE_OFFSET] = 1;
  }
  bits[LIGHT.IES] = light.iesRow >= 0 ? light.iesRow : NONE;
  const cookie = light.cookie;
  bits[LIGHT.COOKIE] = cookie ? packCookie(cookie) : NONE;
  if (cookie && type !== LIGHT_TYPE.AREA) {
    // ADR 0785 §2.3, T20: a point or spot cookie projects along the node's axes (the direction is its +Z).
    put(LIGHT.AXIS_X, light.axisX);
    put(LIGHT.AXIS_Y, light.axisY);
  }
  if (light.virtualMap >= 0) flags |= LIGHT_FLAGS.VIRTUAL_MAP;
  flags |= toHalf(Math.max(0, light.fogShare ?? 1)) << LIGHT_FLAGS.FOG_SHIFT;
  bits[LIGHT.FLAGS] = flags;
  bits[LIGHT.VIRTUAL_MAP] = light.virtualMap >= 0 ? light.virtualMap : NONE;
}

export class LightTable {
  private gpu: GpuBuffer;
  private words: Uint32Array;
  private readonly row = new Float32Array(LIGHT.WORDS);
  private readonly rowBits = new Uint32Array(this.row.buffer);
  private rows = 0;
  private replaced = 0;
  /** `array<MlLight>`: the rows of the lights that went, then from row `MAX_CHANGES` on of those that came. */
  readonly changes: GpuBuffer;
  private readonly changed = new LightChanges();
  /** Counts the states the table was in; `told` is the one `changed` is from and `shown` the one it is to, held in `before`. */
  private state = 0;
  private told = -1;
  private shown = 0;
  private before: Uint32Array;
  private rowsBefore = 0;
  /** What `changesSince` hands out, updated in place. */
  private readonly since = { state: 0, gone: 0, came: 0 };

  constructor(
    private readonly device: GpuDevice,
    private readonly commands: GpuCommands,
    initialCapacity = 1024,
  ) {
    const capacity = Math.max(1, Math.min(initialCapacity, MAX_LIGHTS));
    this.words = new Uint32Array(capacity * LIGHT.WORDS);
    this.before = new Uint32Array(this.words.length);
    this.gpu = this.make(capacity);
    this.changes = device.createBuffer({ size: this.changed.rows.byteLength, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights changes" });
  }

  /**
   * The lights that went and came since state `seen` (what an earlier call returned as `state`), for a view lit now that was
   * last lit then: written into `changes` the first time they are asked for. None where that is not the state shown before
   * this one: the filter then finds the change itself.
   */
  changesSince(seen: number): { readonly state: number; readonly gone: number; readonly came: number } {
    const c = this.changed;
    if (this.shown !== this.state) {
      c.find(this.before, this.rowsBefore, this.words, this.rows);
      const span = (first: number, count: number): void => {
        if (count > 0) this.commands.write(this.changes, first * LIGHT.WORDS * 4, c.rows.subarray(first * LIGHT.WORDS, (first + count) * LIGHT.WORDS));
      };
      span(0, c.gone);
      span(MAX_CHANGES, c.came);
      if (this.before.length < this.words.length) this.before = new Uint32Array(this.words.length);
      this.before.set(this.words);
      this.rowsBefore = this.rows;
      this.told = this.shown;
      this.shown = this.state;
    }
    const since = this.since, known = seen === this.told && seen !== this.state;
    since.state = this.state;
    since.gone = known ? c.gone : 0;
    since.came = known ? c.came : 0;
    return since;
  }

  /** The table (`array<MlLight>`); replaced when it grows (see `version`). */
  get buffer(): GpuBuffer {
    return this.gpu;
  }

  /** Counts the buffer's replacements. */
  get version(): number {
    return this.replaced;
  }

  /** Rows the buffer holds. */
  get capacity(): number {
    return this.words.length / LIGHT.WORDS;
  }

  /** Rows in use (write it to `PARAMS.LIGHT_COUNT`). */
  get count(): number {
    return this.rows;
  }

  /** Make rows `0 … count − 1` the first `count` of `lights` (at most `MAX_LIGHTS`); uploads what changed. */
  set(lights: readonly ManyLightDescription[], count: number): void {
    const n = Math.min(count, lights.length, MAX_LIGHTS);
    let grown = false;
    if (n > this.capacity) {
      let capacity = this.capacity;
      while (capacity < n) capacity *= 2;
      capacity = Math.min(capacity, MAX_LIGHTS);
      const words = new Uint32Array(capacity * LIGHT.WORDS);
      words.set(this.words);
      this.words = words;
      this.gpu.destroy();
      this.gpu = this.make(capacity);
      this.replaced++;
      grown = true;
    }
    let first = grown ? 0 : n;
    let last = grown ? n - 1 : -1;
    for (let i = 0; i < n; i++) {
      pack(lights[i]!, this.row, this.rowBits);
      const at = i * LIGHT.WORDS;
      let same = true;
      for (let w = 0; w < LIGHT.WORDS; w++) {
        if (this.words[at + w] !== this.rowBits[w]) {
          same = false;
          break;
        }
      }
      if (same) continue;
      this.words.set(this.rowBits, at);
      if (i < first) first = i;
      if (i > last) last = i;
    }
    if (n !== this.rows || last >= first) this.state++;
    this.rows = n;
    if (last >= first) this.commands.write(this.gpu, first * LIGHT.WORDS * 4, this.words.subarray(first * LIGHT.WORDS, (last + 1) * LIGHT.WORDS));
  }

  dispose(): void {
    this.changes.destroy();
    this.gpu.destroy();
  }

  private make(capacity: number): GpuBuffer {
    return this.device.createBuffer({ size: capacity * LIGHT.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights table" });
  }
}
