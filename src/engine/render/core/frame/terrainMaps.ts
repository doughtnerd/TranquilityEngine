/**
 * @internal The texels of a terrain's maps as the core's terrain kind reads them (task D17a;
 * `native/render/shaders/kinds/terrain_records.wgsl` and `terrain_surface.wgsl`): pure functions over plain arrays,
 * used by `terrainRows.ts`.
 *
 * **The height map** is RGBA8, a texel a sample, row `z` after row `z - 1`: red the sample's high byte and green its
 * low byte (the layout's `Terrain.height`), and in blue and alpha **the surface's normal at that sample**, x and z, the
 * y rebuilt by the reader (`(byte - 128) / 127`, so 128 is exactly 0 and a flat terrain's normal exactly up). The
 * normal is of the finest heights, by central differences (one-sided at the terrain's edge), in the terrain's own
 * space; the core filters it a pixel, so the shading of a hillside is one answer whatever patch level is drawn
 * (Unreal's landscape keeps its normal in its heightmap the same way). Babylon's path takes the normal a vertex, from
 * heights one vertex step of the patch's own level apart, which changes with the level (ruling R107).
 *
 * **A layer's texels** in the two layer arrays: the albedo array's are the layer's colour image with its height mask's
 * red in alpha (white and 128 where it has none: the tint shows, half height everywhere), the normal array's its
 * normal map (flat where it has none), as `babylon/terrain/terrainDrawing.ts` composes them.
 */

/** The largest 16-bit height sample. */
const HEIGHT_MAX = 65535;

/**
 * Rows `z0` to `z1` of the height map of `samples`² 16-bit `heights` into `out` (`samples`² × 4 bytes), for a terrain
 * `sizeX` × `sizeZ` metres whose samples span `height` metres. The normals of the rows beside the changed ones are
 * theirs to change too, so the rows written are `z0 - 1` to `z1 + 1`, which the function returns (clamped).
 */
export function encodeHeightMap(samples: number, heights: ArrayLike<number>, sizeX: number, sizeZ: number, height: number, out: Uint8Array, z0 = 0, z1 = samples - 1): readonly [first: number, last: number] {
  const n = samples, last = n - 1;
  const first = Math.max(0, z0 - 1), end = Math.min(last, z1 + 1);
  if (n < 2) {
    if (n === 1) writeTexel(out, 0, heights[0]!, 0, 0);
    return [0, Math.max(0, last)];
  }
  // metres a height unit, and metres a sample step along each axis
  const up = height / HEIGHT_MAX, stepX = sizeX / last, stepZ = sizeZ / last;
  for (let z = first; z <= end; z++) {
    const zb = z > 0 ? z - 1 : z, za = z < last ? z + 1 : z;
    for (let x = 0; x < n; x++) {
      const xb = x > 0 ? x - 1 : x, xa = x < last ? x + 1 : x;
      const dx = ((heights[z * n + xa]! - heights[z * n + xb]!) * up) / ((xa - xb) * stepX);
      const dz = ((heights[za * n + x]! - heights[zb * n + x]!) * up) / ((za - zb) * stepZ);
      // the surface y = h(x, z): its normal is (-dh/dx, 1, -dh/dz), normalised
      const l = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      writeTexel(out, (z * n + x) * 4, heights[z * n + x]!, -dx * l, -dz * l);
    }
  }
  return [first, end];
}

function writeTexel(out: Uint8Array, at: number, sample: number, nx: number, nz: number): void {
  out[at] = sample >> 8;
  out[at + 1] = sample & 0xff;
  out[at + 2] = Math.round(nx * 127) + 128;
  out[at + 3] = Math.round(nz * 127) + 128;
}

/**
 * One layer of the albedo array into `out` (`texels` × 4 bytes): `albedo`'s colour (RGBA8 texels; null: white) with
 * `mask`'s red in alpha (null: 128).
 */
export function albedoLayer(texels: number, albedo: ArrayLike<number> | null, mask: ArrayLike<number> | null, out: Uint8Array): void {
  for (let t = 0, k = 0; t < texels; t++, k += 4) {
    out[k] = albedo ? albedo[k]! : 255;
    out[k + 1] = albedo ? albedo[k + 1]! : 255;
    out[k + 2] = albedo ? albedo[k + 2]! : 255;
    out[k + 3] = mask ? mask[k]! : 128;
  }
}

/** One layer of the normal array into `out` (`texels` × 4 bytes): `normal`'s texels (null: flat, straight up). */
export function normalLayer(texels: number, normal: ArrayLike<number> | null, out: Uint8Array): void {
  for (let t = 0, k = 0; t < texels; t++, k += 4) {
    out[k] = normal ? normal[k]! : 128;
    out[k + 1] = normal ? normal[k + 1]! : 128;
    out[k + 2] = normal ? normal[k + 2]! : 255;
    out[k + 3] = 255;
  }
}
