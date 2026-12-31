/**
 * @internal The World's fog of a frame's settings (`FrameSettings.fog_*`, `height_fog`, `volumetric_fog`; task D12a of
 * milestone CM4): what `frame/fogRows.ts` sets in its `prepare` and the host writes for the core. The host's
 * `FrameInputs` holds them, clears them before each frame's `prepare` ({@link clearFog}) and writes them with the rest
 * ({@link writeFog}). Unset, 0: a World with no `Fog`.
 */
import { FRAME_SETTINGS } from "../abi";

/** Where each four of {@link FogInputs.fog} begin, in the record's order. */
export const FOG_VALUE = { color: 0, distance: 4, height: 8, volumetric: 12, albedo: 16, wind: 20, grid: 23, light: 24 } as const;
/** The numbers of {@link FogInputs.fog}. */
export const FOG_VALUES = 28;

export interface FogInputs {
  /** One of `FOG_MODE_*`, and bits of `FOG_FLAGS`. */
  fogMode?: number;
  fogFlags?: number;
  /** The host's id of the volumetric fog's graph; 0: the built-in one. */
  fogMaterial?: number;
  /** The record's seven fields of four numbers ({@link FOG_VALUE}). */
  fog?: ArrayLike<number> | undefined;
  /** The tier's particle quality, one of `PARTICLE_QUALITY_*`: how many fog volumes a view draws (8, or 4 at low). */
  particleQuality?: number;
}

/** No fog, until a feed's `prepare` says one. */
export function clearFog(inputs: FogInputs): void {
  inputs.fogMode = inputs.fogFlags = inputs.fogMaterial = inputs.particleQuality = 0;
  inputs.fog = undefined;
}

const F = FRAME_SETTINGS.fields;
/** Each four numbers' place in the record, by their place in {@link FogInputs.fog} over four (`fogGrid` stands behind `fogWind`'s three). */
const OFFSETS = [F.fogColor, F.fogDistance, F.heightFog, F.volumetricFog, F.fogAlbedo, F.fogWind, F.fogLight].map((field) => field.offset);

/** Writes `inputs` into the settings record at `at`. */
export function writeFog(data: DataView, at: number, inputs: FogInputs): void {
  const values = inputs.fog;
  data.setUint8(at + F.fogMode.offset, inputs.fogMode ?? 0);
  data.setUint8(at + F.fogFlags.offset, inputs.fogFlags ?? 0);
  data.setUint32(at + F.fogMaterial.offset, inputs.fogMaterial ?? 0, true);
  data.setUint8(at + F.particleQuality.offset, inputs.particleQuality ?? 0);
  // (a write in each arm, not one of a chosen value, which is a number made anew each frame: `CoreHost.frame`)
  if (values === undefined) for (let i = 0; i < FOG_VALUES; i++) data.setFloat32(at + OFFSETS[i >> 2]! + (i & 3) * 4, 0, true);
  else for (let i = 0; i < FOG_VALUES; i++) data.setFloat32(at + OFFSETS[i >> 2]! + (i & 3) * 4, values[i]!, true);
}
