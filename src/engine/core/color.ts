// The engine's RGBA colour value (ADR 0560). Re-exported by `math.ts`; hex parsing and formatting are `colorSpace.ts`'s.
import { formatHex, parseHex } from "./colorSpace";

/** RGBA color with components in 0..1. */
export class Color {
  constructor(public r = 1, public g = 1, public b = 1, public a = 1) {}

  static get white(): Color { return new Color(1, 1, 1, 1); }
  static get black(): Color { return new Color(0, 0, 0, 1); }

  /**
   * Parse hex text (`#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`), `[r, g, b, a?]` (0..1) or a Color.
   * Throws for text that isn't a hex colour (such as `"red"`) rather than giving NaN components.
   */
  static from(value: string | readonly number[] | Color): Color {
    if (value instanceof Color) return value.clone();
    if (Array.isArray(value)) return new Color(value[0] ?? 1, value[1] ?? 1, value[2] ?? 1, value[3] ?? 1);
    const c = typeof value === "string" ? parseHex(value) : null;
    if (!c) throw new Error(`Color.from: ${JSON.stringify(value)} isn't a colour; give #rgb, #rgba, #rrggbb, #rrggbbaa or [r, g, b, a].`);
    return new Color(c[0], c[1], c[2], c[3]);
  }

  clone(): Color { return new Color(this.r, this.g, this.b, this.a); }

  toHex(): string {
    return formatHex([this.r, this.g, this.b]);
  }

  toCss(): string {
    return `rgba(${Math.round(this.r * 255)}, ${Math.round(this.g * 255)}, ${Math.round(this.b * 255)}, ${this.a})`;
  }

  toJSON(): number[] { return [this.r, this.g, this.b, this.a]; }
}
