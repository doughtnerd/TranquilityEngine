import { Camera, DEG2RAD, GameBehavior, GameObject, InputPlayers, type PlayerInput, Quaternion, Vector3, behavior, field } from "myco";
import { FreeFlyCamera } from "./FreeFlyCamera";
import { HarbourRunner } from "./HarbourRunner";

/**
 * The arcade cabinet in the tavern's back room (station 8). It keeps Harbour Runner, the mini-game its screen shows,
 * asleep (inactive: no camera, lights or bodies) until the viewer comes within `wakeRadius`, and switches on its
 * Arcade input context when the viewer stands at it. Enter (Start) takes over the free-fly camera, puts it in front of
 * the screen and hands the controls to the game; Escape (Backspace, B) or walking away gives them back.
 *
 * The viewer is a root node (the free-roam camera), so its local position is its world position.
 */
@behavior("techdemo.ArcadeCabinet")
export class ArcadeCabinet extends GameBehavior {
  /** The mini-game's root (the Harbour Runner instance, far above the bay). */
  @field(GameObject) game: GameObject | null = null;
  /** Whose distance counts: the free-roam camera. */
  @field(GameObject) viewer: GameObject | null = null;
  /** The node with the Arcade input context, active only while the viewer is at the cabinet. */
  @field(GameObject) controls: GameObject | null = null;
  /** Metres from the cabinet within which Enter starts a game. */
  @field(Number) playRadius = 1.8;
  /** Metres within which the mini-game runs (and draws into the screen's render texture). */
  @field(Number) wakeRadius = 22;

  /** True while the player is at the controls. */
  get playing(): boolean { return this.isPlaying; }

  private isPlaying = false;
  private readonly at = new Vector3();
  private readonly seat = new Vector3();
  private fly: FreeFlyCamera | null = null;
  private runner: HarbourRunner | null = null;
  private player: PlayerInput | null = null;

  start(): void {
    this.at.copy(this.transform.worldPosition);
    // In front of the screen (the cabinet faces -Z), at eye height.
    this.seat.set(this.at.x, this.at.y + 1.42, this.at.z - 0.85);
    this.fly = this.viewer?.getComponent(FreeFlyCamera) ?? null;
    this.runner = this.game?.getComponent(HarbourRunner) ?? null;
    this.game?.setActive(false);
    this.controls?.setActive(false);
  }

  update(): void {
    const viewer = this.viewer?.transform;
    if (!viewer || !this.game) return;
    const p = viewer.position;
    const dx = p.x - this.at.x, dy = p.y - (this.at.y + 1.4), dz = p.z - this.at.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    // The camera that draws: during the tour that's the director's, and the free-roam camera waits wherever it was
    // left (beside the cabinet, say), which kept the mini-game and its camera running all tour long.
    const eye = Camera.main?.node.transform?.worldPosition ?? p;
    const ex = eye.x - this.at.x, ey = eye.y - (this.at.y + 1.4), ez = eye.z - this.at.z;
    const seen = Math.sqrt(ex * ex + ey * ey + ez * ez);

    // Wake and sleep with a little hysteresis, so standing on the edge doesn't toggle it every frame.
    const awake = this.game.active;
    if (!awake && seen < this.wakeRadius) this.game.setActive(true);
    else if (awake && seen > this.wakeRadius + 3 && !this.isPlaying) this.game.setActive(false);

    const near = this.isPlaying || d < this.playRadius;
    if (this.controls && this.controls.active !== near) this.controls.setActive(near);
    if (!near) return;

    const input = this.player ?? (this.player = InputPlayers.get(0));
    if (!input) return;
    if (!this.isPlaying && input.pressed("arcadeStart")) this.begin();
    else if (this.isPlaying && input.pressed("arcadeLeave")) this.end();
  }

  /** Sit down at the cabinet: the camera looks at the screen and the game takes the controls. */
  begin(): void {
    if (this.isPlaying || !this.game) return;
    this.isPlaying = true;
    this.game.setActive(true);
    if (this.fly) {
      this.fly.enabled = false;
      this.fly.yaw = 0;
      this.fly.pitch = -6;
    }
    const t = this.viewer?.transform;
    if (t) {
      t.position = this.seat;
      t.rotation = Quaternion.euler(6 * DEG2RAD, 0, 0);
    }
    this.runner?.setPlaying(true);
  }

  /** Stand up: the free-fly camera and attract mode come back. */
  end(): void {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    if (this.fly) this.fly.enabled = true;
    this.runner?.setPlaying(false);
  }

  onDisable(): void {
    this.end();
  }
}
