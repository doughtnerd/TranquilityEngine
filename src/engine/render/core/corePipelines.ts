/**
 * @internal Whether the pipelines a host's rows asked for are made, whichever thread draws them (task FX23, the
 * register's Q2). What fades in once it can draw whole (a static cell's block, `frame/staticBlockRows.ts`; an HLOD
 * proxy, `frame/hlodRows.ts`) lists its rows, then waits until the core has no pipeline left to make. In a core on the page
 * that is a read of its diagnostics; the page half of a core in a worker makes no pipeline, and reads the answer of a
 * frame that had the rows (`worker/pagePipelines.ts`). A row writer asks `corePipelines(context.host)` and never knows
 * which it is.
 *
 * Imports the host's type only.
 */
import type { CoreHost } from "./CoreHost";

export interface CorePipelines {
  /** The mark of the rows being written now: what they ask for is made once {@link settled} has reached it. 0 or more. */
  mark(): number;
  /** The last mark whose pipelines are all made, as far as the host knows: -1 while there is none. Read once a frame. */
  settled(): number;
}

/** A core on the page: every row it holds was drawn by its last frame, so nothing left to make is everything made. */
class HostPipelines implements CorePipelines {
  constructor(private readonly host: CoreHost) {}

  mark(): number {
    return 0;
  }

  settled(): number {
    return this.host.diagnostics().pipelinesSettled ? 0 : -1;
  }
}

const ports = new WeakMap<CoreHost, CorePipelines>();

/** The pipelines of `host`'s core: the port a worker's page half set for it, or the core's own count, made once a host. */
export function corePipelines(host: CoreHost): CorePipelines {
  let port = ports.get(host);
  if (!port) ports.set(host, (port = new HostPipelines(host)));
  return port;
}

/** The port for `host`, a page half's (`worker/pageFrame.ts`), before any row writer asks for it. */
export function providePipelines(host: CoreHost, port: CorePipelines): void {
  ports.set(host, port);
}
