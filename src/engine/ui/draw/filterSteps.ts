/**
 * Filter chains as drawn (ADR 0430, ADR 0505): a chain's lengths through a transform, as CSS `filter` text, and how far it
 * draws past what it filters. Pure; the UI core builds the chains (`filters.ts`), a drawing backend draws them.
 */
import type { Color } from "../../core/math";
import { tidy } from "../../core/tidy";
import type { UIFilterStep } from "./contract";

/**
 * Steps with their lengths taken through a transform's linear part `[a, b, c, d]` (null: none) and multiplied by `k`, as
 * shadows are (ADR 0422 wave 3): a drop shadow's offset turns and scales with the element, and blurs scale by the
 * square root of its area factor.
 */
export function transformFilterSteps(steps: readonly UIFilterStep[], linear: readonly number[] | null, k = 1): UIFilterStep[] {
  const [a, b, c, d] = linear ?? [1, 0, 0, 1];
  const s = Math.sqrt(Math.abs(a * d - b * c)) * k;
  return steps.map((step) => {
    if (step.kind === "blur") return { kind: "blur", radius: step.radius * s };
    if (step.kind === "drop-shadow") return { kind: "drop-shadow", x: (a * step.x + c * step.y) * k, y: (b * step.x + d * step.y) * k, blur: step.blur * s, color: step.color };
    return step;
  });
}

const px = (n: number) => `${tidy(n, 3)}px`;
const rgba = (c: Color) => `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${tidy(c.a, 3)})`;

/** Steps as CSS `filter` text (what `CanvasRenderingContext2D.filter` takes); "none" when empty. */
export function filterText(steps: readonly UIFilterStep[]): string {
  if (!steps.length) return "none";
  return steps
    .map((s) => {
      switch (s.kind) {
        case "blur":
          return `blur(${px(s.radius)})`;
        case "hue-rotate":
          return `hue-rotate(${tidy(s.degrees, 3)}deg)`;
        case "drop-shadow":
          return `drop-shadow(${px(s.x)} ${px(s.y)} ${px(s.blur)} ${rgba(s.color)})`;
        default:
          return `${s.kind}(${tidy(s.amount, 4)})`;
      }
    })
    .join(" ");
}

/** How far a chain draws past what it filters (blur and drop shadows), in its length units: what a redraw must cover. */
export function filterReach(steps: readonly UIFilterStep[]): number {
  let reach = 0;
  for (const s of steps) {
    // A Gaussian is visible to about three standard deviations; a drop shadow reaches its offset plus its blur.
    if (s.kind === "blur") reach += 3 * s.radius;
    else if (s.kind === "drop-shadow") reach += Math.max(Math.abs(s.x), Math.abs(s.y)) + 3 * s.blur;
  }
  return Math.ceil(reach);
}

/** The most a blur is drawn shrunk by (`filterShrink`). */
const MAX_SHRINK = 4;

/**
 * How much smaller a chain can be drawn, then scaled back up, without losing what it shows (ADR 0700 §3): a power of two
 * up to 4, the largest at most half its strongest blur's radius, so the shrunk blur keeps a radius of 2 or more and
 * smooths the scaling away. 1 for a chain without a blur, or with a drop shadow (which draws the unblurred image over
 * it). As Unreal's Slate blur (`FSlatePostProcessor::BlurRect`) downsamples by its kernel's size before blurring.
 */
export function filterShrink(steps: readonly UIFilterStep[]): number {
  let radius = 0;
  for (const s of steps) {
    if (s.kind === "drop-shadow") return 1;
    if (s.kind === "blur") radius = Math.max(radius, s.radius);
  }
  let k = 1;
  while (k < MAX_SHRINK && k * 2 <= radius / 2) k *= 2;
  return k;
}
