/**
 * GI's light table (ADR 0784 §4): the world's point and spot lights as voxel lighting reads them, one row each, written
 * by the renderer's feed every frame (`babylon/giWorldTask.ts`) and uploaded when it changed. The sun is not a row: it
 * comes with the frame (`GiFrame.sunDirection`). Area lights come as points at their centre (to refine: their shape).
 * A light with a cookie carries its cookie row (`lights/cookieRows.ts`, ADR 0785 §2.4, T23), which voxel lighting reads
 * at a coarse mip; the sun's comes with the frame (`GiFrame.sunCookie`). Renderer-neutral, no Babylon. Internal: not
 * public API.
 *
 * GI keeps its own table rather than 0783's (`manyLights/lightTable.ts`): `render/gi/` may not import
 * `render/manyLights/`, and GI needs lights whether or not the many-lights pass runs.
 */
import { wgslStruct, wgslWordConstants, type GpuRecord } from "../gpuKernels/wgslRecords";
import { COOKIE_ROW_FLOATS } from "../lights/cookieRows";

/**
 * A light's row.
 * - `POSITION` (vec3f), `RANGE` (f32): where it is (world) and where its light ends (0: no end).
 * - `DIRECTION` (vec3f): a spot's axis, the way it shines (unit). `KIND` (u32): `GI_LIGHT_KIND`.
 * - `COLOR` (vec3f): linear colour times intensity, in the frame's light units. `COS_OUTER`, `COS_INNER` (f32): a spot's
 *   cone. `FLAGS` (u32): `GI_LIGHT_FLAGS`.
 * - `SOURCE` (f32): the squared radius in metres of a disc as large as the light, whose light then grows no further than
 *   the disc's does near it; 0: a point. (Babylon's feed writes none: every light is a point to it.)
 * - `COOKIE` (five vec4f): the light's cookie row (`writeCookieRow`), its kind (`r1.w`) 0 without a cookie.
 */
export const GI_LIGHT = { WORDS: 36, POSITION: 0, RANGE: 3, DIRECTION: 4, KIND: 7, COLOR: 8, COS_OUTER: 11, COS_INNER: 12, FLAGS: 13, SOURCE: 14, PAD0: 15, COOKIE: 16 } as const;
export const GI_LIGHT_KIND = { POINT: 0, SPOT: 1 } as const;
export const GI_LIGHT_FLAGS = {
  /** Its light is blocked by the field (a shadow ray a sample). */
  SHADOWS: 1,
} as const;

export const GI_LIGHT_RECORD: GpuRecord = {
  name: "GiLight",
  words: GI_LIGHT.WORDS,
  fields: [
    { name: "position", word: GI_LIGHT.POSITION, type: "vec3f" },
    { name: "range", word: GI_LIGHT.RANGE, type: "f32" },
    { name: "direction", word: GI_LIGHT.DIRECTION, type: "vec3f" },
    { name: "kind", word: GI_LIGHT.KIND, type: "u32" },
    { name: "color", word: GI_LIGHT.COLOR, type: "vec3f" },
    { name: "cosOuter", word: GI_LIGHT.COS_OUTER, type: "f32" },
    { name: "cosInner", word: GI_LIGHT.COS_INNER, type: "f32" },
    { name: "flags", word: GI_LIGHT.FLAGS, type: "u32" },
    { name: "source", word: GI_LIGHT.SOURCE, type: "f32" },
    { name: "pad0", word: GI_LIGHT.PAD0, type: "u32" },
    { name: "cookie", word: GI_LIGHT.COOKIE, type: "array<vec4f, 5>" },
  ],
};

/** The light record as WGSL (struct and word constants). */
export function giLightWgsl(): string {
  return [wgslStruct(GI_LIGHT_RECORD), wgslWordConstants(GI_LIGHT_RECORD, "GI_LIGHT"), `const GI_LIGHT_KIND_SPOT: u32 = ${GI_LIGHT_KIND.SPOT}u;`, `const GI_LIGHT_FLAG_SHADOWS: u32 = ${GI_LIGHT_FLAGS.SHADOWS}u;`].join("\n\n");
}

