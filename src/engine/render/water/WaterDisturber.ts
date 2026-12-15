/**
 * Tunes how a node disturbs the water (ADR 0663 §1). Without one, things disturb the water anyway: `Buoyancy` bodies
 * press a disc per sample point and moving colliders (dynamic or kinematic `RigidBody`, `CharacterController`) press
 * their slice at the water line. A `WaterDisturber` scales or overrides that, or makes a node without a collider
 * disturb the water. Engine-native and renderer-neutral; visual only (nothing on a server, nothing networked).
 */
import { Component } from "../../core/Component";
import { component, field } from "../../core/registry";

/**
 * How this node disturbs the water: its ripples, foam and entry splash. Put it on the node with the RigidBody (or the
 * collider, or the Buoyancy).
 *
 * - On a node whose collider or Buoyancy disturbs the water already, it tunes that: `strength` and `foam` scale it,
 *   `radius`, when above 0, replaces the size worked out from the collider (a round footprint `radius` across), and
 *   `depth`, when above 0, caps how far below the water the footprint reaches (ADR 0758: never deeper than the body
 *   or sample point really is, so a bobbing hull presses the water smoothly in and out).
 * - On a node without a collider, it makes the node disturb the water: a round body `radius` m around its origin
 *   (0.5 m when `radius` is 0) and `depth` m above and below it (the radius when 0), pressing into the water while
 *   it crosses the water line.
 */
@component("engine.WaterDisturber")
export class WaterDisturber extends Component {
  /** 0–1: how hard it moves the water. 0 opts the node out: it neither ripples nor splashes. */
  @field(Number) strength = 1;
  /** Its footprint's radius on the water (m). 0: from the collider (0.5 m on a node without one). */
  @field(Number) radius = 0;
  /** The most it reaches below the water (m): a cap on the depth from the collider or sample point. 0: no cap (on a node without a collider: its depth, the radius when 0). */
  @field(Number) depth = 0;
  /** 0–1: how much foam it lays where it moves the water. */
  @field(Number) foam = 0.5;
  /** 0–1: scales its entry splash (a fast drop into the water). 0: no splash. */
  @field(Number) splash = 1;
  /** 0–1: spray thrown up its sides when waves hit it, as on a hull in a storm. 0: none. */
  @field(Number) impactSpray = 0;
}
