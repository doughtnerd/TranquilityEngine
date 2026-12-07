/**
 * A light probe volume's coefficients as the GPU samples them (ADR 0687 §1): one RGBA16F 3D texture `3·nx × ny × nz`
 * holding the three channel textures side by side along x (red's slab, then green's, then blue's; texel `(c·nx + i, j,
 * k)` holds channel `c`'s `[c0, cx, cy, cz]` of probe `(i, j, k)`). One texture per volume keeps a material's sampler
 * count at one per volume; the shader clamps its coordinate to texel centres inside a slab, so trilinear filtering
 * never mixes two channels.
 */
import type { ProbeGrid } from "./grid";
import { toHalf } from "./halfFloat";
import { SH_FLOATS } from "./sh";

/** The packed texture's width, height and depth in texels. */
export function probeTextureSize(grid: ProbeGrid): [number, number, number] {
  return [grid.counts[0] * 3, grid.counts[1], grid.counts[2]];
}

/** Pack `coeffs` (`SH_FLOATS` per probe) as half floats, RGBA per texel, rows along x (`out` made when left out or too short). */
export function packProbeTexture(grid: ProbeGrid, coeffs: ArrayLike<number>, out?: Uint16Array): Uint16Array {
  const [nx, ny, nz] = grid.counts;
  const length = grid.count * SH_FLOATS;
  const data = out && out.length >= length ? out : new Uint16Array(length);
  const width = nx * 3;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const p = i + nx * (j + ny * k);
        for (let c = 0; c < 3; c++) {
          const texel = (c * nx + i + width * (j + ny * k)) * 4;
          for (let s = 0; s < 4; s++) data[texel + s] = toHalf(coeffs[p * SH_FLOATS + c * 4 + s]!);
        }
      }
  return data;
}
