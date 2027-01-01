// ADR 0783 §10 (T24): the many-lights debug image's colours, run as the JavaScript of the very KSL the kernel compiles
// (what each mode makes of a cell's count, a sample's packed light, the lighting, the history), the text in both shader
// languages, and the kernels' bindings (the debug image and reference mode).
import { describe, expect, it } from "vitest";
import { DEBUG_KERNEL, ML_DEBUG_COLOURS } from "./debug";
import { MAX_HISTORY } from "./denoise";
import { NONE, SAMPLE_PACKED, SAMPLE_SOURCE } from "./layout";
import { REFERENCE_FRAMES, REFERENCE_KERNEL } from "./reference";

type F = (...a: (number | number[])[]) => unknown;
const js = ML_DEBUG_COLOURS.js();
const heat = js.fn("mlDebugHeat") as F as (count: number, most: number, brightness: number) => number[];
const picked = js.fn("mlDebugPicked") as F as (bits: number) => number[];
const source = js.fn("mlDebugSource") as F as (bits: number) => number[];
const tone = js.fn("mlDebugTone") as F as (c: number[], exposure: number) => number[];
const history = js.fn("mlDebugHistory") as F as (frames: number, confidence: number) => number[];
const ratio = js.fn("mlDebugRatio") as F as (r: number) => number[];

/** A sample's packed light word: index, the answering source, blocked. */
const packed = (index: number, src: number, blocked = false) => (index | (src << SAMPLE_PACKED.SOURCE_SHIFT) | (blocked ? SAMPLE_PACKED.BLOCKED : 0)) >>> 0;
const rounded = (c: number[]) => c.map((v) => +v.toFixed(4));

describe("the many-lights debug colours (T24)", () => {
  it("heats a cell's light count from blue (one) to red (the cap), dark for none", () => {
    const one = heat(1, 16, 1), half = heat(8, 16, 1), full = heat(16, 16, 1), over = heat(40, 16, 1);
    expect(one[2]).toBeGreaterThan(one[0]!);
    expect(full[0]).toBeGreaterThan(full[2]!);
    expect(full[0]).toBeGreaterThan(full[1]!);
    expect(half[1]).toBeGreaterThan(half[0]!); // greenish between
    expect(over).toEqual(full); // past the cap reads as the cap
    for (const c of [one, half, full]) expect(c[3]).toBe(0.75);
    expect(rounded(heat(0, 16, 1))).toEqual([0.04, 0.04, 0.07, 0.6]);
    // Brightness scales the hue (the list view's share sampled from the list).
    expect(rounded(heat(16, 16, 0.5))).toEqual(rounded([full[0]! * 0.5, full[1]! * 0.5, full[2]! * 0.5, 0.75]));
  });

  it("hashes the picked light's index to a colour of its own, whatever else the word carries; nothing where none was picked", () => {
    const a = picked(packed(7, SAMPLE_SOURCE.SCREEN));
    expect(picked(packed(7, SAMPLE_SOURCE.UNKNOWN, true))).toEqual(a);
    expect(picked(packed(7 | SAMPLE_PACKED.LISTED, SAMPLE_SOURCE.SCREEN))).toEqual(a);
    const hues = new Set(Array.from({ length: 16 }, (_, i) => rounded(picked(i).slice(0, 3)).join()));
    expect(hues.size).toBeGreaterThan(12);
    expect(a[3]).toBe(0.8);
    expect(picked(NONE)).toEqual([0, 0, 0, 0]);
  });

  it("colours a ray by its answer: red blocked on screen, green clear, blue the map, cyan the field, magenta unknown, grey untraced", () => {
    expect(rounded(source(packed(3, SAMPLE_SOURCE.SCREEN, true)))).toEqual([0.9, 0.15, 0.1]);
    expect(rounded(source(packed(3, SAMPLE_SOURCE.SCREEN)))).toEqual([0.2, 0.8, 0.25]);
    expect(rounded(source(packed(3, SAMPLE_SOURCE.VIRTUAL_MAP, true)))).toEqual([0.2, 0.4, 1]);
    expect(rounded(source(packed(3, SAMPLE_SOURCE.DISTANCE_FIELD)))).toEqual([0.1, 0.85, 0.85]);
    expect(rounded(source(packed(3, SAMPLE_SOURCE.UNKNOWN)))).toEqual([1, 0.1, 0.9]);
    expect(rounded(source(packed(3, SAMPLE_SOURCE.UNTRACED)))).toEqual([0.5, 0.5, 0.5]);
  });

  it("tone maps the lighting at the frame's exposure, opaque", () => {
    expect(tone([0, 0, 0], 1)).toEqual([0, 0, 0, 1]);
    expect(rounded(tone([1, 3, 0], 1))).toEqual(rounded([Math.sqrt(0.5), Math.sqrt(0.75), 0, 1]));
    expect(rounded(tone([2, 6, 0], 0.5))).toEqual(rounded(tone([1, 3, 0], 1)));
    expect(tone([-1, 0, 0], 1)[0]).toBe(0);
  });

  it("runs the history from red (one frame) to green (the longest), with the confidence in blue", () => {
    expect(history(1, 0)).toEqual([1, 0, 0, 1]);
    expect(history(MAX_HISTORY, 1)).toEqual([0, 1, 0.8, 1]);
    expect(rounded(history(1 + (MAX_HISTORY - 1) / 2, -1))).toEqual([0.5, 0.5, 0, 1]);
  });

  it("shows the ratio as grey", () => {
    expect(ratio(0.25)).toEqual([0.25, 0.25, 0.25, 1]);
    expect(ratio(2)).toEqual([1, 1, 1, 1]);
  });

  it("translates to WGSL and GLSL ES alike (no name either reserves)", () => {
    for (const dialect of ["wgsl", "glsl"] as const) {
      const text = ML_DEBUG_COLOURS.text(dialect);
      for (const fn of ["mlDebugHeat", "mlDebugPicked", "mlDebugSource", "mlDebugTone", "mlDebugHistory", "mlDebugRatio"]) expect(text).toContain(fn);
    }
  });
});

describe("the debug and reference kernels (T24)", () => {
  it("colour each pixel from the view's records into the image", () => {
    const code = DEBUG_KERNEL.code;
    expect(code).toContain("@group(0) @binding(1) var<storage, read> cells: array<MlCell>;");
    expect(code).toContain("@group(0) @binding(9) var image: texture_storage_2d<rgba16float, write>;");
    expect(code).toContain("mlDepthSlice(d, params.near, params.far)");
    expect(code).toContain("textureStore(image, vec2i(px), colourOf(px, i, debugMode[0]))");
    expect(DEBUG_KERNEL.bindings.map((b) => b.kind)).toEqual(["read", "read", "read", "read", "read", "read", "read", "texture", "texture", "writeTexture"]);
  });

  it("accumulate up to the reference's frames, skipping pixels shading had no estimate for", () => {
    const code = REFERENCE_KERNEL.code;
    expect(code).toContain(`now.confidence >= 0.0 && s.w < ${REFERENCE_FRAMES}.0`);
    expect(code).toContain("if (control[0] == 0u)");
    expect(REFERENCE_KERNEL.bindings.map((b) => b.kind)).toEqual(["read", "read", "storage", "read", "writeTexture", "writeTexture"]);
  });
});
