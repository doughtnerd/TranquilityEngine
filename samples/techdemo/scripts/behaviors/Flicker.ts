import { GameBehavior, Light, Time, behavior, field } from "myco";

/**
 * Makes a fire or candle light flicker (the market's brazier, the tavern's candles and hearth): tunes the `Light` on
 * its node around the intensity the prefab gave it, with two out-of-step waves and a little noise.
 */
@behavior("techdemo.Flicker")
export class Flicker extends GameBehavior {
  /** How far the intensity moves, as a share of the authored one. */
  @field(Number) amount = 0.2;
  /** How fast, roughly flickers per second. */
  @field(Number) speed = 8;

  private base = 0;
  private clock = 0;
  private light: Light | null = null;

  start(): void {
    this.light = this.node.getComponent(Light);
    this.base = this.light?.intensity ?? 0;
    this.clock = Math.random() * 100;
  }

  update(): void {
    if (!this.light) return;
    this.clock += Time.deltaTime * this.speed;
    const t = this.clock;
    const wave = 0.55 * Math.sin(t) + 0.3 * Math.sin(t * 2.7 + 1.3) + 0.15 * (Math.random() * 2 - 1);
    this.light.intensity = this.base * (1 + this.amount * wave);
  }
}
