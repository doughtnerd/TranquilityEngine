// The scene reference's judgement (task H6, ruling R107): a captured shadow layer against the depth the scene says
// each texel must hold (reference/rays.mjs `castMap`). The rule:
//
// - a depth map's texel (a cascade, a plain map, a spot map) is equal when within `DEPTH_TOLERANCE` (2^-16) of the
//   reference: a few hundred depth32float steps near 1, which single-precision vertex arithmetic stays inside, and a
//   fiftieth of a cascade's depth bias (1.5 × 0.0005), so a wrong bias, projection or caster is a texel off;
// - a point face's texel (red, a half float) is equal when within one half-float step at the reference's value (the
//   reference is rounded to half float first: rays.mjs `toHalf`);
// - **silhouettes, one texel**: a texel whose 3 × 3 neighbourhood in the reference holds more than one caster (or a
//   caster and the clear) is equal when its value matches the reference at any texel of that neighbourhood, so an edge
//   that falls a texel either way is not a texel off; anywhere else the texel must match its own reference.
//
// A texel off beyond that is counted, by the caster the reference puts there (`clear` where the reference has none).

/** The depth maps' tolerance: 2^-16. */
export const DEPTH_TOLERANCE = 2 ** -16;

/** The tolerance at a reference value for a map's encoding. */
export function toleranceAt(encoding, value) {
  if (encoding !== "point") return DEPTH_TOLERANCE;
  return 2 ** (Math.max(Math.floor(Math.log2(Math.max(Math.abs(value), 2 ** -14))), -14) - 10);
}

/**
 * `captured` (Float32Array or any array of `width × height` values, rows as stored) against `reference` (`{ depth, id }`
 * from `castMap`) under `encoding`'s tolerance: `{ texels, off, silhouette, acceptedAtSilhouette, largest, offBy,
 * missing, extra, verdict, mirroredOff }`. `off`: texels off beyond the silhouette tolerance; `silhouette`: texels not
 * equal to their own reference that sit at a silhouette; `acceptedAtSilhouette`: of those, the ones equal to a
 * neighbour's reference (the one-texel tolerance); `largest`: the largest
 * difference at a texel off; `offBy`: texels off by the reference's caster name (`names[id]`, `clear` for none);
 * `missing`: texels off where the capture holds the clear (1) and the reference a caster; `extra`: the reverse;
 * `verdict`: "equal to the scene" or "<n> texel(s) off"; `mirroredOff`: the texels off with the reference's rows
 * reversed (a check of the row order, said in the report when it is lower).
 */
export function judgeLayer(captured, reference, width, height, encoding, names = []) {
  const { depth, id } = reference;
  if (captured.length !== width * height || depth.length !== width * height) throw new Error(`a ${width}x${height} layer needs ${width * height} values: the capture has ${captured.length}, the reference ${depth.length}`);
  const count = (flip) => {
    const out = { off: 0, silhouette: 0, acceptedAtSilhouette: 0, largest: 0, offBy: {}, missing: 0, extra: 0 };
    const at = (x, y) => (flip ? height - 1 - y : y) * width + x;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const c = captured[y * width + x];
        const k = at(x, y);
        const r = depth[k];
        if (Math.abs(c - r) <= toleranceAt(encoding, r)) continue;
        let edge = false, near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
            const kk = at(xx, yy);
            if (id[kk] !== id[k]) edge = true;
          }
        }
        if (edge) {
          out.silhouette++;
          for (let dy = -1; dy <= 1 && !near; dy++) {
            for (let dx = -1; dx <= 1 && !near; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
              const rr = depth[at(xx, yy)];
              if (Math.abs(c - rr) <= toleranceAt(encoding, rr)) near = true;
            }
          }
          if (near) {
            out.acceptedAtSilhouette++;
            continue;
          }
        }
        out.off++;
        out.largest = Math.max(out.largest, Math.abs(c - r));
        const name = id[k] < 0 ? "clear" : (names[id[k]] ?? `caster ${id[k]}`);
        out.offBy[name] = (out.offBy[name] ?? 0) + 1;
        if (c === 1 && id[k] >= 0) out.missing++;
        if (id[k] < 0 && c !== 1) out.extra++;
      }
    }
    return out;
  };
  const straight = count(false);
  const mirrored = count(true);
  return { texels: width * height, ...straight, verdict: straight.off === 0 ? "equal to the scene" : `${straight.off} texel(s) off`, mirroredOff: mirrored.off };
}
