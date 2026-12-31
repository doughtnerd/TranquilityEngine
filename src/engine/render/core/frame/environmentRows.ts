/**
 * @internal The core frame's environment (ADR 0834; task D13a of milestone CM4): the row writer that reads a World's
 * `Environment` into the frame's settings ({@link EnvironmentInputs}) and its map into the core's texture table, without
 * Babylon. What Babylon does with the same component (`babylon/environmentRig.ts`) is this file's oracle:
 *
 * - **the Environment** is the World's first active one (`worldSky.ts`);
 * - **its map** is read by `core/environment/environmentImage.ts` and sent unfiltered (a filtered `.env` or `.dds` with
 *   its levels): the core makes its cube and projects its harmonics (`render-core/src/passes/environment/`). A
 *   `*.sky.json` is the sky's own: no image, and no studio;
 * - **the studio room** (`ENVIRONMENT_FLAGS.STUDIO`) lights a World with no Environment, one whose map is empty, and one
 *   whose map is on its way or can't be read. What the core then takes of the intensity is its own (0.4 of it);
 * - **the numbers** go as the component has them: the intensity, the skybox's intensity and blur, and the turn in
 *   radians. A change of one is a number in the settings: the map is neither read nor sent, nor filtered, again;
 * - **the skybox** is asked for (`SKYBOX`) while there is a map to show, as Babylon shows none for the studio.
 *
 * **A map that can't be read** is said by its name, once for each reason, and the scene draws as with none; one that
 * was read before stays as it was. It is read again when its file changes (a cubemap asset: any of its images).
 *
 * **Its texels** are kept only until the core takes them (`texture_write`: 0, no device or no memory yet, offered again
 * each frame; 2, never on this device). A replaced device, and one that had no memory for what it took
 * (`texture_answer`), have the file read again into the same texture; `environmentPrefilterVersion` steps each time a
 * whole map was taken, one count for every map, so it names one map's texels. The core lets the texels of a map it
 * filtered go once its cube is shown, and keeps the handle, which is freed when another map is asked for, or none.
 *
 * **A load waits for the map** (ADR 0189; {@link EnvironmentRows.settled}): until the core says that version was shown, or
 * refused (`Diagnostics.environment_settled`).
 *
 * **Cost.** A steady frame reads the component's fields, writes four numbers, and allocates nothing.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import { onceWarner } from "../../../core/onceWarnings";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { Environment } from "../../components";
import { ENVIRONMENT_FLAGS, TEXTURE_FORMAT_RGBA16_FLOAT, TEXTURE_KIND_CUBE } from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import { environmentMapFiles, environmentMapKind, readEnvironmentMap, type EnvironmentImageDecoder } from "../environment/environmentImage";
import type { EnvironmentInputs } from "../environment/environmentInputs";
import type { LightImage } from "../environment/lightImage";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { decodeOnPage } from "./materialTextures";
import { waitsFor } from "./worldReady";

/** `texture_alloc`'s `mips` for the full chain, made by the core. */
const GENERATE_MIPS = 0;
/** `texture_write`'s answers, and `texture_answer`'s. */
const TAKEN = 1, REFUSED_FOR_GOOD = 2;
const WAITING = 0, AGAIN = 2;

/** The texture table's exports (`render-wasm/src/exports/textures.rs`). */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
  texture_free(texture: number): number;
  /** Not in the page's module of a World drawn in a worker: the worker's core hears. */
  texture_answer?(texture: number): number;
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

class EnvironmentRows implements RowWriter {
  private readonly calls: TextureCalls;
  private readonly fail = onceWarner({ prefix: "[myco] ", log: (m) => console.error(m) });
  private readonly warn = onceWarner({ prefix: "[myco] " });

  /** The component's map as it is written, and as a project path; the files it is read from. */
  private written = "";
  private path = "";
  private files: readonly string[] = [];
  /** The map is a procedural sky, whose light is the sky's. */
  private sky = false;
  /** Counts the times a map was asked for: a read that is not the last is dropped when it lands. */
  private read = 0;
  private reading = false;

