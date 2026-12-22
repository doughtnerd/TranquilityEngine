/**
 * Test support: Babylon's NullEngine set up so a point light's shadow map is of the kind that keeps its static casters
 * (ADR 0711 §2, `localShadows.ts`), and a record of what a map's render draws and with which blend.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";

/** Call before a shadow generator is made on `engine`. */
export function halfFloatCubeMaps(engine: NullEngine): void {
  // Half-float maps, which blend by the minimum everywhere (the null engine says it has none).
  const caps = engine.getCaps();
  caps.textureHalfFloatRender = true;
  caps.textureHalfFloatLinearFiltering = true;
  // The null engine makes a cube render target without its texture: made as it makes its flat ones.
  const flat = engine.createRenderTargetTexture.bind(engine);
  engine.createRenderTargetCubeTexture = (size, options) => {
    const target = flat(size, options ?? false);
    target.texture!.isCube = true;
    return target;
  };
}

/**
 * Renders `generator`'s map as Babylon does when its task runs and gives each caster's draw as "mesh face", with " min"
 * when it was blended by the minimum (a mover's state). A caster needs a material to be drawn, and Babylon draws none
 * until it has imported its shadow shaders (the first frames ask for them).
 */
export function mapDraws(engine: NullEngine, generator: ShadowGenerator): () => string[] {
  const map = generator.getShadowMap()!;
  const draws: string[] = [];
  let face = -1;
  map.onBeforeRenderObservable.add((f) => void (face = f));
  generator.onBeforeShadowMapRenderMeshObservable.add((mesh) => void draws.push(`${mesh.name} ${face}${engine.getAlphaMode() === Constants.ALPHA_MIN ? " min" : ""}`));
  return () => {
    draws.length = 0;
    map.render();
    return [...draws];
  };
}

/** `name`'s draw in each of a cube's six faces, as `mapDraws` gives them. */
export const inEveryFace = (name: string, suffix = ""): string[] => [0, 1, 2, 3, 4, 5].map((f) => `${name} ${f}${suffix}`);

/** Calls `step` (a frame) until `done`, giving Babylon's shader imports time between frames. */
export async function framesUntil(step: () => void, done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) {
    step();
    await new Promise((r) => setTimeout(r, 5));
  }
  if (!done()) throw new Error("framesUntil: not done after 400 frames");
}