/** A frame's lights, refilled in place each frame; `version` moves only when a row differs from the last frame's. */
export class GiLightTable {
  capacity: number;
  f32: Float32Array;
  u32: Uint32Array;
  count = 0;
  version = 0;
  private changed = false;
  private previousCount = 0;

  constructor(
    capacity = 64,
    /** The most rows the table keeps (the tier's `WORLD.lights`); lights past it are left out. */
    readonly limit = 4096,
  ) {
    this.capacity = capacity;
    this.f32 = new Float32Array(capacity * GI_LIGHT.WORDS);
    this.u32 = new Uint32Array(this.f32.buffer);
  }

  /** Start the frame's lights. */
  begin(): void {
    this.previousCount = this.count;
    this.count = 0;
    this.changed = false;
  }

  /**
   * Add a light: kind, position, the way it shines (spots), linear colour times intensity, range (0: none), cone
   * cosines (spots) and whether it casts shadows. False when the table is full.
   */
  add(kind: number, px: number, py: number, pz: number, dx: number, dy: number, dz: number, r: number, g: number, b: number, range: number, cosOuter: number, cosInner: number, shadows: boolean): boolean {
    if (this.count >= this.limit) return false;
    if (this.count >= this.capacity) this.grow();
    const o = this.count++ * GI_LIGHT.WORDS;
    this.put(o + GI_LIGHT.POSITION, px);
    this.put(o + GI_LIGHT.POSITION + 1, py);
    this.put(o + GI_LIGHT.POSITION + 2, pz);
    this.put(o + GI_LIGHT.RANGE, range);
    this.put(o + GI_LIGHT.DIRECTION, dx);
    this.put(o + GI_LIGHT.DIRECTION + 1, dy);
    this.put(o + GI_LIGHT.DIRECTION + 2, dz);
    this.putU(o + GI_LIGHT.KIND, kind);
    this.put(o + GI_LIGHT.COLOR, r);
    this.put(o + GI_LIGHT.COLOR + 1, g);
    this.put(o + GI_LIGHT.COLOR + 2, b);
    this.put(o + GI_LIGHT.COS_OUTER, cosOuter);
    this.put(o + GI_LIGHT.COS_INNER, cosInner);
    this.putU(o + GI_LIGHT.FLAGS, shadows ? GI_LIGHT_FLAGS.SHADOWS : 0);
    this.put(o + GI_LIGHT.SOURCE, 0);
    this.put(o + GI_LIGHT.COOKIE + 7, 0); // no cookie until `cookie` gives one (its kind, r1.w)
    return true;
  }

  /** Give light `index` (this frame's) the cookie row at `rows[at…at + COOKIE_ROW_FLOATS)` (ADR 0785 §2.4, T23). */
  cookie(index: number, rows: ArrayLike<number>, at: number): void {
    if (index < 0 || index >= this.count) return;
    const o = index * GI_LIGHT.WORDS + GI_LIGHT.COOKIE;
    for (let k = 0; k < COOKIE_ROW_FLOATS; k++) this.put(o + k, rows[at + k]!);
  }

  /** End the frame's lights: `version` moves when any row or the count changed. */
  end(): void {
    if (this.changed || this.count !== this.previousCount) this.version++;
  }

  private put(at: number, v: number): void {
    const f = Math.fround(v);
    if (this.f32[at] !== f) {
      this.f32[at] = f;
      this.changed = true;
    }
  }

  private putU(at: number, v: number): void {
    if (this.u32[at] !== v >>> 0) {
      this.u32[at] = v >>> 0;
      this.changed = true;
    }
  }

  private grow(): void {
    const f = new Float32Array(Math.min(this.limit, this.capacity * 2) * GI_LIGHT.WORDS);
    f.set(this.f32);
    this.capacity = f.length / GI_LIGHT.WORDS;
    this.f32 = f;
    this.u32 = new Uint32Array(f.buffer);
  }
}
