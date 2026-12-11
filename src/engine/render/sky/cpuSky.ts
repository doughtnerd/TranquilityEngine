/**
 * The procedural sky on the CPU (ADR 0727): `skyColor`, the very KSL the GPU draws (`skySource.ts`), run as JavaScript
 * for a frame's packed uniforms. The lightmap bake reads its environment from it, so baked light sees the drawn sky.
 *
 * The atmosphere's multiple scattering table is sampled bilinearly with clamped edges, as the GPU's sampler reads it;
 * the moon, Milky Way and cloud textures read flat white (a bake frame draws no discs, stars or volumetric clouds).
 */
import { sampleMultipleScattering, skyMultipleScattering } from "../../sky/atmosphereLut";
import { SKY, SKY_UNIFORMS } from "./skySource";
import { packSkyUniforms, type SkyFrame } from "./skyUniforms";

/** The sky's radiance by unit direction (linear RGB, in the frame's output units: nits with physical units). */
export type SkyRadiance = (dir: readonly number[]) => [number, number, number];

/** `skyColor` for `frame` (see the module comment). */
export function cpuSky(frame: SkyFrame): SkyRadiance {
  const packed = packSkyUniforms(frame);
  const uniforms: Record<string, number[]> = {};
  SKY_UNIFORMS.forEach((name, i) => (uniforms[name] = Array.from(packed.subarray(i * 4, i * 4 + 4))));
  const table = skyMultipleScattering(frame.settings);
  const white = () => [1, 1, 1, 1];
  const fn = SKY.js({
    uniforms,
    textures: { moonTex: white, milkyTex: white, cloudTex: white, msLut: table ? (uv) => sampleMultipleScattering(table, uv[0]!, uv[1]!) : white },
  }).fn("skyColor");
  return (dir) => {
    const c = fn([dir[0]!, dir[1]!, dir[2]!]) as number[];
    return [c[0]!, c[1]!, c[2]!];
  };
}
