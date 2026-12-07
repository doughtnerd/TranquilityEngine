import { Camera, CameraShake, GameBehavior, behavior, field, type CameraNoisePreset } from "myco";

/**
 * The wind on the lighthouse headland (station 9): while the main camera is within `radius` metres of this node, its
 * `CameraShake` (ADR 0436, on the camera in scene data) takes this zone's continuous noise, faded in and out over
 * `fadeSeconds` by its amplitude gain, so the view buffets like a hand-held camera in a gale. Outside, the camera's own
 * noise comes back.
 */
@behavior("techdemo.WindZone")
export class WindZone extends GameBehavior {
  /** How far from this node the wind reaches, in metres (horizontally). */
  @field(Number) radius = 45;
  /** The noise the camera takes inside. */
  @field(String, { choices: ["handheldSubtle", "handheld", "handheldWild", "shake6D"] }) noise: CameraNoisePreset = "handheld";
  /** The noise's strength at the zone's heart (it falls off to the edge). */
  @field(Number) strength = 0.8;
  /** Its speed scale: gusts are quicker than a hand. */
  @field(Number) frequency = 1.6;
  /** Seconds to fade in or out. */
  @field(Number) fadeSeconds = 1.5;

  /** How far in the camera is, 0 (outside) … 1, eased. */
  private weight = 0;
  /** The zone's centre (x, z): it stands still. */
  private cx = 0;
  private cz = 0;
  /** The camera's own settings, restored when the wind lets go. */
  private saved: { shake: CameraShake; noise: CameraNoisePreset; amplitude: number; frequency: number } | null = null;

  start(): void {
    const p = this.transform.worldPosition;
    this.cx = p.x;
    this.cz = p.z;
  }

  update(): void {
    const camera = Camera.main;
    const shake = camera?.node.getComponent(CameraShake) ?? null;
    if (!camera || !shake) return;
    const c = camera.node.transform!.worldPosition;
    const d = Math.hypot(c.x - this.cx, c.z - this.cz);
    const target = d >= this.radius ? 0 : Math.min(1, 1.5 * (1 - d / this.radius));
    const step = this.fadeSeconds > 0 ? this.time.deltaTime / this.fadeSeconds : 1;
    this.weight += Math.max(-step, Math.min(step, target - this.weight));
    if (this.weight > 0) {
      if (!this.saved || this.saved.shake !== shake) this.saved = { shake, noise: shake.noise, amplitude: shake.amplitudeGain, frequency: shake.frequencyGain };
      shake.noise = this.noise;
      shake.amplitudeGain = this.strength * this.weight;
      shake.frequencyGain = this.frequency;
    } else if (this.saved) {
      const s = this.saved;
      s.shake.noise = s.noise;
      s.shake.amplitudeGain = s.amplitude;
      s.shake.frequencyGain = s.frequency;
      this.saved = null;
    }
  }
}
