import { GameBehavior, GameObject, Quaternion, behavior, field } from "myco";
import { MIRROR_STRIDE, regattaMirror } from "../systems/regatta";

/**
 * The regatta on the bay (station 12): poses the Main World's two display sailboats where the RegattaClient World
 * shows its boats, and a glowing marker over each where the RegattaServer World has it. So the bay shows what
 * networking does: at high latency the blue boat (predicted, the client's own) sails ahead of its marker and the red
 * one (interpolated) trails its marker by the latency plus the interpolation buffer; with loss the blue one snaps back
 * now and then as the server corrects it. The far mark's lamp is lit only while interest management sends that mark
 * to the client.
 *
 * The boats' prefab holds the rest (the kinematic `Buoyancy` that sets height, pitch and roll on the waves, the
 * `WaterWake`); this only moves them across the water and turns them by the heading's change, so their tilt stays.
 */
@behavior("techdemo.RegattaView")
export class RegattaView extends GameBehavior {
  /** The display boats, by lane: blue (predicted by the client), red (interpolated). */
  @field(GameObject) blueBoat: GameObject | null = null;
  @field(GameObject) redBoat: GameObject | null = null;
  /** The server-truth markers, by lane. */
  @field(GameObject) blueMarker: GameObject | null = null;
  @field(GameObject) redMarker: GameObject | null = null;
  /** Lit while the far mark is relevant to the client (its lamp node). */
  @field(GameObject) farMarkLamp: GameObject | null = null;

  /** The yaw each display boat was last turned to, by lane. */
  private readonly yaw = new Float64Array(2);
  private readonly placed = new Uint8Array(2);
  private readonly turn = new Quaternion();

  update(): void {
    const m = regattaMirror;
    this.pose(0, this.blueBoat, m.client, m.clientSeen[0] === 1);
    this.pose(1, this.redBoat, m.client, m.clientSeen[1] === 1);
    this.mark(this.blueMarker, m.server, 0);
    this.mark(this.redMarker, m.server, 1);
    const lamp = this.farMarkLamp;
    if (lamp && lamp.active !== (m.farMark === 1)) lamp.setActive(m.farMark === 1);
  }

  private pose(lane: number, boat: GameObject | null, from: Float64Array, seen: boolean): void {
    const t = boat?.transform;
    if (!t || !seen) return;
    const o = lane * MIRROR_STRIDE, yaw = from[o + 2]!;
    t.position.set(from[o]!, t.position.y, from[o + 1]!);
    if (!this.placed[lane]) {
      this.placed[lane] = 1;
      this.yaw[lane] = yaw;
      t.rotation.set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
      return;
    }
    const d = Math.atan2(Math.sin(yaw - this.yaw[lane]!), Math.cos(yaw - this.yaw[lane]!));
    this.yaw[lane] = yaw;
    if (d === 0) return;
    this.turn.set(0, Math.sin(d / 2), 0, Math.cos(d / 2));
    t.rotation.premultiply(this.turn).normalize();
  }

  private mark(marker: GameObject | null, from: Float64Array, lane: number): void {
    const t = marker?.transform;
    if (!t || regattaMirror.serverFrame === 0) return;
    const o = lane * MIRROR_STRIDE;
    t.position.set(from[o]!, t.position.y, from[o + 1]!);
  }
}
