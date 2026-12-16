// ADR 0785 §3.1: an area light's shapes and their emitting areas, with no shader code, so light-unit maths
// (`render/exposure.ts`) can read them without depending on the LTC shading module (`areaShapes.ts`), which re-exports them.

/** `Light.areaShape` (ADR 0785 §3.1). */
export type AreaShape = "rectangle" | "disc" | "tube";
export const AREA_SHAPES: readonly AreaShape[] = ["rectangle", "disc", "tube"];

/**
 * The shape's emitting area in square metres (`width`, `height` as the Light's): a rectangle's sides, a disc's two axes,
 * a tube's length and diameter (its side and both flat ends). Lumens spread over it (`exposure.ts`) and the fog's point
 * stand-in (§3.2) use it.
 */
export function areaShapeArea(shape: AreaShape, width: number, height: number): number {
  switch (shape) {
    case "rectangle":
      return width * height;
    case "disc":
      return (Math.PI * width * height) / 4;
    case "tube": {
      const r = height / 2;
      return 2 * Math.PI * r * width + 2 * Math.PI * r * r;
    }
  }
}
