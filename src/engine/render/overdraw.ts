/**
 * The scene view's transparent overdraw view (ADR 0674), renderer-neutral: how draws write the overdraw
 * count and how the finish pass shows it. The maths is KSL (ADR 0250), compiled to WGSL and GLSL by the
 * renderer and run as JavaScript by tests. No renderer here; the Babylon glue is `babylon/overdrawView.ts`.
 *
 * The encoding, in the camera's colour target while the view is on:
 * - an opaque draw writes `(0, grey, 0, 1)`: its colour as greyscale, darkened to `OVERDRAW_GREY` (25%);
 * - every transparent draw adds `(OVERDRAW_STEP, 0, 0, 0)` with additive blending (depth test kept), so red
 *   holds the number of transparent layers over the pixel times the step, whatever the target's format
 *   (on an 8-bit target the step is 8/255 and red saturates at 32 layers, the ramp's last stop);
 *
 * The finish pass rounds red back to a count and maps it through `OVERDRAW_RAMP`, replacing grading and
 * tone mapping; pixels no transparent draw covered show the grey (the editor backdrop darkened the same way).
 */
import { fl, shaderSource } from "./shaderSource/shaderSource";

/** What each transparent layer adds to the count channel. */
export const OVERDRAW_STEP = 1 / 32;

/** How bright opaque geometry shows: its luminance times this (25%). */
export const OVERDRAW_GREY = 0.25;

/** One stop of the colour ramp: a layer count and its display colour (sRGB, 0–1). */
export interface OverdrawStop {
  readonly count: number;
  readonly color: readonly [number, number, number];
}

/**
 * The fixed colour ramp (ADR 0674): 1 layer dark blue, 4 green, 8 yellow, 16 red, 32 or more white,
 * linear between stops. The legend in the scene view shows the same stops.
 */
export const OVERDRAW_RAMP: readonly OverdrawStop[] = Object.freeze([
  { count: 1, color: [0.05, 0.1, 0.45] as const },
  { count: 4, color: [0.1, 0.75, 0.2] as const },
  { count: 8, color: [1, 0.9, 0.1] as const },
  { count: 16, color: [0.95, 0.1, 0.05] as const },
  { count: 32, color: [1, 1, 1] as const },
]);

const v3 = (c: readonly number[]) => `KV3(${c.map(fl).join(", ")})`;

/** `mycoOverdrawRamp(n)`: the ramp's colour for `n` layers (n ≥ 1; the last stop's colour past it). */
function rampKsl(): string {
  const s = OVERDRAW_RAMP;
  const lines = [`  if (n <= ${fl(s[0]!.count)}) { return ${v3(s[0]!.color)}; }`];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]!, b = s[i]!;
    lines.push(`  if (n < ${fl(b.count)}) { return mix(${v3(a.color)}, ${v3(b.color)}, (n - ${fl(a.count)}) / ${fl(b.count - a.count)}); }`);
  }
  lines.push(`  return ${v3(s[s.length - 1]!.color)};`);
  return `FN(KV3, mycoOverdrawRamp, KF n) {\n${lines.join("\n")}\n}\n`;
}

const LUMA = "KV3(0.2126, 0.7152, 0.0722)";

/**
 * The finish pass's half (no uniforms): `mycoOverdrawCount(source)` the layer count a pixel holds,
 * `mycoOverdrawRamp(n)`, and `mycoOverdrawView(source, backdrop)` the colour shown (rgb display-referred,
 * a: coverage). `backdrop` is the finish pass's: the editor background (sRGB) and whether it is on (w).
 */
export const OVERDRAW_FINISH = shaderSource(
  rampKsl(),
  /* KSL */ `
FN(KF, mycoOverdrawCount, KV4 source) {
  return floor(max(source.x, 0.0) / ${fl(OVERDRAW_STEP)} + 0.5);
}
FN(KV4, mycoOverdrawView, KV4 source, KV4 backdrop) {
  VAR(KF, n) = mycoOverdrawCount(source);
  if (n >= 1.0) { return KV4(mycoOverdrawRamp(n), 1.0); }
  VAR(KF, a) = clamp(source.w, 0.0, 1.0);
  VAR(KF, grey) = clamp(source.y, 0.0, 1.0);
  if (backdrop.w > 0.5) {
    grey = grey + dot(backdrop.xyz, ${LUMA}) * ${fl(OVERDRAW_GREY)} * (1.0 - a);
    a = 1.0;
  }
  return KV4(grey, grey, grey, a);
}
`,
);

/**
 * The draws' half: `mycoOverdrawOut(colour)` replaces a fragment's output colour while
 * `UNI(mycoOverdraw).x` is 1 (the camera drawing is the overdraw view), and returns it unchanged
 * otherwise (other cameras, probe captures). Which encoding a draw writes is a define:
 * `MYCO_OVERDRAW_TRANSPARENT` counts a layer; without it the draw is opaque and shows grey. The renderer
 * compiles the call in only while the view is on (`MYCO_OVERDRAW`).
 */
export const OVERDRAW_OUTPUT = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoOverdraw);
FN(KV4, mycoOverdrawOut, KV4 c) {
  if (UNI(mycoOverdraw).x < 0.5) { return c; }
#ifdef MYCO_OVERDRAW_TRANSPARENT
  return KV4(${fl(OVERDRAW_STEP)}, 0.0, 0.0, 0.0);
#else
  return KV4(0.0, dot(clamp(c.xyz, KV3(0.0), KV3(1.0)), ${LUMA}) * ${fl(OVERDRAW_GREY)}, 0.0, 1.0);
#endif
}
`);

/** A ramp colour as CSS (`rgb(…)`), for the legend. */
export function overdrawCss(color: readonly [number, number, number]): string {
  return `rgb(${color.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255)).join(", ")})`;
}
