/**
 * @internal The worker's end of the page's registrations (CM3 task W12b; `protocol.ts`' uploads `shader`, `plugin` and
 * `shaderFeature`): each made in the worker's core in the order the page made it, so a feature has the bit the page
 * wrote in its rows. The page's end is `pageCalls.ts`, over `frame/shaderRegistry.ts`' records.
 *
 * **For the core's life**, as on the page: there is no free, and a device replaced ends none. The page sends every
 * registration again after either a device or the worker was replaced; the same record again is registered already.
 *
 * **What the core refuses** is counted, and said on the page's console in the core's own words, which name the shader or
 * the plugin: the page drew on as if it were taken, so its materials draw without that code. **No memory for a record
 * now** keeps it here, with every registration after it (their order is the features' bits), and tries it again each
 * frame; that ends when it is taken or refused, or with the worker.
 */
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { MaterialCalls } from "../CoreMemory";
import { shaderRegistry } from "../frame/shaderRegistry";
import { HostBuffers } from "../HostBuffers";
import type { Upload } from "./protocol";
import type { WorkerRefusals } from "./workerRefusals";

type RegistrationUpload = Extract<Upload, { kind: "shader" | "plugin" | "shaderFeature" }>;

const encoder = new TextEncoder();

/** See the file's header. One a worker's core. */
export class WorkerRegistry {
  /** The registrations to make, in the page's order. */
  private readonly waiting: RegistrationUpload[] = [];

  /** @param refusals where what the core refuses is counted and said */
  constructor(private readonly refusals: WorkerRefusals) {}

  /** The frame's registrations, before its packet, after the ones kept for want of memory. */
  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (uploads) {
      for (let i = 0; i < uploads.length; i++) {
        const u = uploads[i]!;
        if (u.kind === "shader" || u.kind === "plugin" || u.kind === "shaderFeature") this.waiting.push(u);
      }
    }
    while (this.waiting.length !== 0 && this.register(host, this.waiting[0]!)) this.waiting.shift();
  }

  /** One registration; false when there is no memory for it now. */
  private register(host: CoreHost, u: RegistrationUpload): boolean {
    const calls = host.memory.call as MaterialCalls, buffers = coreBuffers(host) as HostBuffers;
    const bytes = u.kind === "shaderFeature" ? encoder.encode(u.name) : new Uint8Array(u.record);
    const at = buffers.staged(bytes);
    if (at === 0 && bytes.length !== 0) return false;
    if (u.kind === "shaderFeature") {
      const bit = (calls.material_feature(at, bytes.length) >>> 0) - 1; // (it answers the bit plus 1)
      if (bit < 0) this.refuse(host, `feature "${u.name}"`);
      else if (bit !== u.bit) this.refusals.refuse(`feature ${u.name}`, `the shader feature "${u.name}" has bit ${bit} in the worker's render core and bit ${u.bit} on the page: materials that turn it on draw with another feature's code`);
    } else {
      const call = u.kind === "shader" ? calls.material_shader_register : calls.material_plugin_register;
      if (call(at, bytes.length) >>> 0 !== 1) this.refuse(host, `a ${u.kind}`);
    }
    return true;
  }

  private refuse(host: CoreHost, what: string): void {
    const why = shaderRegistry(host).lastRefusal();
    this.refusals.refuse(`${what}:${why}`, `${what} is not registered with the worker's render core, and its materials draw without its code: ${why}`);
  }
}
