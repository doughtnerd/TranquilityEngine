/**
 * Wakes on water (ADR 0459): a `WaterWake` on a moving node (a boat) makes the World's water surfaces
 * draw its wake in their own shader, as strong as the node is fast: near the camera a simulated wave
 * height field the hull presses into, beyond it a foam trail with Kelvin ripples along the path the
 * stern took (the far LOD). The surface's `interaction` and the graphics tier size it (ADR 0663).
 * Engine-native and renderer-neutral: the state is `wakes.ts`'s.
 */
import { Component } from "../../core/Component";
import { AssetRef, component, field } from "../../core/registry";
import { Vector2 } from "../../core/math";

/**
 * Makes water surfaces draw a wake behind this node while it moves. Its speed is measured from how
 * the node moves (no script needs to feed it); `strength` scales the wake (0 hides it at once, as
 * disabling the component does). The node's +Z is its bow.
 *
 * ADR 0665: with a `footprint` image the hull presses that shape into the water instead of an ellipse (where the field
 * runs on the GPU): a top-down grayscale image in the node's frame, its top row the bow, white pressed `draft` m deep,
 * its edge softened by `feather`. The inspector's "Bake footprint" projects the node's meshes into one.
 */
@component("engine.WaterWake")
export class WaterWake extends Component {
  /** 0–1: scales the whole wake. Set 0 (or disable the component) to hide it at once. */
  @field(Number) strength = 1;
  /** The speed (m/s) at which the wake is at full size; slower, it is smaller, and none at rest. */
  @field(Number) fullSpeed = 6;
  /** The foam trail's width at the stern (m); it widens behind. The hull's beam in the field is a little over half of it. */
  @field(Number) width = 3;
  /** Seconds the trail (beyond the field) lasts behind the boat. */
  @field(Number) life = 2.6;
  /** Where the stem meets the water, ahead of the node along its +Z (m). */
  @field(Number) bow = 2;
  /** Where the stern is, along its +Z (m; behind the node is negative). */
  @field(Number) stern = -2;
  /** 0–1: how white the wake is. */
  @field(Number) foam = 0.6;
  /** 0–1: how strongly the trail's Kelvin waves (beyond the field) bend the surface. */
  @field(Number) ripples = 0.6;
  /**
   * The hull's footprint (ADR 0665): a grayscale image, top-down, its top row the bow and its left column the node's
   * -X side; white is pressed `draft` m deep, black not at all. Empty: an ellipse from `bow`, `stern` and `width`.
   */
  @field(AssetRef, { kind: "texture" }) footprint = "";
  /** How deep (m) the footprint's white presses the water (scaled by the wake's strength, as the ellipse is). */
  @field(Number) draft = 0.6;
  /** How far (m) the footprint's edge is softened, so a sharp-sided hull doesn't throw hard ripples. */
  @field(Number) feather = 0.3;
  /** The footprint's size on the water (m): across (x) and along the node's +Z (y). */
  @field(Vector2) footprintSize = new Vector2(3, 6);
  /** Where the footprint's centre lies from the node (m): across (x) and along its +Z (y). */
  @field(Vector2) footprintOffset = new Vector2(0, 0);
}
