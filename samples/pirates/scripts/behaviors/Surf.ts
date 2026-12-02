import { Audio, GameBehavior, behavior, type WaterImpactEvent } from "myco";
import { SURF_SOUND } from "../sounds";

/**
 * The sound of waves crashing (ADR 0663 §3): on the sea, where waves strike rock walls; on a ship, where they strike its
 * hull in high seas. The water throws the spray itself; this plays the crash where it hit, louder for a bigger burst.
 */
@behavior("pirates.Surf", { worlds: ["client", "local"] })
export class Surf extends GameBehavior {
  onWaterImpact(e: WaterImpactEvent): void {
    Audio.play(SURF_SOUND, { position: e.position, volume: Math.min(1.5, Math.max(0.3, e.size)) });
  }
}
