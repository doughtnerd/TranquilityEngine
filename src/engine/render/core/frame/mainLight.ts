/**
 * @internal The frame's main light as a project's code reads it (ruling R120: `uniforms.uMycoMainLightDir`,
 * `uniforms.uMycoMainLightColor`, the Main Light nodes): the way to it, a unit world vector, and its linear colour
 * times its intensity. It is the first of the colour pass's suns (`render-core`'s `passes/lighting/lights.rs`).
 *
 * The light table's writer (`lightRows.ts`) sets it in its `sync`, so every row written in that frame has this
 * frame's. The material rows and the decals' write it into the block of a material that reads it (`graphShaders.ts`):
 * that block is what every template binds (the views, the shadow casters, the decals), where the lights are bound to
 * the colour pass alone.
 *
 * With no directional light that shines it is what Babylon's path gives (`babylon/lighting.ts`, `syncMainLight`): the
 * default rig's sun's way (`babylon/defaultRig.ts`, `DEFAULT_SUN_TOWARD`), white.
 */
import type { CoreHost } from "../CoreHost";

const DEFAULT_LENGTH = Math.sqrt(4 * 4 + 10 * 10 + 6 * 6);
/** The way to the default sun and its colour. */
const DEFAULT = [4 / DEFAULT_LENGTH, 10 / DEFAULT_LENGTH, -6 / DEFAULT_LENGTH, 1, 1, 1] as const;

export class MainLight {
  /** The way to it (0 to 2) and its radiance (3 to 5). */
  readonly values = Float32Array.from(DEFAULT);
  /** Moves when {@link values} changed. */
  version = 0;

  /** Takes `next`, laid out as {@link values}; null: no directional light shines. Allocates nothing. */
  take(next: Float32Array | null): void {
    const values = this.values, from = next ?? DEFAULTS;
    for (let i = 0; i < 6; i++) {
      if (values[i] === from[i]) continue;
      values.set(from);
      this.version++;
      return;
    }
  }
}

const DEFAULTS = Float32Array.from(DEFAULT);
const lights = new WeakMap<CoreHost, MainLight>();

/** `host`'s main light. */
export function mainLightOf(host: CoreHost): MainLight {
  let light = lights.get(host);
  if (light === undefined) lights.set(host, (light = new MainLight()));
  return light;
}
