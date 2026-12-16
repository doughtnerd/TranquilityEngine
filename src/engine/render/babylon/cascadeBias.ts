/**
 * A cascaded shadow map's normal bias per cascade (ADR 0688, as built). Babylon gives a cascaded generator one normal
 * bias in metres for every cascade, but a far cascade's texels are many times a near one's: a bias that suits the near
 * cascade left the far one's lit ground shadowing itself in diagonal bands (acne), and one that suits the far cascade
 * detaches near shadows from their casters. Here each cascade, as it renders, gets the Light's bias plus a share of its
 * own texel (`cascadeNormalBias`).
 */
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { cascadeNormalBias, type ShadowKernel } from "../lights/lightRules";

/** What this reads and sets of Babylon's cascaded generator (a frame graph task types it as a plain generator). */
export interface CascadedGenerator {
  normalBias: number;
  getShadowMap(): RenderTargetTexture | null;
  getCascadeProjectionMatrix(cascade: number): Matrix | null;
}

interface CascadeBias {
  normalBias: number;
  kernel: ShadowKernel;
  mapSize: number;
}

/** Per shadow map (a generator makes a new one when it rebuilds, dropping the old one's observers). */
const hooked = new WeakMap<RenderTargetTexture, CascadeBias>();

/** Where the Light's normal bias and map size are read from (a shadow request). */
export interface CascadeBiasSource {
  readonly normalBias: number;
  readonly mapSize: number;
}

/**
 * Keeps the generator's cascades biased by their texel size from the Light's `normalBias`, the PCF kernel and the map
 * size. Call it each frame (it hooks a shadow map once, then only updates the values); allocates nothing after that.
 *
 * Takes the object that holds the numbers, not the numbers: a fractional number read from an object's field and handed
 * to a call V8 doesn't inline is boxed (a 16-byte heap number per call). Whether the caller's optimised code inlines this
 * depends on its inlining budget and call feedback, which vary run to run (the CPU pass 4 allocation flake).
 */
export function biasCascadesByTexel(generator: CascadedGenerator, light: CascadeBiasSource, kernel: ShadowKernel): void {
  const normalBias = light.normalBias, mapSize = light.mapSize;
  const map = generator.getShadowMap();
  if (!map) return;
  const bias = hooked.get(map) ?? hook(generator, map, normalBias, kernel, mapSize);
  bias.normalBias = normalBias;
  bias.kernel = kernel;
  bias.mapSize = mapSize;
}

/** Hooks `map` once. Its own function: a closure in the per-frame caller would allocate its context on every call. */
function hook(generator: CascadedGenerator, map: RenderTargetTexture, normalBias: number, kernel: ShadowKernel, mapSize: number): CascadeBias {
  const made: CascadeBias = { normalBias, kernel, mapSize };
  // After Babylon's own observer, which selects the layer's cascade.
  map.onBeforeRenderObservable.add((layer) => {
    const projection = generator.getCascadeProjectionMatrix(layer ?? 0);
    generator.normalBias = cascadeNormalBias(made.normalBias, projection ? projection.m[0] : 0, made.mapSize, made.kernel);
  });
  hooked.set(map, made);
  return made;
}
