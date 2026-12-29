// The Foil plugin's runtime half: one behaviour that puts the plugin's own surface (its shader asset, `../foil.wgsl`) on
// its node's renderer, with its own values. The scene gives each such renderer a magenta built-in material, so a
// renderer the plugin did not reach shows.
import { Color, GameBehavior, Material, MeshRenderer, behavior, field, type RuntimePluginContext } from "myco";

/** The plugin's material: the default values of its shader. */
const FOIL = "asset:plugins/foil/foil.material.json";

@behavior("fixture.Foil")
export class Foil extends GameBehavior {
  /** The foil's colour. */
  @field(Color) tint = Color.white;
  /** How far the ripples push the mesh along its normal, metres before the node's scale. */
  @field(Number) bulge = 0;
  /** How metallic it is, 0 to 1. */
  @field(Number) metal = 0;

  awake(): void {
    const surface = new Material(FOIL);
    surface.setColor("Tint", this.tint);
    surface.setFloat("Bulge", this.bulge);
    surface.setFloat("Metal", this.metal);
    this.node.getComponent(MeshRenderer)!.sharedMaterial = surface;
  }
}

export function activate(context: RuntimePluginContext): void {
  context.registerComponents([Foil]);
}
