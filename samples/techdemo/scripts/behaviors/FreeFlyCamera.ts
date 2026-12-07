import { DEG2RAD, GameBehavior, Input, Mathf, Quaternion, Time, Vector3, behavior, field } from "myco";

/**
 * A free-fly camera for roaming the bay (stations 1 and 10 until the walker and the fly-through arrive). It only moves
 * its node: the Camera and its PostProcessing are scene data.
 *
 * WASD or the arrows move, Q/E go down and up, right-drag (or the I/J/K/L keys) looks around, Shift is faster, the
 * mouse wheel changes the speed. It never goes below the sea surface.
 */
@behavior("techdemo.FreeFlyCamera")
export class FreeFlyCamera extends GameBehavior {
  /** Degrees round the vertical, positive turning right; 0 looks north (+z). */
  @field(Number) yaw = -50;
  /** Degrees; negative looks down. */
  @field(Number) pitch = -7;
  /** Metres per second at normal speed. */
  @field(Number) speed = 18;
  /** Degrees per pixel of mouse movement while right-dragging. */
  @field(Number) lookSensitivity = 0.15;
  /** The lowest the camera goes (metres): just above the sea. */
  @field(Number) minHeight = 1.5;

  start(): void {
    this.applyRotation();
  }

  lateUpdate(): void {
    const dt = Time.unscaledDeltaTime;
    const key = (...names: string[]) => names.some((n) => Input.getKey(n));
    const fast = key("shift") ? 4 : 1;

    if (Input.getMouseButton(2)) {
      const d = Input.mouseDelta;
      this.yaw += d.x * this.lookSensitivity;
      this.pitch -= d.y * this.lookSensitivity;
    }
    if (key("j")) this.yaw -= 60 * dt;
    if (key("l")) this.yaw += 60 * dt;
    if (key("i")) this.pitch += 45 * dt;
    if (key("k")) this.pitch -= 45 * dt;
    this.pitch = Mathf.clamp(this.pitch, -89, 89);
    const scroll = Input.mouseScrollDelta.y;
    if (scroll !== 0) this.speed = Mathf.clamp(this.speed * Math.exp(-scroll * 0.001), 2, 400);

    const yaw = this.yaw * DEG2RAD, pitch = this.pitch * DEG2RAD;
    const forward = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    let f = 0, r = 0, u = 0;
    if (key("w", "arrowup")) f += 1;
    if (key("s", "arrowdown")) f -= 1;
    if (key("d", "arrowright")) r += 1;
    if (key("a", "arrowleft")) r -= 1;
    if (key("e")) u += 1;
    if (key("q")) u -= 1;
    const step = this.speed * fast * dt;
    const p = this.transform.position;
    p.set(
      p.x + (forward.x * f + right.x * r) * step,
      Math.max(this.minHeight, p.y + (forward.y * f + u) * step),
      p.z + (forward.z * f + right.z * r) * step,
    );
    this.transform.position = p;
    this.applyRotation();
  }

  private applyRotation(): void {
    // Yaw round +Y outermost, then pitch round the camera's X (a positive X turn looks down).
    this.transform.rotation = Quaternion.euler(-this.pitch * DEG2RAD, this.yaw * DEG2RAD, 0);
  }
}
