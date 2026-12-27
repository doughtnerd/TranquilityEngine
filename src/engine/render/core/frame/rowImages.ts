/**
 * @internal The images a resolver's material rows were written with (`graphShaders.ts`, `hairSkinEye.ts`): each one's
 * sampler as a row holds it, read from its import settings once, so a row written again (a value animates) makes
 * nothing, and whether any image's settings are others now, so the resolver has its rows written again.
 */
import { Assets } from "../../../scene/Assets";
import { samplingOf, samplingSource } from "../../materialResolution";
import { MATERIAL_SAMPLER } from "../abi";

interface Image {
  /** Its sidecar as read (`samplingSource`). */
  readonly settings: object | undefined;
  readonly sampler: number;
}

export class RowImages {
  private readonly images = new Map<string, Image>();

  /** The `MATERIAL_SAMPLER` bits `image` (a project path) is sampled with on a mesh: its settings' as a row first asked. */
  sampler(image: string): number {
    let held = this.images.get(image);
    if (held === undefined) {
      const { wrap, filter } = samplingOf(Assets.importSettings(image), "surface");
      let sampler = 0;
      if (wrap === "clamp") sampler |= MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
      if (wrap === "mirror") sampler |= MATERIAL_SAMPLER.MIRROR;
      if (filter === "nearest") sampler |= MATERIAL_SAMPLER.NEAREST;
      this.images.set(image, (held = { settings: samplingSource(image), sampler }));
    }
    return held.sampler;
  }

  /** Whether an image's import settings changed since a row asked; those that did are forgotten, and read when next asked for. */
  changed(): boolean {
    let changed = false;
    for (const [image, { settings }] of this.images) {
      if (samplingSource(image) === settings) continue;
      this.images.delete(image);
      changed = true;
    }
    return changed;
  }
}
