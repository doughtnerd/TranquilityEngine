import { Camera, Fog, GameBehavior, GameObject, Graphics, Vector3, behavior, field } from "myco";

/**
 * An interior that keeps the outdoor fog out (the tavern, station 7): while the main camera is inside this node's box
 * (`size` metres, centred on the node, axis-aligned), every Fog's distance and height fog thin to `factor` of what the
 * scene authored, faded over `fadeSeconds`, where that fog is analytic: a Fog that isn't volumetric, or a tier without
 * volumetric fog (Low). Analytic fog isn't shadowed, and in the `lit` colour mode it carries the sun and sky's light, so
 * a room fogged like the bay fills with bright murk; HDRP does the same with a local volume overriding the fog's
 * attenuation indoors. Volumetric fog needs nothing of it (ADR 0812, as Unreal): the walls and roof shadow the sun's
 * in-scatter, so the room is dark but for the shafts through its windows. The room's own haze is a volumetric-only
 * FogVolume (ADR 0712), lit by the window lights where volumetric fog runs.
 */
@behavior("techdemo.IndoorFog")
export class IndoorFog extends GameBehavior {
  /** The interior's size in metres (x, y, z), centred on this node. */
  @field(Vector3) size = new Vector3(14, 6, 12);
  /** How much of the authored fog is left inside, 0 … 1. */
  @field(Number) factor = 0.05;
  /** Seconds to fade in or out (0: at once, as at a camera cut). */
  @field(Number) fadeSeconds = 0;

  /** How far inside the camera is, 0 (outside) … 1. */
  private weight = 0;
  /** What the Fogs were last set for: this zone's weight, and whether the tier's fog is volumetric. */
  private applied = 0;
  private appliedVolumetric = false;
  /** Seconds until the Fogs are looked at again while the camera is inside (one made or changed since is thinned too). */
  private recheck = 0;

  update(): void {
    const camera = Camera.main;
    let target = 0;
    if (camera) {
      const c = camera.node.transform!.worldPosition;
      const p = this.transform.worldPosition;
      const inside = Math.abs(c.x - p.x) <= this.size.x / 2 && Math.abs(c.y - p.y) <= this.size.y / 2 && Math.abs(c.z - p.z) <= this.size.z / 2;
      target = inside ? 1 : 0;
    }
    const step = this.fadeSeconds > 0 ? this.time.deltaTime / this.fadeSeconds : 1;
    this.weight += Math.max(-step, Math.min(step, target - this.weight));
    // The Fogs are set when this zone's thinning changes, not every frame: outside (the usual case) it does nothing.
    const volumetric = Graphics.tier.volumetricFog !== "off";
    this.recheck -= this.time.deltaTime;
    if (this.weight === this.applied && volumetric === this.appliedVolumetric && (this.weight === 0 || this.recheck > 0)) return;
    this.applied = this.weight;
    this.appliedVolumetric = volumetric;
    this.recheck = RECHECK_SECONDS;
    weights.set(this, this.weight);
    applyFog(volumetric);
  }

  onDisable(): void {
    weights.delete(this);
    this.applied = 0;
    applyFog(Graphics.tier.volumetricFog !== "off");
  }
}

/** How often a zone the camera is in looks for Fogs made or changed since it last set them, in seconds. */
const RECHECK_SECONDS = 0.5;

/** Each zone's weight this frame: the fog thins by the strongest. */
const weights = new Map<IndoorFog, number>();
/** Each Fog's authored densities, kept while any zone has thinned it. */
const authored = new Map<Fog, { density: number; height: number }>();

function applyFog(volumetricTier: boolean): void {
  let thin = 1;
  for (const [zone, w] of weights) thin = Math.min(thin, 1 - w * (1 - Math.min(1, Math.max(0, zone.factor))));
  for (const fog of GameObject.findObjectsOfType(Fog)) {
    let a = authored.get(fog);
    if (thin >= 1 || (fog.volumetric && volumetricTier)) {
      if (a) {
        fog.density = a.density;
        fog.heightFogDensity = a.height;
        authored.delete(fog);
      }
      continue;
    }
    if (!a) authored.set(fog, (a = { density: fog.density, height: fog.heightFogDensity }));
    fog.density = a.density * thin;
    fog.heightFogDensity = a.height * thin;
  }
}
