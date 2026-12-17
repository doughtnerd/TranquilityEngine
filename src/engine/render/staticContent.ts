/**
 * What shown static blocks (ADR 0786 §1.6, T14) put into the World's renderer-neutral tables besides their draws: the
 * rows the global distance field holds (0784 §2, `babylon/distanceFieldFeed.ts`) and the lights the many-lights table
 * holds (0783, `babylon/lighting.ts` feeds them to `manyLightsFeed.ts`). The apply half (`babylon/staticBlocks.ts`)
 * publishes a block here while it is shown and takes it back when it is hidden or removed; readers compare `version`
 * and read the blocks. Positions are kept relative to each block's cell origin (world space, doubles), so a reader
 * places them in render space (`world − O`) itself and a rebase changes nothing here. Renderer-neutral. Internal: not
 * public API.
 *
 * A static light (the cell's `statics` entry of type `engine.Light`, `scene/partition/cellSections.ts`) is described
 * once, when its block is shown (`staticLightOf`): its linear colour times its intensity in the shader's scale (as the
 * lighting rig makes a Light's, `lighting.ts`'s `intensityOf`), its offset from the cell's origin and its direction.
 * Point and spot lights only: the many-lights table holds those (directional, ambient and area lights in a cell are
 * counted as skipped by the apply half).
 */
import { DRAW_ROW } from "../scene/partition/cellFile";
import type { LightUnit } from "./components";
import { effectiveLightUnit, lightIntensityScale } from "./exposure";

/** A static point or spot light, relative to its block's origin. */
export interface StaticLight {
  readonly type: "point" | "spot";
  /** From the cell's origin, metres. */
  readonly offset: readonly [number, number, number];
  /** Unit, world axes (a spot's +Z). */
  readonly direction: readonly [number, number, number];
  /** Linear colour times intensity in the shader's scale. */
  readonly color: readonly [number, number, number];
  /** Metres; 0: no limit. */
  readonly range: number;
  readonly spotAngle: number;
  readonly spotSoftness: number;
  readonly sourceRadius: number;
}

/** A shown block's part of the tables. */
export interface StaticContentBlock {
  /** The cell's origin, world space, doubles. */
  readonly origin: readonly [number, number, number];
  /** The block's draw rows (`DRAW_ROW`, f32 view; its own copy). */
  readonly floats: Float32Array;
  /** Rows in the distance field, and each one's mesh reference (`model.glb#mesh`, `builtin:cube`). */
  readonly fieldRows: readonly number[];
  readonly fieldMeshes: readonly string[];
  readonly lights: readonly StaticLight[];
}

/** One World's shown static content. */
export class StaticContent {
  /** Bumped by every change: readers re-read the blocks when it differs from the one they read. */
  version = 0;
  readonly blocks: StaticContentBlock[] = [];

  add(block: StaticContentBlock): void {
    if (this.blocks.includes(block)) return;
    this.blocks.push(block);
    this.version++;
  }

  remove(block: StaticContentBlock): void {
    const i = this.blocks.indexOf(block);
    if (i < 0) return;
    this.blocks.splice(i, 1);
    this.version++;
  }
}

const contents = new WeakMap<object, StaticContent>();

/** World `world`'s static content (made on first use). */
export function staticContent(world: object): StaticContent {
  let c = contents.get(world);
  if (!c) contents.set(world, (c = new StaticContent()));
  return c;
}

/**
 * Row `row`'s model-to-render matrix as doubles (column-major 4 × 4 into `out`): its offset from the cell's origin plus
 * `origin − renderOrigin`, summed in doubles (as `staticRowMatrix`, for readers that keep f64 matrices).
 */
export function staticRowMatrix64(floats: Float32Array, row: number, origin: ArrayLike<number>, renderOrigin: ArrayLike<number>, out: Float64Array): Float64Array {
  const at = row * DRAW_ROW.WORDS + DRAW_ROW.MATRIX;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[c * 4 + r] = floats[at + r * 4 + c]!;
    out[12 + r] = floats[at + r * 4 + 3]! + (origin[r]! - renderOrigin[r]!);
    out[3 + r * 4] = 0;
  }
  out[15] = 1;
  return out;
}

type Data = Readonly<Record<string, unknown>>;
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** A scene-format colour (`[r, g, b, a]`, `{ r, g, b }` or `#rrggbb`) as sRGB 0–1; white when unreadable. */
function colorOf(v: unknown): [number, number, number] {
  if (Array.isArray(v)) return [num(v[0], 1), num(v[1], 1), num(v[2], 1)];
  if (v && typeof v === "object") {
    const o = v as Data;
    return [num(o.r, 1), num(o.g, 1), num(o.b, 1)];
  }
  if (typeof v === "string" && /^#[0-9a-f]{6}/i.test(v)) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) as [number, number, number];
  return [1, 1, 1];
}

/** Babylon's `toLinearSpace` (the rig's: `Color3.toLinearSpaceToRef`, a 2.2 power). */
const linear = (c: number): number => Math.pow(Math.max(0, c), 2.2);

/**
 * A cell's light entry (its component data and its row-major 3 × 4 matrix from the cell's origin) as a static light,
 * or null when it isn't a point or spot light, or is turned off.
 */
export function staticLightOf(data: Data, matrix: readonly number[]): StaticLight | null {
  const type = data.type;
  if (type !== "point" && type !== "spot") return null;
  if (data.enabled === false) return null;
  const unit = (typeof data.unit === "string" ? data.unit : "legacy") as LightUnit;
  const k = Math.max(0, num(data.intensity, 1)) * lightIntensityScale(type, effectiveLightUnit(type, unit));
  const c = colorOf(data.color);
  // +Z of the node (column 2 of the row-major rows), normalised; a node scaled to nothing along it looks down +Z.
  const zx = num(matrix[2], 0), zy = num(matrix[6], 0), zz = num(matrix[10], 1);
  const len = Math.sqrt(zx * zx + zy * zy + zz * zz);
  const direction: [number, number, number] = len > 1e-12 ? [zx / len, zy / len, zz / len] : [0, 0, 1];
  return {
    type,
    offset: [num(matrix[3], 0), num(matrix[7], 0), num(matrix[11], 0)],
    direction,
    color: [linear(c[0]) * k, linear(c[1]) * k, linear(c[2]) * k],
    range: Math.max(0, num(data.range, 10)),
    spotAngle: num(data.spotAngle, 30),
    spotSoftness: num(data.spotSoftness, 0.2),
    sourceRadius: Math.max(0, num(data.sourceRadius, 0)),
  };
}
