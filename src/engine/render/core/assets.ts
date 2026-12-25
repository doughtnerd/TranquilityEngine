/**
 * Asset upload through the render core (ADR 0827, task C8; `api-and-models.md` section 5.4, ruling R12): the meshes
 * (`assetsMeshes.ts`: the bytes, the kept-copy flags `gpuOnly`, `keptForPicking`, `keptGenerated`), the textures
 * (`assetsTextures.ts`: the GPU texture, its re-fetch handle, the re-fetch after a lost device), and the **GPU memory
 * report** over both ({@link Assets.memory}): what was uploaded, counted as it was handed over, so the report equals
 * the bytes the core was given for the device it has, plus what it keeps on the CPU for its queries and what it holds
 * staged for want of a device.
 *
 * One per core host. Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { MeshAssets, POSITIONS, type MeshMemory, type MeshPositions, type VertexFormat } from "./assetsMeshes";
import { TextureAssets, type Refetch, type TextureMemory } from "./assetsTextures";
import type { DeviceProvider } from "./gpu/DeviceOwner";

/** The GPU memory report: what the assets handed to the core take, in bytes. */
export interface AssetMemory {
  /** Meshes the core holds bytes of, for the device or for its queries. */
  readonly meshes: number;
  /** Mesh vertex and index bytes committed on the current device. */
  readonly meshBytes: number;
  /** Textures with a GPU texture now. */
  readonly textures: number;
  /** Their bytes on the GPU. */
  readonly textureBytes: number;
  /** `meshBytes` and `textureBytes`: what the assets take on the current device. */
  readonly gpuBytes: number;
  /** The CPU copies the core keeps for its queries (12 bytes a vertex, 4 an index). */
  readonly keptBytes: number;
  /** Mesh bytes the core holds staged because there was no device to commit them to. */
  readonly stagedBytes: number;
}

/** See the file's header. */
export class Assets<D extends MeshPositions = MeshPositions> {
  readonly meshes: MeshAssets<D>;
  readonly textures = new TextureAssets();

  constructor(format: VertexFormat<D> = POSITIONS as VertexFormat<D>) {
    this.meshes = new MeshAssets(format);
  }

  /**
   * Follows the losses of `provider`'s devices: the meshes' and textures' GPU bytes are gone at a loss, and the
   * textures are re-fetched through `refetch` when the replacement is restored (`assetsTextures.ts`). Returns the
   * call that stops it.
   */
  watch(provider: Pick<DeviceProvider, "onFailure" | "addRestoreStep">, refetch: Refetch): () => void {
    return this.textures.watch(provider, refetch, () => this.meshes.deviceLost());
  }

  /** The GPU memory report, now. */
  memory(): AssetMemory {
    const meshes: MeshMemory = { meshes: 0, gpuBytes: 0, keptBytes: 0, stagedBytes: 0 };
    this.meshes.measure(meshes);
    const textures: TextureMemory = { textures: 0, gpuBytes: 0 };
    this.textures.measure(textures);
    return {
      meshes: meshes.meshes,
      meshBytes: meshes.gpuBytes,
      textures: textures.textures,
      textureBytes: textures.gpuBytes,
      gpuBytes: meshes.gpuBytes + textures.gpuBytes,
      keptBytes: meshes.keptBytes,
      stagedBytes: meshes.stagedBytes,
    };
  }
}
