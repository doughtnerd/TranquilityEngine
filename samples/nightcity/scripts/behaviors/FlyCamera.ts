import { DEG2RAD, GameBehavior, Input, Mathf, Quaternion, Time, Vector3, behavior, field } from "myco";

/**
 * A free-flying camera for exploring the city. It only moves its node: the Camera, its PostProcessing and the rain
 * that follows it are scene data. The benchmark turns it off and drives the camera along the BenchPath instead.
 *
 * WASD or the arrows move, Q/E go down and up, right-drag (or I/J/K/L) looks around, Shift is faster, the mouse wheel
 * changes the speed. It never goes below `minHeight`.
 */
@behavior("nightcity.FlyCamera")
export class FlyCamera extends GameBehavior {
  /** Degrees round the vertical, positive turning right; 0 looks north (+z). */
  @field(Number) yaw = 0;
  /** Degrees; negative looks down. */
  @field(Number) pitch = 0;
  /** Metres per second at normal speed. */
  @field(Number) speed = 12;
  /** Degrees per pixel of mouse movement while right-dragging. */
  @field(Number) lookSensitivity = 0.15;
  /** The lowest the camera goes, in metres. */
  @field(Number) minHeight = 0.8;

  private readonly forward = new Vector3();
  private readonly right = new Vector3();
  private shownYaw = NaN;
  private shownPitch = NaN;

  start(): void {
    this.applyRotation();
  }

  lateUpdate(): void {
    const dt = Time.unscaledDeltaTime;
    const fast = FlyCamera.keyDown("shift") ? 4 : 1;
    if (Input.getMouseButton(2)) {
      const d = Input.mouseDelta;
      this.yaw += d.x * this.lookSensitivity;
      this.pitch -= d.y * this.lookSensitivity;
    }
    if (FlyCamera.keyDown("j")) this.yaw -= 60 * dt;
    if (FlyCamera.keyDown("l")) this.yaw += 60 * dt;
    if (FlyCamera.keyDown("i")) this.pitch += 45 * dt;
    if (FlyCamera.keyDown("k")) this.pitch -= 45 * dt;
    this.pitch = Mathf.clamp(this.pitch, -89, 89);
    const scroll = Input.mouseScrollDelta.y;
    if (scroll !== 0) this.speed = Mathf.clamp(this.speed * Math.exp(-scroll * 0.001), 1, 300);

    const yaw = this.yaw * DEG2RAD, pitch = this.pitch * DEG2RAD;
    this.forward.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    let f = 0, r = 0, u = 0;
    if (FlyCamera.keyDown("w", "arrowup")) f += 1;
    if (FlyCamera.keyDown("s", "arrowdown")) f -= 1;
    if (FlyCamera.keyDown("d", "arrowright")) r += 1;
    if (FlyCamera.keyDown("a", "arrowleft")) r -= 1;
    if (FlyCamera.keyDown("e")) u += 1;
    if (FlyCamera.keyDown("q")) u -= 1;
    if (f !== 0 || r !== 0 || u !== 0) {
      const step = this.speed * fast * dt;
      const p = this.transform.position;
      p.set(
        p.x + (this.forward.x * f + this.right.x * r) * step,
        Math.max(this.minHeight, p.y + (this.forward.y * f + u) * step),
        p.z + (this.forward.z * f + this.right.z * r) * step,
      );
      this.transform.position = p;
    }
    this.applyRotation();
  }

  /** Not a closure in `lateUpdate`: no allocation per frame. */
  private static keyDown(a: string, b?: string): boolean {
    return Input.getKey(a) || (b !== undefined && Input.getKey(b));
  }

  private applyRotation(): void {
    if (this.yaw === this.shownYaw && this.pitch === this.shownPitch) return;
    this.shownYaw = this.yaw;
    this.shownPitch = this.pitch;
    // Yaw round +Y outermost, then pitch round the camera's X (a positive X turn looks down).
    this.transform.rotation = Quaternion.euler(-this.pitch * DEG2RAD, this.yaw * DEG2RAD, 0);
  }
}
