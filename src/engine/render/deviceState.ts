/**
 * @internal `Graphics.deviceState`'s state and its sources (ADR 0833, task C13): whether the main surface's graphics
 * device is there (`"ready"`), lost while the engine gets another (`"lost"`), or gone until the page reloads
 * (`"unavailable"`). The engine has no event system (ADR 0017): a game reads the field each frame.
 *
 * **Which device** (point 4): a World's surface's, never a preview's or a thumbnail's (those keep their own devices and
 * are never followed here; `babylon/createEngine.ts` follows only an engine made with `worldSurface`). With several
 * World surfaces alive (the editor's scene view and the game it plays, a game and its tiles) **the main one is the newest
 * that still draws** ({@link Standing}; point 4 as task FX20 amends it), because the field answers a game's question,
 * "is what I draw on there?", and a surface that draws nothing cannot answer it for one that does:
 * - one that draws, its device lost and being replaced included, comes before every other;
 * - then one that is starting, then one that only waits for the page's one render core (another surface has it): each is
 *   read where no surface draws, and passed over beside one that does, so a tile's start, wait or own lost device is
 *   not the game's;
 * - one that draws no more (no device to be had, a start that failed, stopped after too many failures, its device gone
 *   for good) comes last: `"unavailable"` is read only where no other surface is followed.
 *
 * Among equals the newest is the main one; when it goes, the one before it is again. With none, the state is `"ready"`.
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
 * in a row: `core/frame/CoreSurface.ts`) is `"unavailable"` until it is: to a game that is what a device gone for good is
 * ({@link FollowedSurface.drawsNoMore}).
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

/** How far a surface is a World's drawing: the main surface is the newest of the highest standing (the file's header). */
const enum Standing {
  /** It draws nothing more, though it is not disposed. */
  Ended,
  /** It waits for the page's one render core, which another surface has. */
  Waiting,
  /** It is being started. */
  Starting,
  /** It draws, or will again once its device is replaced or its renderer started again. */
  Drawing,
}

class Followed implements FollowedDevice, DeviceReport {
  state: DeviceStateValue = "ready";
  failures = 0;
  lastLoss = "";
  /** The standing its surface said; a device gone for good ends it whatever that was ({@link standing}). */
  said = Standing.Drawing;

  constructor(readonly surface: object) {}

  get standing(): Standing {
    return this.state === "unavailable" ? Standing.Ended : this.said;
  }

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

/** The World surfaces' devices followed now, oldest first. */
const followed: Followed[] = [];

function follow(surface: object): Followed {
  const device = new Followed(surface);
  followed.push(device);
  return device;
}

/**
 * Starts following the device of a World surface that draws (`surface`: the object its diagnostics are asked of by, the
 * engine); it is the main surface's from now until it is released, gone for good, or a newer one that draws is followed.
 * Its state starts `"ready"`.
 */
export function followDevice(surface: object): FollowedDevice {
  return follow(surface);
}

/** `Graphics.deviceState`: the main surface's device's state (the file's header says which that is), `"ready"` with no surface. */
export function mainDeviceState(): DeviceStateValue {
  let main: Followed | null = null;
  for (let i = followed.length - 1; i >= 0; i--) {
    const device = followed[i];
    if (main === null || device.standing > main.standing) main = device;
  }
  return main === null ? "ready" : main.state;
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

/** A World surface whose device owner is followed ({@link followDeviceOwner}), as the surface itself says where it stands. */
export interface FollowedSurface {
  /** The surface draws from now on (its start is done): it is the main one, unless a newer one draws. */
  draws(): void;
  /** The surface waits for the page's one render core: it is passed over while another surface draws or starts. */
  waits(): void;
  /**
   * The surface lives on and draws nothing more (its renderer could not be started, or was given up): its state is
   * `"unavailable"` from now on, whatever becomes of the owner, until {@link release}; it is read where no other
   * surface is followed.
   */
  drawsNoMore(): void;
  /** The surface is gone. Needed only after {@link drawsNoMore}: otherwise the owner's disposal says it. */
  release(): void;
}

/**
 * Follows the device the render core's owner holds for `surface` (ADR 0833 point 3): the field is the owner's state, and
 * the owner's disposal (with its surface) ends it, unless the surface said that it stays and draws nothing more. The
 * owner's failures are counted as the owner counts them. `starting`: the surface does not draw yet, and says when it does
 * ({@link FollowedSurface.draws}).
 */
export function followDeviceOwner(surface: object, owner: OwnedDevice, starting = false): FollowedSurface {
  const device = follow(surface);
  if (starting) device.said = Standing.Starting;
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
    draws() {
      device.said = Standing.Drawing;
    },
    waits() {
      device.said = Standing.Waiting;
    },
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
