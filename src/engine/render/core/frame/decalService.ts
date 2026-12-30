/**
 * @internal Which decal service a core's render host answers with: the decal rows' writer (`decalRows.ts`) puts itself
 * here while it runs, and `CoreRenderHost.decals` reads it when a feature makes a batch. Apart from both, so that
 * neither imports the other.
 */
import type { DecalHost } from "../../decals";
import type { CoreHost } from "../CoreHost";

const services = new WeakMap<CoreHost, DecalHost>();

/** `service` draws `host`'s decals from now on. Returns the call that takes it away (nothing when another has followed it). */
export function serveDecals(host: CoreHost, service: DecalHost): () => void {
  services.set(host, service);
  return () => {
    if (services.get(host) === service) services.delete(host);
  };
}

/** What draws `host`'s decals, or null while nothing does. */
export function decalsOf(host: CoreHost): DecalHost | null {
  return services.get(host) ?? null;
}
