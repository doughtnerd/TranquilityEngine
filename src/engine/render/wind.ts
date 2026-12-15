/**
 * The scene's wind (ADR 0761 §5): what the strongest active `WindZone` blows, for whatever sways with it (a terrain's
 * grass and plants now; trees' leaves later). Renderer-neutral, read once a frame.
 */
import type { World } from "../core/World";
import { WindZone } from "./components";

/** The wind now: a unit world direction (horizontal is what bends things), speed, gustiness and pulse. */
export interface Wind {
  dirX: number;
  dirY: number;
  dirZ: number;
  /** Metres per second; 0 without a WindZone. */
  strength: number;
  turbulence: number;
  pulseFrequency: number;
}

/** A still wind. */
export const stillWind = (): Wind => ({ dirX: 0, dirY: 0, dirZ: 1, strength: 0, turbulence: 0, pulseFrequency: 0 });

/** @internal Fill `out` from `world`'s strongest active WindZone (its node's forward), or still air without one. False when still. */
export function sceneWind(world: World, out: Wind): boolean {
  let best: WindZone | null = null;
  for (const w of world._componentsOfType(WindZone)) {
    if (!w.isActiveAndEnabled) continue;
    if (!best || Math.abs(w.strength) > Math.abs(best.strength)) best = w;
  }
  if (!best || !Number.isFinite(best.strength) || best.strength === 0) {
    out.strength = 0;
    out.turbulence = 0;
    out.pulseFrequency = 0;
    return false;
  }
  const e = best.node.entity, m = best.node.transform ? world.worldMatrix(e) : null, o = e * 16;
  let x = m ? m[o + 8]! : 0, y = m ? m[o + 9]! : 0, z = m ? m[o + 10]! : 1;
  const len = Math.hypot(x, y, z) || 1;
  x /= len;
  y /= len;
  z /= len;
  // A negative strength blows backwards.
  const sign = best.strength < 0 ? -1 : 1;
  out.dirX = x * sign;
  out.dirY = y * sign;
  out.dirZ = z * sign;
  out.strength = Math.abs(best.strength);
  out.turbulence = Number.isFinite(best.turbulence) ? Math.min(Math.max(best.turbulence, 0), 1) : 0;
  out.pulseFrequency = Number.isFinite(best.pulseFrequency) ? Math.max(best.pulseFrequency, 0) : 0;
  return true;
}
