// Compares two depth images texel by texel (the render core's proof, task P7b, ruling R51: "the same cascade
// contents, within one depth step"). Nothing here knows where the images came from: the seam proof's page reads two
// layers back from the GPU and its runner hands them over.
//
//   depthCompare({ format, width, height, step?, a, b, places? })
//
// - `format`: what the images hold.
//     "depth32float"  a Float32Array (or plain numbers), depths in 0..1
//     "depth16unorm"  a Uint16Array (or plain integers 0..65535); compared as depth / 65535
// - `width`, `height`: both images' size; each holds `width * height` texels, rows from the top.
// - `step`: the largest difference, in depth (0..1), two texels may have and still be equal. Left out: one step of
//   the format (`depthStep`).
// - `places`: how many of the first differing texels are listed (default 8), in row order.
//
// The answer: `{ equal, format, width, height, step, texels, different, largest, largestAt, first }`, where
// `different` counts the texels further apart than `step` (a texel that is not a number in either image counts),
// `largest` is the largest difference found anywhere (in depth), `largestAt` its `{ x, y, a, b }`, and `first` the
// first `places` differing texels as `{ x, y, a, b, difference }`. Wrong input (a size that does not match, an
// unknown format, a step that is not a number) throws: a comparison that could not be made is not "equal".

/**
 * One depth step of a format: the smallest difference the format can hold everywhere in 0..1. For `depth32float`
 * it is 2^-24, the spacing of 32-bit floats between 0.5 and 1, the widest in the range.
 */
export function depthStep(format) {
  if (format === "depth32float") return 2 ** -24;
  if (format === "depth16unorm") return 1 / 65535;
  throw new Error(`depthCompare: unknown depth format "${format}"`);
}

export function depthCompare({ format, width, height, step, a, b, places = 8 }) {
  const scale = format === "depth16unorm" ? 1 / 65535 : 1;
  const allowed = step === undefined ? depthStep(format) : step;
  depthStep(format); // throws for a format this does not know
  if (!(typeof allowed === "number" && allowed >= 0)) throw new Error(`depthCompare: the step must be a number of 0 or more, not ${step}`);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error(`depthCompare: the size must be whole and positive, not ${width} x ${height}`);
  const texels = width * height;
  if (a?.length !== texels || b?.length !== texels) throw new Error(`depthCompare: ${width} x ${height} is ${texels} texels; the images hold ${a?.length} and ${b?.length}`);
  let different = 0;
  let largest = 0;
  let largestAt = null;
  const first = [];
  for (let i = 0; i < texels; i++) {
    const da = a[i] * scale;
    const db = b[i] * scale;
    const difference = Math.abs(da - db);
    const comparable = !Number.isNaN(difference);
    if (comparable && difference > largest) {
      largest = difference;
      largestAt = { x: i % width, y: Math.floor(i / width), a: da, b: db };
    }
    if (!comparable || difference > allowed) {
      different++;
      if (first.length < places) first.push({ x: i % width, y: Math.floor(i / width), a: da, b: db, difference });
    }
  }
  return { equal: different === 0, format, width, height, step: allowed, texels, different, largest, largestAt, first };
}

/** A verdict in one line, for a log. */
export function describeDepthCompare(verdict) {
  const steps = verdict.step > 0 ? ` (${(verdict.largest / verdict.step).toFixed(2)} steps)` : "";
  const head = `${verdict.width} x ${verdict.height} ${verdict.format}, ${verdict.texels} texels, step ${verdict.step.toExponential(3)}`;
  if (verdict.equal) return `${head}: equal; largest difference ${verdict.largest.toExponential(3)}${steps}`;
  const places = verdict.first.map((place) => `(${place.x}, ${place.y}): ${place.a} and ${place.b}`).join("; ");
  return `${head}: ${verdict.different} texels differ; largest difference ${verdict.largest.toExponential(3)}${steps}; first at ${places}`;
}