  /** The core's texture (0: none), and what it was made as. */
  private texture = 0;
  private width = 0;
  private height = 0;
  private layers = 0;
  private levels = 0;
  /** What the core has not taken yet, and how many of its layers it has. */
  private waiting: LightImage | null = null;
  private taken = 0;
  /** The device it took them on. */
  private sentTo = -1;
  /** The device the whole map was taken on (`CoreHost.deviceAttaches`); -1: none. */
  private device = -1;
  /** The device has yet to say it had the memory. */
  private unvouched = false;
  private version = 0;

  private flags = 0;
  /** `FrameSettings.environment`. */
  private readonly values = new Float32Array(4);
  private readonly unhear: () => void;

  constructor(
    private readonly context: CoreFrameContext,
    private readonly decode: EnvironmentImageDecoder,
  ) {
    this.calls = context.host.memory.call as unknown as TextureCalls;
    waitsFor(context.host, () => this.settled());
    this.unhear = Assets.onChanged((path) => {
      if (this.files.includes(path)) this.load();
    });
  }

  sync(world: World): void {
    let env: Environment | null = null;
    const all = world._componentsOfType(Environment);
    for (let i = 0; i < all.length && env === null; i++) if (all[i]!.isActiveAndEnabled) env = all[i]!;
    const map = env === null ? "" : env.map;
    if (map !== this.written) this.use(map);
    const values = this.values;
    if (env === null) {
      values[0] = 1;
      values[1] = values[2] = values[3] = this.flags = 0;
      return;
    }
    values[0] = Math.max(0, finite(env.intensity));
    values[1] = Math.max(0, finite(env.skyboxIntensity));
    values[2] = Math.min(1, Math.max(0, finite(env.skyboxBlur)));
    values[3] = (finite(env.rotation) * Math.PI) / 180;
    this.flags = (env.skybox ? ENVIRONMENT_FLAGS.SKYBOX : 0) | (env.indirectLighting === "baked" ? ENVIRONMENT_FLAGS.BAKED_INDIRECT : 0);
  }

  prepare(_capacities: FrameCapacities, settings: FrameInputs & EnvironmentInputs): void {
    if (this.texture !== 0) this.step();
    let flags = this.flags;
    if (this.texture === 0 && !this.sky) flags = (flags & ~ENVIRONMENT_FLAGS.SKYBOX) | ENVIRONMENT_FLAGS.STUDIO;
    settings.environmentFlags = flags;
    settings.environment = this.values;
    settings.environmentImage = this.texture;
    settings.environmentPrefilterVersion = this.version;
  }

  /**
   * As `BabylonEnvironment.settled`: whether the Environment's map lights the scene, as of the last frame. True when
   * there is nothing to wait for: no map, a procedural sky's, or one that isn't in the project or can't be read.
   */
  settled(): boolean {
    if (this.reading || this.waiting !== null) return false;
    if (this.texture === 0) return true;
    const { host } = this.context;
    return this.device === host.deviceAttaches && host.diagnostics().environmentSettled === this.version;
  }

  releaseWorld(): void {
    this.use("");
  }

  dispose(): void {
    this.unhear();
    this.use("");
  }

  /** The Environment's map is `map` from now on. */
  private use(map: string): void {
    this.written = map;
    const path = normalizeAssetPath(map);
    if (path === this.path) return;
    this.path = path;
    this.read++;
    this.reading = false;
    this.free();
    const kind = path === "" ? null : environmentMapKind(path);
    this.sky = kind === "sky";
    this.files = [];
    if (path === "" || this.sky) return;
    if (kind === null) {
      this.warn(path, `environment map "${path}" isn't an .hdr, .exr, .png, .jpg, .env, .dds, .cubemap.json or .sky.json file; using the built-in environment.`);
      return;
    }
    this.files = [path];
    if (Assets.has(path)) this.load();
    else this.warn(path, `environment map "${path}" isn't in the project; using the built-in environment.`);
  }

