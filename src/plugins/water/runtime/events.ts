// Splash and impact events (ADR 0663 §3): the water's render feature finds splashes and impacts while it draws; this
// system, in late update after the scripts' own, hands them to scripts (`onWaterSplash`, `onWaterImpact`) and lays the
// frame's particle bursts, which the render feature plays that same frame (`render/water/waterEvents.ts`). On a World
// that draws no water (a server) nothing was found, so it does nothing.
import type { BuiltinSystem } from "../../../engine/core/systems";
import { deliverWaterEvents } from "../../../engine/render/water/waterEvents";

export const WATER_EVENTS_SYSTEM: BuiltinSystem = {
  name: "water.Events",
  phase: "lateUpdate",
  after: ["engine.LateUpdateScripts"],
  onUpdate(world) {
    deliverWaterEvents(world);
  },
};
