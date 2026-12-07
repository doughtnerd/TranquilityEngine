/**
 * The lightmap views' legend (ADR 0690 §8): its labels and swatch colours. The colours are the engine's
 * (`render/lightmaps/debugView.ts`), data rather than theme, as the overdraw legend's are.
 */
import { atlasColor } from "../../engine/editor";

/** A 0xRRGGBB colour as CSS. */
export function hexCss(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

const FRACTIONS: Record<string, string> = { "0.25": "¼", "0.5": "½" };

/** A density ramp stop's label: its ratio to the target ("1×"), the ends open ("≤ ¼×", "≥ 4×"). */
export function densityLabel(ratio: number, index: number, count: number): string {
  const n = `${FRACTIONS[String(ratio)] ?? String(ratio)}×`;
  return index === 0 ? `≤ ${n}` : index === count - 1 ? `≥ ${n}` : n;
}

/** The first `count` atlases' colours, as the charts view shows them (their charts' middle shade). */
export function atlasLegend(count = 4): { label: string; color: number }[] {
  return Array.from({ length: count }, (_, i) => ({ label: `Atlas ${i}`, color: atlasColor(i) }));
}
