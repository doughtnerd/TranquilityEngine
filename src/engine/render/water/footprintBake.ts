/**
 * Footprint images (ADR 0665): a hull's underside projected straight down onto a Y-up plane, as the grayscale image a
 * `WaterWake` presses into the water. White is the deepest point below the waterline, black is open water; an artist
 * may paint over it. The editor's "Bake footprint" action writes it; at run time only the image is read.
 *
 * The image is top-down in the node's frame without its yaw: its top row is the node's forward (+Z) end, its left
 * column the node's −X side; `offsetX`, `offsetZ`, `sizeX` and `sizeZ` say where it lies under the node. Pure maths, no
 * World or renderer.
 */

/** One mesh to bake: its positions (xyz per vertex) and triangles, and the matrix taking them into the node's frame. */
export interface FootprintMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Column-major 4 × 4: mesh space to the node's frame (x across, y up, z along its forward, origin at the node). */
  readonly matrix: ArrayLike<number>;
}

/** A baked footprint image and where it lies under its node. */
export interface FootprintImage {
  readonly width: number;
  readonly height: number;
  /** 0–1 per pixel, row by row from the top (the forward end): how far below the waterline the underside is, over `depth`. */
  readonly pixels: Float32Array;
  /** The image's centre in the node's frame (m) and its size across (x) and along (z). */
  readonly offsetX: number;
  readonly offsetZ: number;
  readonly sizeX: number;
  readonly sizeZ: number;
  /** How far the deepest point is below the waterline (m): white. A `WaterWake`'s draft defaults to it. */
  readonly depth: number;
}

export interface FootprintBakeOptions {
  /** The waterline's height in the node's frame (m); 0 by default (the node's origin). */
  readonly waterline?: number;
  /** Pixels along the image's longer side; 128 by default. */
  readonly resolution?: number;
  /** Open water left around the hull (m), so feathering has room; 0.5 by default. */
  readonly margin?: number;
}

/** Grid points this little outside a triangle (barycentric weight) still count as in it, so shared edges leave no gaps. */
const EDGE = 1e-6;

/**
 * Projects `meshes` straight down: per pixel, the lowest surface over it (the underside, so a deck or an open interior
 * isn't counted) and how far it is below the waterline. Null when nothing reaches below the waterline.
 */
export function bakeFootprintImage(meshes: readonly FootprintMesh[], options: FootprintBakeOptions = {}): FootprintImage | null {
  const waterline = options.waterline ?? 0, resolution = Math.max(8, Math.round(options.resolution ?? 128)), margin = Math.max(0, options.margin ?? 0.5);
  // The triangles in the node's frame, and the bounds of those reaching below the waterline.
  const tris: number[] = [];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions, m = mesh.matrix, idx = mesh.indices;
    const at = (v: number): [number, number, number] => {
      const x = p[v * 3]!, y = p[v * 3 + 1]!, z = p[v * 3 + 2]!;
      return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
    };
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = at(idx[t]!), b = at(idx[t + 1]!), c = at(idx[t + 2]!);
      if (Math.min(a[1], b[1], c[1]) >= waterline) continue; // wholly above the water: presses nothing
      tris.push(...a, ...b, ...c);
      x0 = Math.min(x0, a[0], b[0], c[0]);
      x1 = Math.max(x1, a[0], b[0], c[0]);
      z0 = Math.min(z0, a[2], b[2], c[2]);
      z1 = Math.max(z1, a[2], b[2], c[2]);
    }
  }
  if (!(x1 > x0) || !(z1 > z0)) return null;
  const sizeX = x1 - x0 + 2 * margin, sizeZ = z1 - z0 + 2 * margin;
  const long = Math.max(sizeX, sizeZ);
  const width = Math.max(1, Math.round((resolution * sizeX) / long)), height = Math.max(1, Math.round((resolution * sizeZ) / long));
  const left = x0 - margin, front = z1 + margin; // the image's left edge (−X) and top edge (the forward end)
  // Pixel coordinates: column from x, row from z (row 0 at the forward end), pixel centres at integers.
  const px = (x: number) => ((x - left) / sizeX) * width - 0.5;
  const py = (z: number) => ((front - z) / sizeZ) * height - 0.5;

  const bottom = new Float64Array(width * height).fill(Infinity);
  for (let t = 0; t < tris.length; t += 9) {
    const ax = px(tris[t]!), ay = tris[t + 1]!, az = py(tris[t + 2]!);
    const bx = px(tris[t + 3]!), by = tris[t + 4]!, bz = py(tris[t + 5]!);
    const cx = px(tris[t + 6]!), cy = tris[t + 7]!, cz = py(tris[t + 8]!);
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-12) continue; // edge-on: no shadow on the plane
    const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - EDGE)), i1 = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) + EDGE));
    const j0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - EDGE)), j1 = Math.min(height - 1, Math.floor(Math.max(az, bz, cz) + EDGE));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const wa = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) / det;
        const wb = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) / det;
        const wc = 1 - wa - wb;
        if (wa < -EDGE || wb < -EDGE || wc < -EDGE) continue;
        const y = wa * ay + wb * by + wc * cy;
        const k = j * width + i;
        if (y < bottom[k]!) bottom[k] = y;
      }
    }
  }
  let depth = 0;
  for (const b of bottom) if (b < waterline) depth = Math.max(depth, waterline - b);
  if (!(depth > 0)) return null;
  const pixels = new Float32Array(width * height);
  for (let k = 0; k < pixels.length; k++) pixels[k] = bottom[k]! < waterline ? (waterline - bottom[k]!) / depth : 0;
  return { width, height, pixels, offsetX: left + sizeX / 2, offsetZ: front - sizeZ / 2, sizeX, sizeZ, depth };
}
