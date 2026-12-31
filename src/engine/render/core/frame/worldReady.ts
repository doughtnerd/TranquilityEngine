/**
 * @internal Whether what a World is drawn with is on the core's device: what a reflection probe waits for before it takes
 * its picture (task D13b of milestone CM4; review finding Q41: a capture taken before the lightmaps, the textures and the
 * environment had come kept a World without them for good).
 *
 * A row writer that has files to wait for says so once ({@link waitsFor}), with a function that answers whether each of
 * them is on the device or can't be had. The models are looked at here ({@link ModelsReady}): their loader is shared by
 * every surface. What the core itself has yet to make, its pipelines, it answers for itself: a face drawn while one was
 * missing does not count (`render-core/src/passes/captures/mod.rs`).
 */
import type { World } from "../../../core/World";
import { beginMeshLookups, endMeshLookups, meshesIfLoaded, modelLoadVersion } from "../../../scene/models";
import { MeshRenderer } from "../../components";
import type { CoreHost } from "../CoreHost";

const waits = new WeakMap<CoreHost, (() => boolean)[]>();

/** What draws through `host` is there only once `ready` says so, from now on. */
export function waitsFor(host: CoreHost, ready: () => boolean): void {
  const parts = waits.get(host);
  if (parts === undefined) waits.set(host, [ready]);
  else parts.push(ready);
}

/** Whether every part of `host` has what it draws with, or can't have it. */
export function worldReady(host: CoreHost): boolean {
  const parts = waits.get(host);
  if (parts === undefined) return true;
  for (let i = 0; i < parts.length; i++) if (!parts[i]!()) return false;
  return true;
}

/** Whether a World's models have loaded, or can't be. Every renderer is looked at again only when a model's load began or ended. */
export class ModelsReady {
  private world: World | null = null;
  /** `modelLoadVersion()` at the last look, and what it found. */
  private at = -1;
  private found = false;

  ready(world: World): boolean {
    const version = modelLoadVersion();
    if (this.world === world && this.at === version) return this.found;
    this.world = world;
    const renderers = world._componentsOfType(MeshRenderer);
    this.found = true;
    beginMeshLookups();
    try {
      for (let i = 0; i < renderers.length && this.found; i++) {
        const r = renderers[i]!;
        this.found = !r.isActiveAndEnabled || meshesIfLoaded(r.mesh) !== null;
      }
    } finally {
      endMeshLookups();
    }
    // (a look may begin a load)
    this.at = modelLoadVersion();
    return this.found;
  }
}