  /** Reads the map's file and offers it to the core. */
  private load(): void {
    const read = ++this.read;
    this.reading = true;
    this.files = environmentMapFiles(this.path);
    readEnvironmentMap(this.path, this.decode).then(
      (image) => {
        if (read !== this.read) return;
        this.reading = false;
        this.offer(image);
      },
      (err: unknown) => {
        if (read !== this.read) return;
        this.reading = false;
        this.failed((err as Error)?.message ?? String(err));
      },
    );
  }

  /** The map can't be had, and why: what the device holds of it stays, else there is none. */
  private failed(why: string): void {
    const stays = this.device === this.context.host.deviceAttaches;
    if (!stays) this.free();
    this.fail(`${this.path}|${why}`, `failed to load environment map "${this.path}": ${why}${stays ? "; it stays as it was" : ""}`);
  }

  private offer(image: LightImage): void {
    const { width, height, levels } = image, layers = levels[0]!.length;
    // (a texture of the same shape is written again: the core keeps what it shows of it until the new texels are whole)
    if (this.texture === 0 || width !== this.width || height !== this.height || layers !== this.layers || levels.length !== this.levels) {
      const kind = layers === 6 ? TEXTURE_KIND_CUBE : 0;
      const texture = this.calls.texture_alloc(width, height, layers, kind | TEXTURE_FORMAT_RGBA16_FLOAT, levels.length > 1 ? levels.length : GENERATE_MIPS) >>> 0;
      if (texture === 0) return this.failed(`the core refused it at ${width} × ${height}`);
      this.free();
      this.texture = texture;
      this.width = width;
      this.height = height;
      this.layers = layers;
      this.levels = levels.length;
    }
    this.waiting = image;
    this.taken = 0;
  }

  /** The frame's step of a map that has a texture: what the device said of it, and what it has yet to take. */
  private step(): void {
    const attaches = this.context.host.deviceAttaches;
    if (this.waiting === null && !this.reading) {
      if (this.device !== attaches) this.load();
      else if (this.unvouched) this.hear();
    }
    if (this.waiting !== null) this.send(attaches);
  }

  private hear(): void {
    const answer = this.calls.texture_answer!(this.texture) >>> 0;
    if (answer === WAITING) return;
    this.unvouched = false;
    if (answer !== AGAIN) return;
    this.device = -1;
    this.load();
  }

  /** Gives the core the layers it has not taken, until it takes one no more this frame. */
  private send(attaches: number): void {
    const { levels } = this.waiting!, { calls, layers } = this;
    if (this.sentTo !== attaches) {
      this.sentTo = attaches;
      this.taken = 0;
    }
    for (; this.taken < levels.length * layers; this.taken++) {
      const mip = Math.floor(this.taken / layers), layer = this.taken % layers;
      const texels = levels[mip]![layer]!, length = texels.byteLength;
      const at = calls.texture_stage(length) >>> 0;
      if (at === 0) return;
      // (the staging call may grow the memory: its buffer is read after it)
      new Uint8Array(this.context.host.memory.memory.buffer, at, length).set(new Uint8Array(texels.buffer, texels.byteOffset, length));
      const answer = calls.texture_write(this.texture, mip, at, length, layer) >>> 0;
      if (answer === REFUSED_FOR_GOOD) {
        this.waiting = null;
        return this.failed(`the device refused it at ${this.width} × ${this.height}`);
      }
      if (answer !== TAKEN) return;
    }
    this.waiting = null;
    this.device = attaches;
    this.unvouched = calls.texture_answer !== undefined;
    this.version = (this.version + 1) >>> 0;
  }

  private free(): void {
    if (this.texture !== 0) this.calls.texture_free(this.texture);
    this.texture = 0;
    this.waiting = null;
    this.device = -1;
    this.unvouched = false;
  }
}

/** The environment's writer, its PNG and JPEG images decoded by `decode`. */
export function environmentRowsWith(decode: EnvironmentImageDecoder): RowWriterFactory {
  return (context) => new EnvironmentRows(context, decode);
}

/** The engine's writer (`parts.ts`): images decoded on the page. */
export const environmentRows: RowWriterFactory = environmentRowsWith(decodeOnPage);
