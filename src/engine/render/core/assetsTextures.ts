/**
 * Textures handed to the render core, and their re-fetch after a lost device (ADR 0827, task C8;
 * `api-and-models.md` section 5.4 and ruling R12): "Texture bytes are dropped after upload and fetched again through
 * the host after a lost device (each texture keeps a `refetch` handle the host can resolve)".
 *
 * **A texture** is declared with the GPU texture that holds it (made on the device the renderer shares with the core;
 * the core takes it through an import slot, `CoreHost.textureSlot` and `ImportSlots.ts`, by whoever names it in a row),
 * its size in bytes on the GPU, and its re-fetch handle: a number the host resolves to the texture's source again (a
 * file of the project, the browser's cache). The bytes themselves are never kept here, nor in the core.
 *
 * **A lost device** ({@link TextureAssets.watch}, `DeviceProvider.onFailure` with a loss, then the replacement device's
 * restore step, `DeviceProvider.addRestoreStep`): at the loss every texture's GPU texture is gone (counted in
 * {@link TextureCounts.losses}; {@link TextureAssets.texture} answers null); when the replacement device is restored the
 * re-fetch of every texture is asked of the host, once a texture (counted in `refetchAsked`), and the host's answer, a
 * GPU texture made on the new device from the fetched bytes, takes the old one's place (`refetched`; `refetchFailed`
 * when the host could not). The re-fetches are not awaited by the restore step: the device is handed on at once, and a
 * texture comes back when its fetch does. Re-importing it into the core is whoever names it, on its next use (the
 * import slots forget every texture with the device). Recovery as a whole is task C22's.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { DeviceProvider } from "./gpu/DeviceOwner";

/**
 * The host's re-fetch: resolves texture handle `refetch` to a GPU texture made again from its source on the device
 * restored, or rejects (or resolves to null) when it cannot.
 */
export type Refetch = (refetch: number) => Promise<unknown> | unknown;

/** What happened to the textures across lost devices. */
export interface TextureCounts {
  /** Devices lost while textures were held. */
  losses: number;
  /** Re-fetches asked of the host: one a texture a lost device took. */
  refetchAsked: number;
  /** Re-fetches the host answered with a texture. */
  refetched: number;
  /** Re-fetches the host could not answer. */
  refetchFailed: number;
}

/** What the textures take on the GPU (see {@link TextureAssets.measure}). */
export interface TextureMemory {
  textures: number;
  gpuBytes: number;
}

/** See the file's header. One per core host. */
export class TextureAssets {
  /** By id: the GPU texture (null: none since a loss), its bytes, its re-fetch handle, and the loss it waits on (0: none). */
  private readonly gpu: unknown[] = [null];
  private readonly bytes: number[] = [0];
  private readonly handle: number[] = [0];
  private readonly waits: number[] = [0];
  /** By id: 1 while declared. */
  private readonly live: number[] = [0];
  private readonly freed: number[] = [];
  readonly counts: TextureCounts = { losses: 0, refetchAsked: 0, refetched: 0, refetchFailed: 0 };

  /**
   * Declares a texture: `texture` is its GPU texture, `bytes` its size on the GPU, `refetch` the handle the host
   * resolves to its source again. Returns its id (never 0).
   */
  declare(texture: unknown, bytes: number, refetch: number): number {
    const id = this.freed.length > 0 ? this.freed.pop()! : this.live.length;
    this.gpu[id] = texture;
    this.bytes[id] = bytes;
    this.handle[id] = refetch;
    this.waits[id] = 0;
    this.live[id] = 1;
    return id;
  }

  /** The GPU texture of texture `id`: null for a freed id, and after a lost device until its re-fetch is answered. */
  texture(id: number): unknown {
    return this.live[id] === 1 ? this.gpu[id] : null;
  }

  /** Forgets texture `id` (its maker destroys its GPU texture). A re-fetch still on its way is dropped when it comes. */
  free(id: number): void {
    if (this.live[id] !== 1) return;
    this.live[id] = 0;
    this.gpu[id] = null;
    this.waits[id] = 0;
    this.freed.push(id);
  }

  /** Adds what the textures take to `out`: those with a GPU texture now. */
  measure(out: TextureMemory): void {
    for (let id = 1; id < this.live.length; id++) {
      if (this.live[id] !== 1 || this.gpu[id] === null) continue;
      out.textures++;
      out.gpuBytes += this.bytes[id]!;
    }
  }

  /**
   * Re-fetches through `refetch` after every device `provider` loses (the file's header). Returns the call that
   * stops it. `lost` is told of each loss after the textures (the meshes' `MeshAssets.deviceLost`).
   */
  watch(provider: Pick<DeviceProvider, "onFailure" | "addRestoreStep">, refetch: Refetch, lost?: () => void): () => void {
    let loss = 0;
    const stopFailures = provider.onFailure((failure) => {
      if (failure.kind !== "lost") return;
      loss = this.lose();
      lost?.();
    });
    const stopRestore = provider.addRestoreStep(() => {
      if (loss !== 0) this.ask(refetch, loss);
      loss = 0;
    });
    return () => {
      stopFailures();
      stopRestore();
    };
  }

  /** The textures' side of a loss: every GPU texture is gone, and each waits on this loss's re-fetch. Returns the loss's number. */
  private lose(): number {
    const loss = ++this.counts.losses;
    for (let id = 1; id < this.live.length; id++) {
      if (this.live[id] !== 1) continue;
      this.gpu[id] = null;
      this.waits[id] = loss;
    }
    return loss;
  }

  /** Asks the host for every texture waiting on loss `loss`; an answer for a texture freed or lost again is dropped. */
  private ask(refetch: Refetch, loss: number): void {
    for (let id = 1; id < this.live.length; id++) {
      if (this.live[id] !== 1 || this.waits[id] !== loss) continue;
      this.counts.refetchAsked++;
      const failed = (): void => {
        if (this.waits[id] === loss) this.counts.refetchFailed++;
      };
      let answer: Promise<unknown>;
      try {
        answer = Promise.resolve(refetch(this.handle[id]!));
      } catch {
        failed();
        continue;
      }
      answer.then((texture) => {
        if (this.live[id] !== 1 || this.waits[id] !== loss) return;
        if (texture === null || texture === undefined) return failed();
        this.gpu[id] = texture;
        this.waits[id] = 0;
        this.counts.refetched++;
      }, failed);
    }
  }
}
