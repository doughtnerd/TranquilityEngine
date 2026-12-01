/**
 * ADR 0663 §3: what the lifecycle hooks `onWaterSplash` and `onWaterImpact` (`LifecycleHooks`, `core/Component.ts`)
 * carry. The types live in the core (ADR 0509) because the core's hooks name them and the core imports no other domain.
 * `surface` is a `WaterSurface`: the water domain merges the class into `WaterEventSurface`
 * (`render/water/WaterSurface.ts`), as the input domain merges `PlayerInput` into `BehaviorInput`.
 *
 * Pure types; no renderer, no DOM.
 */
import type { Vector3 } from "./vector";

/** The water surface an event happened on: a `WaterSurface` (merged in by the water domain). */
export interface WaterEventSurface {}

/**
 * What `onWaterSplash` passes: something fell into the water fast enough to splash. Visual feedback only (see the
 * hook): read it during the call; the object is reused.
 */
export interface WaterSplashEvent {
  /** Where it went in, on the water (world space). */
  readonly position: Vector3;
  /** How fast it was falling as it went in (m/s, downward; over 1.5). */
  speed: number;
  /** The burst's scale: about 1 for a 1 m² body going in at 5 m/s; bigger and faster bodies go above 1. */
  size: number;
  /** The water it fell into. */
  surface: WaterEventSurface;
}

/** `"wall"`: a wave hit a steep shore or wall from the surface's baked depth map; `"hull"`: it hit a hull's side. */
export type WaterImpactKind = "wall" | "hull";

/**
 * What `onWaterImpact` passes: a wave struck a wall or a hull hard enough to throw spray. Visual feedback only (see the
 * hook): read it during the call; the object is reused.
 */
export interface WaterImpactEvent {
  kind: WaterImpactKind;
  /** Where the wave struck, on the water (world space). */
  readonly position: Vector3;
  /** The wall's or hull side's normal there, pointing out into the water (horizontal, unit length). */
  readonly normal: Vector3;
  /** How fast the water hit it (m/s, into the obstacle; over 1). */
  strength: number;
  /** Crest-to-trough height of the waves there (m). */
  waveHeight: number;
  /** The spray burst's scale: about 1 for a 2 m/s hit by 2 m waves; storms go well above 1. */
  size: number;
  /** The water that struck. */
  surface: WaterEventSurface;
}
