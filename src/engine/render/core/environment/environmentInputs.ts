/**
 * @internal The environment's values of a frame's settings (layout revision 15, `FrameSettings.environment_*`; task
 * D13a of milestone CM4): what `frame/environmentRows.ts` sets in its `prepare` and the host writes for the core. The
 * host's `FrameInputs` holds them, clears them before each frame's `prepare` ({@link clearEnvironment}) and writes them
 * with the rest ({@link writeEnvironment}). Unset, 0: a World with no environment light.
 */
import { FRAME_SETTINGS } from "../abi";

export interface EnvironmentInputs {
  /** Bits of `ENVIRONMENT_FLAGS`. */
  environmentFlags?: number;
  /** The light's intensity as the component has it, the skybox's, the skybox's blur (0 to 1), and the turn in radians. */
  environment?: ArrayLike<number> | undefined;
  /** The map's texture (the core's table, format `RGBA16_FLOAT`), or 0; and what steps when its texels are others. */
  environmentImage?: number;
  environmentPrefilterVersion?: number;
}

/** No environment light, until a feed's `prepare` says one. */
export function clearEnvironment(inputs: EnvironmentInputs): void {
  inputs.environmentFlags = inputs.environmentImage = inputs.environmentPrefilterVersion = 0;
  inputs.environment = undefined;
}

/** Writes `inputs` into the settings record at `at`. */
export function writeEnvironment(data: DataView, at: number, inputs: EnvironmentInputs): void {
  const f = FRAME_SETTINGS.fields, values = inputs.environment;
  data.setUint8(at + f.environmentFlags.offset, inputs.environmentFlags ?? 0);
  // (a write in each arm, not one of a chosen value, which is a number made anew each frame: `CoreHost.frame`)
  if (values === undefined) for (let i = 0; i < 4; i++) data.setFloat32(at + f.environment.offset + i * 4, 0, true);
  else for (let i = 0; i < 4; i++) data.setFloat32(at + f.environment.offset + i * 4, values[i]!, true);
  data.setUint32(at + f.environmentImage.offset, inputs.environmentImage ?? 0, true);
  data.setUint32(at + f.environmentPrefilterVersion.offset, inputs.environmentPrefilterVersion ?? 0, true);
}
