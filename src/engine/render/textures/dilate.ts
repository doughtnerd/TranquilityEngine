/**
 * Colour dilation into transparent texels (ADR 0766 §1), renderer-neutral: Unity's "Alpha Is Transparency", the
 * padding Unreal's and Substance's exporters give a texture's empty texels.
 *
 * A texel with no alpha still has a colour, and filtering reads it: bilinear filtering blends it into the edge of the
 * texels beside it, and every mip level averages it in. Exporters leave whatever was under the alpha there (often white,
 * or black where a canvas stored the image premultiplied), so an alpha-tested or blended surface gets a pale or dark
 * fringe that widens with distance. Dilation gives each transparent texel the colour of the nearest texels that aren't
 * transparent, ring by ring outwards from them (each texel of a ring takes the average of its filled neighbours, of the
 * eight around it), so what filtering blends in is the edge's own colour. Alpha is left as it was.
 *
 * Not public API (ADR 0010).
 */

/** The alpha byte under which a texel counts as transparent: 1/16, which also takes in lossy compression's near-zero noise. */
export const TRANSPARENT_BELOW = 16;

/**
 * Gives every texel of an RGBA8 image (`data`, `width` × `height`, straight alpha) whose alpha is under `below` the
 * colour of its nearest texels at or over it, in place. An image with no such texels, or with no transparent ones, is
 * left as it is.
 */
export function dilateTransparent(width: number, height: number, data: Uint8Array, below = TRANSPARENT_BELOW): void {
  const n = width * height;
  if (data.length < n * 4) throw new Error(`dilateTransparent: ${width}×${height} needs ${n * 4} bytes, got ${data.length}`);
  // 0: transparent, not reached yet; 1: has its colour (a source, or an earlier ring); 2: in the ring being filled.
  const state = new Uint8Array(n);
  let sources = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] >= below) (state[i] = 1), sources++;
  if (sources === 0 || sources === n) return;

  // The first ring: transparent texels beside a source.
  let ring: number[] = [];
  for (let i = 0; i < n; i++) {
    if (state[i] !== 0) continue;
    if (touchesFilled(i % width, (i / width) | 0, width, height, state)) {
      state[i] = 2;
      ring.push(i);
    }
  }
  while (ring.length) {
    // Colour the ring from what was filled before it (state 1), then mark it filled.
    const colours = new Uint8Array(ring.length * 3);
    for (let k = 0; k < ring.length; k++) {
      const i = ring[k];
      const x = i % width, y = (i / width) | 0;
      let r = 0, g = 0, b = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue;
          const j = ny * width + nx;
          if (state[j] !== 1) continue;
          r += data[j * 4];
          g += data[j * 4 + 1];
          b += data[j * 4 + 2];
          count++;
        }
      }
      colours[k * 3] = Math.round(r / count);
      colours[k * 3 + 1] = Math.round(g / count);
      colours[k * 3 + 2] = Math.round(b / count);
    }
    const next: number[] = [];
    for (let k = 0; k < ring.length; k++) {
      const i = ring[k];
      data[i * 4] = colours[k * 3];
      data[i * 4 + 1] = colours[k * 3 + 1];
      data[i * 4 + 2] = colours[k * 3 + 2];
      state[i] = 1;
    }
    // The next ring: unreached texels beside this one.
    for (let k = 0; k < ring.length; k++) {
      const i = ring[k];
      const x = i % width, y = (i / width) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = ny * width + nx;
          if (state[j] === 0) {
            state[j] = 2;
            next.push(j);
          }
        }
      }
    }
    ring = next;
  }
}

/** Whether a texel has a filled neighbour (state 1) among the eight around it. */
function touchesFilled(x: number, y: number, width: number, height: number, state: Uint8Array): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue;
      if (state[ny * width + nx] === 1) return true;
    }
  }
  return false;
}
