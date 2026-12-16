import { Color, GameBehavior, MeshRenderer, behavior, field } from "myco";
import { cityClock } from "../cityClock";

/** How an animated sign's light changes. */
export type NeonMode = "flicker" | "pulse" | "cycle";

/** A seeded hash of an integer to [0, 1). */
function hash(n: number, seed: number): number {
  let h = Math.imul(n ^ Math.imul(seed, 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Steps a sign's brightness or hue is quantised to: the override is only set when the step changes. */
const STEPS = 24;

/**
 * Animates a neon sign's glow through its renderer's `emission` property (ADR 0049), by the city's clock:
 *
 * - `flicker`: a failing tube, mostly on, with short seeded stutters;
 * - `pulse`: a slow breath between 30 % and full;
 * - `cycle`: the hue turns round the colour wheel (a chasing, colour-changing sign).
 *
 * `color` and `intensity` are the material's own emission colour and intensity (the prefab instance sets them with
 * the material), so the sign's full brightness matches its material. The value is quantised to {@link STEPS} steps
 * and set only when the step changes, so most frames set nothing.
 */
@behavior("nightcity.NeonSign")
export class NeonSign extends GameBehavior {
  @field(String, { choices: ["flicker", "pulse", "cycle"] }) mode: NeonMode = "flicker";
  /** The material's emission colour (sRGB). */
  @field(Color) color = Color.white;
  /** The material's emission intensity. */
  @field(Number) intensity = 6;
  /** How fast it animates (1 = the mode's own pace). */
  @field(Number) speed = 1;
  /** Seeds the stutters and the phase, so neighbouring signs differ but every run repeats. */
  @field(Number) seed = 1;

  private renderer: MeshRenderer | null = null;
  private step = -1;
  private readonly out = new Color(0, 0, 0, 1);

  start(): void {
    this.renderer = this.node.getComponent(MeshRenderer);
  }

  update(): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const t = cityClock.time * this.speed + hash(1, this.seed) * 10;
    let step: number;
    if (this.mode === "cycle") {
      step = Math.floor(t * 4) % STEPS;
    } else if (this.mode === "pulse") {
      step = Math.round((0.65 + 0.35 * Math.sin(t * Math.PI * 0.8)) * STEPS);
    } else {
      // A stutter lasts a twelfth of a second; about one in eight is dark, one in eight half lit.
      const h = hash(Math.floor(t * 12), this.seed);
      step = h < 0.08 ? 2 : h < 0.14 ? STEPS >> 1 : STEPS;
    }
    if (step === this.step) return;
    this.step = step;
    const c = this.color;
    if (this.mode === "cycle") {
      hueShift(c, step / STEPS, this.out);
      scale(this.out, this.intensity);
    } else {
      this.out.r = c.r;
      this.out.g = c.g;
      this.out.b = c.b;
      scale(this.out, (this.intensity * step) / STEPS);
    }
    renderer.setMaterialProperty("emission", this.out);
  }
}

/**
 * Scale an sRGB colour so its linear value is `k` times brighter. The renderer takes the emission override as an sRGB
 * colour and makes it linear with a 2.2 power, without the material's intensity, so the intensity goes in here.
 */
function scale(c: Color, k: number): void {
  const f = Math.pow(Math.max(0, k), 1 / 2.2);
  c.r *= f;
  c.g *= f;
  c.b *= f;
}

/** `c` with its hue turned by `turn` (0–1) of the colour wheel, saturation and value kept, into `out`. */
function hueShift(c: Color, turn: number, out: Color): void {
  const max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b), d = max - min;
  let h = 0;
  if (d > 0) h = max === c.r ? ((c.g - c.b) / d + 6) % 6 : max === c.g ? (c.b - c.r) / d + 2 : (c.r - c.g) / d + 4;
  h = (h / 6 + turn) % 1;
  const s = max > 0 ? d / max : 0;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = max * (1 - s), q = max * (1 - f * s), u = max * (1 - (1 - f) * s);
  const k = i % 6;
  out.r = k === 0 || k === 5 ? max : k === 1 ? q : k === 4 ? u : p;
  out.g = k === 1 || k === 2 ? max : k === 0 ? u : k === 3 ? q : p;
  out.b = k === 3 || k === 4 ? max : k === 2 ? u : k === 5 ? q : p;
}
