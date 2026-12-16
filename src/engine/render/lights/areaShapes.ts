/**
 * Area light shapes (ADR 0785 §3), renderer-neutral: rectangles (as ADR 0688 ships them), discs and tubes, shaded with
 * linearly transformed cosines. The KSL functions (names in `AREA_SHAPE_KSL`) run in the forward material's
 * `areaLighting` point and in 0783's shade pass; these JavaScript mirrors are tested against numeric integration of GGX
 * and Lambert over each shape. `samplePoint` is 0783's sampler's way to pick a point on a shape.
 *
 * **Shapes**, sized by the Light's `width` and `height` (metres), in the light node's local space:
 * - `rectangle`: `width` along X, `height` along Y, emitting toward +Z (one-sided).
 * - `disc`: an ellipse with axes `width` (X) and `height` (Y), emitting toward +Z (one-sided).
 * - `tube`: a capsule along X, `width` long and `height` in diameter, emitting all round.
 *
 * **The LTC frame.** As Heitz's code: the shading point is the origin, its normal +Z, the view direction in the XZ
 * plane; `minv` is the inverse LTC matrix for the pixel's roughness and view angle (9 numbers, row by row, from the
 * LTC1 table, `areaLightTables.ts`). The integrals return the form factor of the transformed shape against the clamped
 * cosine (0–1, before the Fresnel and magnitude terms of LTC2).
 *
 * References: Heitz, Dupuy, Hill, Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines",
 * SIGGRAPH 2016; Heitz, Hill, "Real-Time Line- and Disk-Light Shading with Linearly Transformed Cosines", SIGGRAPH 2017
 * course; Shirley, Chiu, "A Low Distortion Map Between Disk and Square", JGT 1997 (disc samples). Godot 4 (MIT)
 * `shaders/area_lights_inc.glsl:261-392` for the rectangle's evaluation it ports.
 */

/** `Light.areaShape` (ADR 0785 §3.1). */
export type AreaShape = "rectangle" | "disc" | "tube";
export const AREA_SHAPES: readonly AreaShape[] = ["rectangle", "disc", "tube"];

/**
 * The per-light uniform value of each shape (ADR 0785 §3.2): the material branches on it at run time, so shapes need no
 * define and no shader variant.
 */
export const AREA_SHAPE_IDS: Readonly<Record<AreaShape, number>> = Object.freeze({ rectangle: 0, disc: 1, tube: 2 });

/** The KSL functions of the shapes (ADR 0785 §3.2). */
export const AREA_SHAPE_KSL = Object.freeze({
  /** `KF mycoLtcDisc(KM3 minv, KV3 center, KV3 axisX, KV3 axisY)`: a disc's form factor in the LTC frame (axes are half-axes). */
  disc: "mycoLtcDisc",
  /** `KF mycoLtcLine(KM3 minv, KV3 p0, KV3 p1)`: a segment's integral in the LTC frame (Heitz and Hill 2017, closed form). */
  line: "mycoLtcLine",
  /** `KF mycoLtcTube(KM3 minv, KV3 p0, KV3 p1, KF radius, KV3 view)`: the line × projected diameter, plus cap discs when wide. */
  tube: "mycoLtcTube",
  /** `KF mycoSphereFormFactor(KV3 f)`: the horizon-clipped sphere-cap form factor of a vector form factor `f`. */
  sphereFormFactor: "mycoSphereFormFactor",
  /** `KV3 mycoAreaShapeLight(KF shape, …)`: the `areaLighting` point's entry, branching on `AREA_SHAPE_IDS`. */
  evaluate: "mycoAreaShapeLight",
} as const);

/** A shape in some space: its centre, its unit axes, and its half-sizes along them (ADR 0785 §3.1). */
export interface AreaLightGeometry {
  readonly shape: AreaShape;
  readonly center: readonly [number, number, number];
  /** Unit X axis (the rectangle's width, the disc's first axis, the tube's length). */
  readonly axisX: readonly [number, number, number];
  /** Unit Y axis. The emitting side of a rectangle or disc is `axisX × axisY`'s side (+Z locally). */
  readonly axisY: readonly [number, number, number];
  /** Half the width (tube: half the length). */
  readonly halfWidth: number;
  /** Half the height (tube: the radius). */
  readonly halfHeight: number;
}

/**
 * The shape's LTC integral (ADR 0785 §3.2), the JavaScript mirror of the KSL: `geometry` in the LTC frame (the shading
 * point at the origin, its normal +Z), `minv` the inverse LTC matrix (9 numbers, row by row; the identity gives the
 * Lambert form factor). Rectangles go through the polygon integral, discs through Heitz and Hill's disk method, tubes
 * through the line integral times the projected diameter, with cap discs where the tube is wider than a tenth of its
 * length. Returns 0–1.
 */
export function ltcIntegrate(geometry: AreaLightGeometry, minv: ArrayLike<number>): number {
  throw new Error("ltcIntegrate: not built (ADR 0785 T4)");
}

/** The shape's emitting area in square metres (`width`, `height` as the Light's): power for the fog's point stand-in (§3.2). */
export function areaShapeArea(shape: AreaShape, width: number, height: number): number {
  throw new Error("areaShapeArea: not built (ADR 0785 T4)");
}

/**
 * A point on the shape for 0783's sampler (ADR 0785 §3.3), from two uniform numbers `u1`, `u2` in [0, 1): rectangle
 * uniformly, disc by Shirley and Chiu's concentric map, tube as a point on the segment and an angle on its circle.
 * `geometry` in world space. Writes the point to `out[0..2]` and the emitter's unit normal there to `out[3..5]`, and
 * returns the density per unit area (1 / area).
 */
export function samplePoint(geometry: AreaLightGeometry, u1: number, u2: number, out: Float32Array | number[]): number {
  throw new Error("samplePoint: not built (ADR 0785 T4)");
}

/**
 * The cell of 0783's 2 × 2 visibility bitmask a sample falls in (ADR 0785 §3.3), 0–3: a rectangle's and disc's
 * quadrants (bit 0: +X half, bit 1: +Y half), a tube's four lengthwise quarters (from −X to +X).
 */
export function sampleCell(shape: AreaShape, u1: number, u2: number): number {
  throw new Error("sampleCell: not built (ADR 0785 T4)");
}
