/**
 * @internal The port through which the host's code reaches the buffers on the render core's device and their
 * readbacks, on either thread (CM3 task W12a, finishing seam S0b's page side; ruling R105): the same five calls
 * whether the core runs on the page (`HostBuffers.ts`, over the module's `buffer_*` and `readback_*` exports) or in a
 * worker (`worker/pageBuffers.ts`: the calls ride the frame's packet as uploads, and the readbacks come back with the
 * worker's answers). A kind's host code asks `coreBuffers(context.host)` for the port of the host its row writer was
 * given (`frame/hooks.ts`' `CoreFrameContext.host`) and never knows which thread draws.
 *
 * **The contract is `HostBuffers.ts`'**, unit for unit (handles never 0 and dead once freed or once the core's device
 * is replaced, which `CoreHost.deviceAttaches` moving says; sizes and offsets multiples of 4; a channel below 2³¹; a
 * readback dropped, never late; the bytes a sink is handed are its own only while it runs). What differs in a worker
 * is said by `worker/pageBuffers.ts`: when a refusal can be known, and a readback's two extra frames.
 *
 * Imports the host's type and `HostBuffers.ts` only.
 */
import type { CoreHost } from "./CoreHost";
import { HostBuffers, type ReadbackSink } from "./HostBuffers";

/** The buffers' calls (`HostBuffers.ts` has each one's contract). */
export interface CoreBuffers {
  alloc(bytes: number, usage: number): number;
  write(buffer: number, offset: number, data: Uint8Array): number;
  free(buffer: number): number;
  request(buffer: number, offset: number, bytes: number, channel: number): number;
  drain(sink: ReadbackSink): number;
}

const ports = new WeakMap<CoreHost, CoreBuffers>();

/** The buffers of `host`'s core: the port a worker's page half set for it, or the module's own (`HostBuffers`), made once a host. */
export function coreBuffers(host: CoreHost): CoreBuffers {
  let port = ports.get(host);
  if (!port) ports.set(host, (port = new HostBuffers(host)));
  return port;
}

/**
 * The port for `host` (a page half's host over the page-side module, whose core is in a worker: `worker/pageFrame.ts`);
 * null takes it away.
 */
export function provideBuffers(host: CoreHost, port: CoreBuffers | null): void {
  if (port) ports.set(host, port);
  else ports.delete(host);
}
