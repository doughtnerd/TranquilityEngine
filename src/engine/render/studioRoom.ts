/**
 * The studio room a World without an Environment map is lit by (ADR 0043, 0075), as radiance by direction: a grey
 * room, brighter overhead, with a few soft box lights. The Babylon backend makes its prefiltered cube from it
 * (`babylon/studioEnvironment.ts`); the lightmap bake uses it as the sky of a scene without an environment map
 * (ADR 0690 §3). Pure.
 */

/** Linear radiance at a direction (x, y, z unit vector, +Y up): the room's walls, ceiling glow and soft boxes. */
export function studioRadiance(x: number, y: number, z: number): [number, number, number] {
  const up = Math.max(0, y);
  let v = 0.18 + 0.32 * up * up + 0.06 * Math.max(0, -y); // walls, a brighter ceiling, a faint floor bounce
  // Soft boxes: a key light above-front-right, a fill to the left and a rim behind.
  for (const [bx, by, bz, power, width] of BOXES) {
    const len = Math.hypot(bx, by, bz);
    const d = 1 - (x * bx + y * by + z * bz) / len; // 0 at the box's centre
    v += power * Math.exp(-d / width);
  }
  return [v, v, v * 0.97];
}

const BOXES: readonly (readonly [number, number, number, number, number])[] = [
  [0.5, 0.75, 0.43, 6, 0.08],
  [-0.8, 0.35, 0.5, 2.5, 0.12],
  [0.1, 0.5, -0.86, 3, 0.1],
];
