/**
 * @internal `Graphics.deviceState`'s state and its sources (ADR 0833, task C13): whether the main surface's graphics
 * device is there (`"ready"`), lost while the engine gets another (`"lost"`), or gone until the page reloads
 * (`"unavailable"`). The engine has no event system (ADR 0017): a game reads the field each frame.
 *
 * **Which device** (point 4): a World's surface's, never a preview's or a thumbnail's (those keep their own devices and
 * are never followed here; `babylon/createEngine.ts` follows only an engine made with `worldSurface`). With several
 * World surfaces alive (the editor's scene view and the game it plays) the newest is the main one; when it goes, the one
 * before it is again. With none, the state is `"ready"`.
 *
 * **Its sources** (point 3). Each World surface's device is followed through a {@link FollowedDevice}, set by whoever
 * owns the device:
 * - the render core's device owner (`core/gpu/DeviceOwner.ts`), for a surface made while a `Graphics.renderCore` switch
 *   needs the core's device: {@link followDeviceOwner} maps the owner's own state, so the field is the owner's;
 * - Babylon, for every other World surface, on WebGPU and on the WebGL2 fallback alike:
 *   `babylon/babylonDeviceState.ts` follows Babylon's lost and restored notifications (removed with Babylon in stage
 *   (e)).
 *
 * **A surface that draws nothing more** though it is not disposed (its core could not be started, or died too many times
 * in a row: `core/frame/CoreSurface.ts`) reads `"unavailable"` until it is, or until a newer surface: to a game that is
 * what a device gone for good is ({@link FollowedSurface.drawsNoMore}).
 *
 * **No reason in the state** (point 5, ADR 0010): the browser's reason for a loss goes to the console and to the
 * renderer's diagnostics ({@link deviceReportOf}), with the failures counted on that device.
 */

/** The field's values (ADR 0833 point 1). */
export type DeviceStateValue = "ready" | "lost" | "unavailable";

/** A World surface's device in the renderer's diagnostics (ADR 0128): what the field leaves out (ADR 0833 point 5). */
export interface DeviceReport {
  readonly state: DeviceStateValue;
  /**
   * Failures on the surface's devices since it was made: with the core's owner, its count (an error no error scope
   * caught, or a loss: `DeviceProvider.failures`); with Babylon, the losses it told of.
   */
  readonly failures: number;
  /** The browser's message for the last loss, `""` before any or where the browser gave none. */
  readonly lastLoss: string;
}

/** One World surface's device, as its owner reports it here. */
export interface FollowedDevice {
  /** The device's state now. */
  set(state: DeviceStateValue): void;
  /** A failure on the device: counted; a loss's `message` is kept as the last loss's and written to the console. */
  failed(kind: "error" | "lost", message: string, count?: number): void;
  /** The surface is gone: the device is followed no more, and the surface before it is the main one again. */
  release(): void;
}

class Followed implements FollowedDevice, DeviceReport {
  state: DeviceStateValue = "ready";
  failures = 0;
  lastLoss = "";

  constructor(readonly surface: object) {}

  set(state: DeviceStateValue): void {
    this.state = state;
  }

  failed(kind: "error" | "lost", message: string, count = this.failures + 1): void {
    this.failures = count;
    if (kind !== "lost") return;
    this.lastLoss = message;
    console.warn(`[myco] the graphics device was lost${message ? `: ${message}` : ""}; asking for another.`);
  }

  release(): void {
    const at = followed.indexOf(this);
    if (at >= 0) followed.splice(at, 1);
  }
}

/** The World surfaces' devices followed now, oldest first: the last is the main surface's. */
const followed: Followed[] = [];

/**
 * Starts following the device of a World surface (`surface`: the object its diagnostics are asked of by, the engine);
 * it is the main surface's from now until it is released or a newer one is followed. Its state starts `"ready"`.
 */
export function followDevice(surface: object): FollowedDevice {
  const device = new Followed(surface);
  followed.push(device);
  return device;
}

/** `Graphics.deviceState`: the main surface's device's state, `"ready"` with no surface. */
export function mainDeviceState(): DeviceStateValue {
  return followed.length ? followed[followed.length - 1].state : "ready";
}

/**
 * The device of `surface` for its diagnostics (a snapshot, a new object each call), or `null` for a surface whose
 * device is not followed (a preview, a thumbnail, a disposed surface).
 */
export function deviceReportOf(surface: object): DeviceReport | null {
  for (const { surface: of, state, failures, lastLoss } of followed) if (of === surface) return { state, failures, lastLoss };
  return null;
}

/** The render core's device owner (`core/gpu/DeviceOwner.ts`'s `DeviceProvider`), as far as the state follows it. */
export interface OwnedDevice {
  readonly state: "ready" | "lost" | "unavailable" | "disposed";
  readonly failures: number;
  onStateChange(listener: (state: "ready" | "lost" | "unavailable" | "disposed") => void): () => void;
  onFailure(listener: (failure: { readonly kind: "error" | "lost"; readonly message: string }) => void): () => void;
}

/** A World surface whose device owner is followed ({@link followDeviceOwner}), as the surface itself ends it. */
export interface FollowedSurface {
  /**
   * The surface lives on and draws nothing more (its renderer could not be started, or was given up): the state is
   * `"unavailable"` from now on, whatever becomes of the owner, until {@link release} or a newer surface.
   */
  drawsNoMore(): void;
  /** The surface is gone. Needed only after {@link drawsNoMore}: otherwise the owner's disposal says it. */
  release(): void;
}

/**
 * Follows the device the render core's owner holds for `surface` (ADR 0833 point 3): the field is the owner's state, and
 * the owner's disposal (with its surface) ends it, unless the surface said that it stays and draws nothing more. The
 * owner's failures are counted as the owner counts them.
 */
export function followDeviceOwner(surface: object, owner: OwnedDevice): FollowedSurface {
  const device = followDevice(surface);
  const stop = () => {
    stopStates();
    stopFailures();
  };
  const apply = (state: OwnedDevice["state"]) => {
    if (state === "disposed") {
      stop();
      device.release();
    } else device.set(state);
  };
  // A loss is told to failure listeners before state listeners: its message is logged before the state reads "lost".
  const stopFailures = owner.onFailure((failure) => device.failed(failure.kind, failure.message, owner.failures));
  const stopStates = owner.onStateChange(apply);
  apply(owner.state);
  return {
    drawsNoMore() {
      stop();
      device.set("unavailable");
    },
    release() {
      stop();
      device.release();
    },
  };
}
