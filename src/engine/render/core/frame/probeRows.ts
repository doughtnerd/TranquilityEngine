/**
 * @internal The World's reflection probes and probe volumes as rows of the core's probe table (ADR 0834; task D13b of
 * milestone CM4), without Babylon. What the core does with them is `render-core/src/passes/captures/mod.rs`; what is done
 * with the same components on Babylon's backend, `babylon/probes.ts` and `babylon/probeVolumes.ts`.
 *
 * **A reflection probe** has a row from the frame it is first seen: its box (turned with its node, not scaled: `size` is in
 * metres), its numbers, and the version of the picture it is to have. **Pictures are made one at a time**: a probe that
 * has none first, then in turn. The core answers what it has (`Diagnostics.probe_capture`), and until it says that a
 * version is shown or refused, no other is asked for.
 *
 * - *Live*: a view of the probe's middle and its pass, a face a frame, those the core has not counted yet, over and over.
 *   Taken once the World is there ({@link worldReady}, review finding Q41); again when the probe has moved, was asked to
 *   (`capture()`), or the quality tier has other faces; in turn all the time with `everyFrame`, whose first picture alone
 *   waits for the World: the next is better anyway, and a World that streams is never done. The tier's `off` has none.
 * - *Baked*: the map's file (`.env`), its sharpest level, sent to the core, which filters it as it filters a live one.
 *   Shown on every tier. One that isn't there or can't be read is said once, and the probe captures.
 *
 * What stands behind the World in a picture: the camera's background, unless the environment is shown behind the World;
 * then nothing, and the environment shows through at the strength it has.
 *
 * **A probe volume** with a baked file (`.lpv`) has a row once its atlas is on the device. One without is not drawn, and
 * the World's scan says so: baking on load is Babylon's.
 *
 * **A replaced device** has no picture and no texel: every probe captures again, every file is read again.
 *
 * **Cost.** A steady frame compares each component's numbers with those it wrote and allocates nothing, live captures
 * included.
 */
import { onceWarner } from "../../../core/onceWarnings";
import { basisToQuaternion } from "../../../core/mat4";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { ReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { PROBE_RESOLUTION } from "../../probeBoxes";
import { loadProbeVolumeFile } from "../../probeVolume/files";
import { sameGrid, probeGrid, type ProbeGrid } from "../../probeVolume/grid";
import { LightProbeVolume } from "../../probeVolume/LightProbeVolume";
import { packProbeTexture, probeTextureSize } from "../../probeVolume/pack";
import { renderSpace } from "../../renderOrigin";
import {
  ENVIRONMENT_FLAGS,
  GEOMETRY_TARGETS,
  PASS,
  PASS_FLAGS,
  PASS_KIND_GEOMETRY,
  PROBE,
  PROBE_FLAGS,
  PROBE_KIND_REFLECTION,
  PROBE_KIND_VOLUME,
  TEXTURE_FORMAT_RGBA16_FLOAT,
  TEXTURE_KIND_CUBE,
  TONE_CURVE_NONE,
  VIEW,
  VIEW_FLAGS,
  VIEW_KIND_PROBE,
  VIEW_PARAMS,
} from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import type { EnvironmentImageDecoder } from "../environment/environmentImage";
import { environmentMapKind, readEnvironmentMap } from "../environment/environmentImage";
import type { EnvironmentInputs } from "../environment/environmentInputs";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { listRoom } from "./listRoom";
import { decodeOnPage } from "./materialTextures";
import { ModelsReady, worldReady } from "./worldReady";

/** `Diagnostics.probe_capture`: the version from bit 8, whether it is shown or refused, and a bit a face taken. */
const SHOWN = 1 << 7, REFUSED = 1 << 6, FACES = 0x3f, VERSIONS = 0xffffff;
/** `texture_write`'s answers, and `texture_answer`'s. */
const TAKEN = 1, REFUSED_FOR_GOOD = 2;
const WAITING = 0, AGAIN = 2;
/** Metres a face sees from, unless the camera sees nearer (Unreal's own near plane). */
const NEAR = 0.1;
/** The least texels a side the core makes a picture of. */
const LEAST_SIDE = 16;
const ALL_LAYERS = 0xffffffff;
/** What a face's geometry pass writes: what every view's does (`viewRows.ts`). */
const TARGETS = GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.NORMAL | GEOMETRY_TARGETS.VELOCITY | GEOMETRY_TARGETS.REFLECTIVITY | GEOMETRY_TARGETS.ALBEDO;
/** Each face's right, up and forward, +X, -X, +Y, -Y, +Z, -Z, as a cube's layers are laid out. */
const AXES: readonly (readonly number[])[] = [
  [0, 0, -1, 0, 1, 0, 1, 0, 0],
  [0, 0, 1, 0, 1, 0, -1, 0, 0],
  [1, 0, 0, 0, 0, -1, 0, 1, 0],
  [1, 0, 0, 0, 0, 1, 0, -1, 0],
  [1, 0, 0, 0, 1, 0, 0, 0, 1],
  [-1, 0, 0, 0, 1, 0, 0, 0, -1],
];
/** The names of a face's view and pass, by face. */
const KEYS = [0xd13b0001, 0xd13b0002, 0xd13b0003, 0xd13b0004, 0xd13b0005, 0xd13b0006] as const;

/** The texture table's exports (`render-wasm/src/exports/textures.rs`). */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
  texture_free(texture: number): number;
  /** Not in the page's module of a World drawn in a worker: the worker's core hears. */
  texture_answer?(texture: number): number;
}

const finite = (v: number, or = 0): number => (Number.isFinite(v) ? v : or);

/** One texture of light on its way to the device: its layers offered each frame until the core has them all. */
class Sending {
  texture = 0;
  private taken = 0;
  private on = -1;

  constructor(
    private readonly host: CoreHost,
    private readonly calls: TextureCalls,
    private readonly layers: readonly Uint16Array[],
    width: number,
    height: number,
    format: number,
  ) {
    this.texture = calls.texture_alloc(width, height, layers.length, format, 1) >>> 0;
  }

  /** Whether the device has the texels; null when it never will. */
  step(): boolean | null {
    if (this.texture === 0) return null;
    const { calls, host, layers } = this;
    if (this.on !== host.deviceAttaches) {
      this.on = host.deviceAttaches;
      this.taken = 0;
    }
    for (; this.taken < layers.length; this.taken++) {
      const texels = layers[this.taken]!, length = texels.byteLength;
      const at = calls.texture_stage(length) >>> 0;
      if (at === 0) return false;
      // (the staging call may grow the memory: its buffer is read after it)
      new Uint8Array(host.memory.memory.buffer, at, length).set(new Uint8Array(texels.buffer, texels.byteOffset, length));
      const answer = calls.texture_write(this.texture, 0, at, length, this.taken) >>> 0;
      if (answer === REFUSED_FOR_GOOD) return null;
      if (answer !== TAKEN) return false;
    }
    if (calls.texture_answer === undefined) return true;
    const answer = calls.texture_answer(this.texture) >>> 0;
    if (answer === AGAIN) this.taken = 0;
    return answer !== AGAIN && answer !== WAITING;
  }

  free(): void {
    if (this.texture !== 0) this.calls.texture_free(this.texture);
    this.texture = 0;
  }
}

/** The numbers a row is written from: centre, half size, rotation, blend, intensity, fourth of the centre. */
const NUMBERS = 13;

/** What both kinds of row share. */
interface Row {
  handle: number;
  row: number;
  /** The writer's pass that last saw its component. */
  seen: number;
  /** What the row was last written with: its numbers, and what it names. */
  readonly numbers: Float32Array;
  flags: number;
  texture: number;
  version: number;
  resolution: number;
  live: number;
}

interface Probe extends Row {
  readonly of: ReflectionProbe;
  /** The baked map it names, as a path (empty: none), and a count of the times it was asked for. */
  map: string;
  read: number;
  /** Its faces as they were read, until the core has filtered them. */
  faces: { readonly side: number; readonly layers: readonly Uint16Array[] } | null;
  /** The map is not there or can't be read: the probe captures. */
  failed: boolean;
  /** It is to have a picture, and which: the file's, or the World's from where it stands. */
  wants: "none" | "baked" | "live";
  /** It has a picture, or the device refused it one; false: one is to be made. */
  pictured: boolean;
  /** Its picture is of its map. */
  baked: boolean;
  /** Where its picture was taken from (the World's own metres), its faces' side, and `_captureRequests` then. */
  x: number;
  y: number;
  z: number;
  side: number;
  requests: number;
}

interface Volume extends Row {
  readonly of: LightProbeVolume;
  file: string;
  read: number;
  /** The probes of the atlas on the device, and of the one on its way. */
  grid: ProbeGrid | null;
  next: ProbeGrid | null;
  sending: Sending | null;
  /** The atlas is on the device: `texture` names it. */
  whole: boolean;
  failed: boolean;
}

const newRow = (): Row => ({ handle: 0, row: 0, seen: 0, numbers: new Float32Array(NUMBERS).fill(NaN), flags: -1, texture: 0, version: 0, resolution: 0, live: 0 });

class ProbeRows implements RowWriter {
  private readonly host: CoreHost;
  private readonly calls: TextureCalls;
  private readonly warn = onceWarner({ prefix: "[myco] " });
  private readonly models = new ModelsReady();
  private readonly unhear: () => void;

  private world: World | null = null;
  private stamp = 0;
  private readonly probes = new Map<ReflectionProbe, Probe>();
  private readonly volumes = new Map<LightProbeVolume, Volume>();
  /** The probes in the World's order. */
  private readonly list: Probe[] = [];
  /** The device everything was made for. */
  private device = -1;
  private versions = 0;
  private tableAsked = false;

  /** The probe whose picture is being made, its map's texels on their way, and the face drawn last. */
  private job: Probe | null = null;
  private jobLive = false;
  private sending: Sending | null = null;
  private asked = false;
  private face = -1;
  /** Where in {@link list} the next turn begins. */
  private turn = 0;
  /** A live probe is without the picture it is to have; and the frames one after another the World was there in since. */
  private waiting = false;
  private readyFor = 0;
  /** This frame's face, and the rows of its view and pass. */
  private drawing = -1;
  private view = 0;
  private pass = 0;
  private background = true;
  private cameras = 0;

  private readonly wanted = new Float32Array(NUMBERS);
  private readonly quaternion = new Float32Array(4);
  private readonly dropUnseen = (entry: Probe | Volume, of: ReflectionProbe | LightProbeVolume): void => {
    if (entry.seen !== this.stamp) this.drop(entry, of);
  };

  constructor(
    context: CoreFrameContext,
    private readonly decode: EnvironmentImageDecoder,
  ) {
    this.host = context.host;
    this.calls = context.host.memory.call as unknown as TextureCalls;
    this.unhear = Assets.onChanged((path) => {
      this.probes.forEach((p) => p.map === path && this.readMap(p));
      this.volumes.forEach((v) => v.file === path && this.readVolume(v));
    });
  }

  // --- The World's components ---------------------------------------------------------------------------------------

  sync(world: World): void {
    this.world = world;
    const stamp = ++this.stamp;
    if (this.device !== this.host.deviceAttaches) this.deviceReplaced();
    this.waiting = false;
    const side = PROBE_RESOLUTION[Graphics.tier.reflectionProbes], list = this.list;
    const probes = world._componentsOfType(ReflectionProbe);
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i]!;
      let entry = this.probes.get(p);
      if (entry === undefined) {
        entry = { ...newRow(), of: p, map: "", read: 0, faces: null, failed: false, wants: "none", pictured: false, baked: false, x: 0, y: 0, z: 0, side: 0, requests: 0 };
        this.probes.set(p, entry);
      }
      entry.seen = stamp;
      if (i < list.length) list[i] = entry;
      else list.push(entry);
      this.syncProbe(world, entry, side);
    }
    if (list.length !== probes.length) list.length = probes.length;
    if (this.probes.size !== probes.length) this.probes.forEach(this.dropUnseen);
    const volumes = world._componentsOfType(LightProbeVolume);
    for (let i = 0; i < volumes.length; i++) {
      const v = volumes[i]!;
      let entry = this.volumes.get(v);
      if (entry === undefined) {
        entry = { ...newRow(), of: v, file: "", read: 0, grid: null, next: null, sending: null, whole: false, failed: false };
        this.volumes.set(v, entry);
      }
      entry.seen = stamp;
      this.syncVolume(entry);
    }
    if (this.volumes.size !== volumes.length) this.volumes.forEach(this.dropUnseen);
  }

  /** Which picture `entry` is to have, and whether the one it has still is it. */
  private syncProbe(world: World, entry: Probe, side: number): void {
    const p = entry.of;
    const map = p.refresh === "baked" ? normalizeAssetPath(p.bakedMap) : "";
    if (map !== entry.map) {
      entry.map = map;
      this.readMap(entry);
    }
    const active = p.isActiveAndEnabled;
    entry.wants = !active ? "none" : map !== "" && !entry.failed ? "baked" : side > 0 ? "live" : "none";
    if (entry.wants === "live") {
      const e = p.node.entity, m = world.worldMatrix64(e), o = e * 16;
      const x = m[o + 12]!, y = m[o + 13]!, z = m[o + 14]!;
      // (in the World's own metres: the render origin's moves are none of the probe's)
      if (entry.baked || entry.side !== side || entry.requests !== p._captureRequests || (p.refresh !== "everyFrame" && (entry.x !== x || entry.y !== y || entry.z !== z))) entry.pictured = false;
    } else if (entry.wants === "baked" && !entry.baked) entry.pictured = false;
    // the tier has no picture of the World any more: its room is given back
    if (active && entry.wants === "none" && entry.handle !== 0) {
      this.freeRow(entry);
      entry.pictured = false;
    }
    if (entry.wants === "live" && !entry.pictured) this.waiting = true;
  }

  private syncVolume(entry: Volume): void {
    const v = entry.of;
    const file = v.refresh === "baked" ? normalizeAssetPath(v.bakedData) : "";
    if (file === entry.file) return;
    entry.file = file;
    this.readVolume(entry);
  }

  // --- The frame ----------------------------------------------------------------------------------------------------

  prepare(capacities: FrameCapacities, settings: FrameInputs & EnvironmentInputs): void {
    const { host, list } = this, rows = list.length + this.volumes.size;
    this.drawing = -1;
    this.cameras = settings.viewCount;
    if (rows === 0) return;
    if (!this.tableAsked) this.tableAsked = host.reserve(PROBE.id, rows);
    capacities.probes = Math.max(capacities.probes ?? 0, rows);
    this.hear();
    if (this.job === null) this.next();
    this.background = ((settings.environmentFlags ?? 0) & ENVIRONMENT_FLAGS.SKYBOX) === 0;
    const drawing = this.nextFace();
    if (drawing < 0) return;
    this.drawing = drawing;
    this.view = settings.viewCount++;
    this.pass = settings.passCount++;
    // (the rows of the core's own passes come after the host's)
    capacities.views = Math.max(capacities.views + 1, settings.viewCount);
    capacities.passes = Math.max(capacities.passes + 1, settings.passCount);
    const room = listRoom(host);
    capacities.instances += room.instances;
    capacities.ranges += room.draws;
  }

  write(): void {
    const { list } = this;
    for (let i = 0; i < list.length; i++) this.writeProbe(list[i]!);
    this.volumes.forEach(this.writeVolume);
    if (this.drawing >= 0) this.writeFace(this.drawing);
  }

  /** Whether every probe and volume of the World that is to light it does, or can't: a load waits for that (ADR 0189). */
  settled(): boolean {
    for (const p of this.list) {
      if (p.wants === "baked" ? !p.pictured : p.wants === "live" && !p.pictured && this.cameras > 0) return false;
    }
    return this.volumesThere();
  }

  /** Whether the baked probes of every volume that is on are on the device, or can't be had: they light the pictures too. */
  private volumesThere(): boolean {
    let there = true;
    if (this.volumes.size !== 0) this.volumes.forEach((v) => (there &&= !v.of.isActiveAndEnabled || v.file === "" || v.failed || v.whole));
    return there;
  }

  releaseWorld(): void {
    this.probes.forEach((p, of) => this.drop(p, of));
    this.volumes.forEach((v, of) => this.drop(v, of));
    this.list.length = 0;
    this.world = null;
    this.waiting = false;
    this.readyFor = 0;
  }

  dispose(): void {
    this.unhear();
    this.releaseWorld();
  }

  // --- The pictures -------------------------------------------------------------------------------------------------

  /** What the core says of the picture being made, and the frame's step of one that is a file's. */
  private hear(): void {
    const { job } = this;
    // the World is there once it was in two frames running: what a model's landing asks for is asked in that frame
    this.readyFor = this.waiting && this.volumesThere() && worldReady(this.host) && this.models.ready(this.world!) ? this.readyFor + 1 : 0;
    if (job === null) return;
    if (this.probes.get(job.of) !== job) return this.endJob();
    if (this.asked) {
      if ((this.answer(job) & (SHOWN | REFUSED)) !== 0) {
        // (a picture that was refused is not asked for again until something changes)
        job.pictured = true;
        job.baked = !this.jobLive;
        if (!this.jobLive) job.faces = null;
        return this.endJob();
      }
    } else {
      const sent = this.sending!.step();
      if (sent === null) {
        this.captureInstead(job, "the device refused it");
        return this.endJob();
      }
      if (sent) this.ask(job, this.sending!.texture);
    }
    if (job.wants !== (this.jobLive ? "live" : "baked")) this.endJob();
  }

  /** The core's word on `job`'s version; 0 while it has none. */
  private answer(job: Probe): number {
    const said = this.host.diagnostics().probeCapture >>> 0;
    return said >>> 8 === (job.version & VERSIONS) ? said : 0;
  }

  /** Takes up the next picture: of a probe that has none, else of the next that wants another. */
  private next(): void {
    const { list } = this;
    let found: Probe | null = null, at = 0;
    for (let k = 0; k < list.length; k++) {
      const i = (this.turn + k) % list.length, p = list[i]!;
      if (p.handle === 0 || !this.due(p)) continue;
      if (found !== null && p.version !== 0) continue;
      found = p;
      at = i;
      if (p.version === 0) break;
    }
    if (found === null) return;
    // (one without a picture is no turn: those that are taken over and over go on where they were)
    if (found.version !== 0) this.turn = at + 1;
    this.job = found;
    this.jobLive = found.wants === "live";
    this.face = -1;
    if (this.jobLive) {
      const e = found.of.node.entity, m = this.world!.worldMatrix64(e), o = e * 16;
      found.x = m[o + 12]!;
      found.y = m[o + 13]!;
      found.z = m[o + 14]!;
      found.side = PROBE_RESOLUTION[Graphics.tier.reflectionProbes];
      found.requests = found.of._captureRequests;
      this.ask(found, 0);
    } else {
      const { side, layers } = found.faces!;
      this.sending = new Sending(this.host, this.calls, layers, side, side, TEXTURE_KIND_CUBE | TEXTURE_FORMAT_RGBA16_FLOAT);
      this.asked = false;
    }
  }

  private due(p: Probe): boolean {
    if (p.wants === "baked") return !p.pictured && p.faces !== null;
    if (p.wants !== "live" || this.cameras === 0) return false;
    const again = p.of.refresh === "everyFrame" && p.version !== 0;
    return again || (!p.pictured && this.there());
  }

  /** Whether the World has what it is drawn with. */
  private there(): boolean {
    return this.readyFor >= 2;
  }

  /** Has the core make `p`'s picture: from `texture`, or from the faces to come. */
  private ask(p: Probe, texture: number): void {
    this.asked = true;
    p.version = ++this.versions;
    p.texture = texture;
    p.live = texture === 0 ? 1 : 0;
    p.flags = -1; // its row is to be written
  }

  private endJob(): void {
    const { job } = this;
    if (job !== null) {
      job.texture = job.live = 0;
      job.flags = -1;
    }
    this.sending?.free();
    this.sending = null;
    this.job = null;
    this.asked = false;
  }

  /** The face this frame draws: the next one the core has not counted; -1: none. */
  private nextFace(): number {
    const { job } = this;
    if (job === null || !this.jobLive || this.cameras === 0) return -1;
    // a World that begins to load while its first picture is taken: the faces wait for it
    if (!this.there() && (job.of.refresh !== "everyFrame" || !job.pictured)) return -1;
    const taken = this.answer(job) & FACES;
    if (taken === FACES) return -1;
    let face = this.face;
    do face = (face + 1) % 6;
    while (taken & (1 << face));
    this.face = face;
    return face;
  }

  // --- The files ----------------------------------------------------------------------------------------------------

  /** Reads `entry`'s baked map, if it names one. */
  private readMap(entry: Probe): void {
    const read = ++entry.read, { map } = entry, name = entry.of.node.name;
    entry.faces = null;
    entry.failed = false;
    if (entry === this.job && !this.jobLive) this.endJob();
    if (map === "") return;
    if (environmentMapKind(map) === null || !Assets.has(map)) return this.captureInstead(entry, "it isn't a map in the project", name);
    readEnvironmentMap(map, this.decode).then(
      (image) => {
        if (read !== entry.read) return;
        const layers = image.levels[0]!;
        if (layers.length !== 6 || image.width !== image.height) this.captureInstead(entry, "it isn't a cube", name);
        else if (image.width < LEAST_SIDE) this.captureInstead(entry, `its faces are smaller than ${LEAST_SIDE} texels`, name);
        else {
          entry.faces = { side: image.width, layers };
          entry.pictured = false;
        }
      },
      (err: unknown) => {
        if (read === entry.read) this.captureInstead(entry, (err as Error)?.message ?? String(err), name);
      },
    );
  }

  private captureInstead(entry: Probe, why: string, name = entry.of.node.name): void {
    entry.failed = true;
    entry.faces = null;
    this.warn(`${entry.map}|${why}`, `reflection probe "${name}": its baked map "${entry.map}" couldn't load (${why}); capturing instead.`);
  }

  /** Reads `entry`'s baked probes, if it names a file. */
  private readVolume(entry: Volume): void {
    const read = ++entry.read, { file, of } = entry, name = of.node.name;
    entry.failed = false;
    if (file === "") return this.letGo(entry);
    const failed = (why: string): void => {
      entry.failed = true;
      this.warn(`${file}|${why}`, `light probe volume "${name}": couldn't load its baked probes "${file}" (${why}); the core frame draws none.`);
    };
    if (!Assets.has(file)) {
      this.letGo(entry);
      return failed("they aren't in the project");
    }
    void loadProbeVolumeFile(Assets.url(file)).then((loaded) => {
      if (read !== entry.read) return;
      if (loaded.data === null) return failed(loaded.error);
      const { grid, coeffs } = loaded.data;
      if (!sameGrid(grid, probeGrid([of.size.x, of.size.y, of.size.z], of.spacing))) this.warn(`stale|${file}`, `light probe volume "${name}": "${file}" was baked for another size or spacing; bake the light probes again.`);
      const [width, height, depth] = probeTextureSize(grid);
      entry.sending?.free();
      entry.sending = new Sending(this.host, this.calls, [packProbeTexture(grid, coeffs)], width, height * depth, TEXTURE_FORMAT_RGBA16_FLOAT);
      entry.next = grid;
    });
  }

  /** The atlas of `entry` is on the device: the one before goes. */
  private arrived(entry: Volume, sending: Sending): void {
    if (entry.texture !== 0) this.calls.texture_free(entry.texture);
    entry.texture = sending.texture;
    entry.sending = null;
    entry.whole = true;
    entry.version = ++this.versions;
    entry.grid = entry.next!;
    entry.resolution = entry.grid.counts[1];
    entry.flags = -1;
  }

  private letGo(entry: Volume): void {
    entry.sending?.free();
    entry.sending = null;
    if (entry.texture !== 0) this.calls.texture_free(entry.texture);
    entry.texture = 0;
    entry.whole = false;
    this.freeRow(entry);
  }

  private deviceReplaced(): void {
    this.device = this.host.deviceAttaches;
    this.endJob();
    this.probes.forEach((p) => {
      p.pictured = false;
      p.version = 0;
      p.flags = -1;
      if (p.map !== "" && !p.failed && p.faces === null) this.readMap(p);
    });
    this.volumes.forEach((v) => {
      if (!v.whole) return;
      // (the core keeps the handle, not the texels)
      this.letGo(v);
      this.readVolume(v);
    });
  }

  // --- The rows -----------------------------------------------------------------------------------------------------

  /** `entry`'s row, made if it has none; 0 while the table has no room. */
  private rowOf(entry: Row): number {
    if (entry.handle === 0) {
      entry.handle = this.host.alloc(PROBE.id);
      entry.flags = -1;
    }
    return entry.handle;
  }

  private freeRow(entry: Row): void {
    if (entry.handle !== 0) this.host.free(PROBE.id, entry.handle);
    entry.handle = 0;
    entry.version = 0;
    entry.numbers.fill(NaN);
  }

  private drop(entry: Probe | Volume, of: ReflectionProbe | LightProbeVolume): void {
    entry.read++;
    if (entry === this.job) this.endJob();
    if ("grid" in entry) {
      this.letGo(entry);
      this.volumes.delete(of as LightProbeVolume);
    } else {
      this.freeRow(entry);
      this.probes.delete(of as ReflectionProbe);
    }
  }

  private writeProbe(entry: Probe): void {
    // (a probe that is off keeps its row and its picture; one that never had either needs none)
    if (entry.wants === "none" && entry.handle === 0) return;
    if (this.rowOf(entry) === 0) return;
    const p = entry.of, w = this.wanted;
    this.place(p.node.entity, !!p.node.transform, true);
    w[3] = Math.abs(finite(p.size.x)) / 2;
    w[4] = Math.abs(finite(p.size.y)) / 2;
    w[5] = Math.abs(finite(p.size.z)) / 2;
    w[10] = Math.max(0, finite(p.blendDistance));
    w[11] = Math.max(0, finite(p.intensity));
    w[12] = 0;
    const flags = PROBE_FLAGS.LIVE | (entry.wants !== "none" ? PROBE_FLAGS.ENABLED : 0) | (p.boxProjection ? PROBE_FLAGS.BOX_PROJECTION : 0) | (p.refresh === "everyFrame" ? PROBE_FLAGS.REALTIME : 0);
    entry.resolution = entry.side;
    this.writeRow(entry, PROBE_KIND_REFLECTION, flags, p.node.entity);
  }

  private readonly writeVolume = (entry: Volume): void => {
    if (entry.sending !== null) {
      const sent = entry.sending.step();
      if (sent) this.arrived(entry, entry.sending);
      else if (sent === null) {
        entry.sending.free();
        entry.sending = null;
        entry.failed = true;
        this.warn(`${entry.file}|device`, `light probe volume "${entry.of.node.name}": the device refused its baked probes "${entry.file}"; the core frame draws none.`);
      }
    }
    if (!entry.whole || this.rowOf(entry) === 0) return;
    const v = entry.of, grid = entry.grid!, w = this.wanted;
    this.place(v.node.entity, !!v.node.transform, false);
    for (let c = 0; c < 3; c++) w[3 + c] = grid.size[c]! / 2;
    w[10] = Math.max(0, finite(v.blendDistance, 1));
    w[11] = 1;
    w[12] = Math.max(0, finite(v.normalBias, 0.3)) * Math.max(grid.step[0], grid.step[1], grid.step[2]);
    this.writeRow(entry, PROBE_KIND_VOLUME, PROBE_FLAGS.LIVE | (v.isActiveAndEnabled ? PROBE_FLAGS.ENABLED : 0), v.node.entity);
  };

  /** Node `e`'s place into {@link wanted}, relative to the render origin, and with `turned` its rotation. */
  private place(e: number, placed: boolean, turned: boolean): void {
    const w = this.wanted, q = this.quaternion, world = this.world!;
    w.fill(0, 0, 10);
    w[9] = 1;
    if (!placed) return;
    const m = renderSpace(world).matrix(world, e), o = e * 16;
    w[0] = m[o + 12]!;
    w[1] = m[o + 13]!;
    w[2] = m[o + 14]!;
    if (!turned) return;
    const a = 1 / (Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!) || 1), b = 1 / (Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!) || 1), c = 1 / (Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!) || 1);
    basisToQuaternion(m[o]! * a, m[o + 1]! * a, m[o + 2]! * a, m[o + 4]! * b, m[o + 5]! * b, m[o + 6]! * b, m[o + 8]! * c, m[o + 9]! * c, m[o + 10]! * c, q, 0);
    const long = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
    if (!(long > 1e-6)) return; // (a node scaled to nothing has no axes: along the World's)
    for (let k = 0; k < 4; k++) w[6 + k] = q[k]! / long;
  }

  /** Writes `entry`'s row from {@link wanted}, if it differs from what the row holds. */
  private writeRow(entry: Row, kind: number, flags: number, owner: number): void {
    const w = this.wanted, held = entry.numbers;
    let same = entry.flags === flags;
    for (let k = 0; k < NUMBERS && same; k++) same = held[k] === w[k];
    if (same) return;
    const row = this.host.meshes.markWritten(PROBE, entry.handle);
    if (row === 0) {
      // a stale handle (the host was replaced under it): a new row the next frame
      entry.handle = 0;
      return;
    }
    held.set(w);
    entry.flags = flags;
    entry.row = row;
    const t = this.host.table(PROBE), o = row * 4;
    t.flags[row] = flags;
    t.kind[row] = kind;
    for (let k = 0; k < 3; k++) {
      t.position[o + k] = w[k]!;
      t.extent[o + k] = w[3 + k]!;
    }
    t.position[o + 3] = w[12]!;
    t.extent[o + 3] = 0;
    for (let k = 0; k < 4; k++) t.rotation[o + k] = w[6 + k]!;
    t.layerMask[row] = ALL_LAYERS;
    t.priority[row] = 0;
    t.blendDistance[row] = w[10]!;
    t.intensity[row] = w[11]!;
    t.texture[row] = entry.texture;
    t.version[row] = entry.version;
    t.owner[row] = owner;
    t.captureSlot[row] = entry.live;
    t.resolution[row] = entry.resolution;
    t.prefilterVersion[row] = entry.version;
  }

  /** The view and the pass of the job's face `face`. */
  private writeFace(face: number): void {
    const { host, view, pass: p } = this, job = this.job!;
    const views = host.table(VIEW), params = host.table(VIEW_PARAMS), pass = host.table(PASS);
    if (view >= views.kind.length || p >= pass.kind.length || view >= params.fovY.length) return;
    const near = Math.min(NEAR, views.near[0]! > 0 ? views.near[0]! : NEAR), far = Math.max(views.far[0]!, 2 * near);
    const side = job.side, key = KEYS[face]!, axes = AXES[face]!;
    const space = renderSpace(this.world!).frame;
    // where its picture is taken from, relative to the render origin
    const x = job.x - space.x, y = job.y - space.y, z = job.z - space.z;
    views.viewId[view] = 0;
    views.keyHash[view] = key;
    views.kind[view] = VIEW_KIND_PROBE;
    views.cascadeCount[view] = 0;
    views.flags[view] = VIEW_FLAGS.TRANSIENT;
    views.width[view] = views.height[view] = side;
    views.drScale[view] = 1;
    views.near[view] = near;
    views.far[view] = far;
    views.fovY[view] = Math.PI / 2;
    views.geometryTargets[view] = TARGETS;
    views.presentSurface[view] = 0;
    views.post[view] = 0;
    views.toneCurve[view] = TONE_CURVE_NONE;
    views.exposure[view] = 1;
    const v4 = view * 4, v16 = view * 16, m = views.viewMatrix, projection = views.projection, vp = views.viewProjection;
    // (a square of 90 degrees: the projection's scales are 1)
    const a = far / (far - near), b = (-near * far) / (far - near);
    for (let k = 0; k < 16; k++) projection[v16 + k] = k === 0 || k === 5 || k === 11 ? 1 : k === 10 ? a : k === 14 ? b : 0;
    const right = -(axes[0]! * x + axes[1]! * y + axes[2]! * z), up = -(axes[3]! * x + axes[4]! * y + axes[5]! * z), ahead = -(axes[6]! * x + axes[7]! * y + axes[8]! * z);
    for (let k = 0; k < 4; k++) {
      const r = k < 3 ? axes[k]! : right, u = k < 3 ? axes[3 + k]! : up, f = k < 3 ? axes[6 + k]! : ahead, w = k < 3 ? 0 : 1, o = v16 + 4 * k;
      m[o] = vp[o] = r;
      m[o + 1] = vp[o + 1] = u;
      m[o + 2] = f;
      m[o + 3] = w;
      vp[o + 2] = a * f + b * w;
      vp[o + 3] = f;
    }
    for (let k = 0; k < 16; k++) views.prevViewProjection[v16 + k] = vp[v16 + k]!;
    // near, far, left, right, bottom, top: inside where the value is at least 0
    const planes = views.planes, half = Math.SQRT1_2;
    for (let i = 0; i < 6; i++) {
      const o = view * 24 + 4 * i, sign = i & 1 ? -1 : 1, of = i < 4 ? 0 : 3;
      let nx: number, ny: number, nz: number, at: number;
      if (i < 2) {
        nx = sign * axes[6]!;
        ny = sign * axes[7]!;
        nz = sign * axes[8]!;
        at = i === 0 ? -near : far;
      } else {
        nx = (sign * axes[of]! + axes[6]!) * half;
        ny = (sign * axes[of + 1]! + axes[7]!) * half;
        nz = (sign * axes[of + 2]! + axes[8]!) * half;
        at = 0;
      }
      planes[o] = nx;
      planes[o + 1] = ny;
      planes[o + 2] = nz;
      planes[o + 3] = at - (nx * x + ny * y + nz * z);
    }
    for (let k = 0; k < 4; k++) {
      views.rect[v4 + k] = views.viewport[v4 + k] = k < 2 ? 0 : 1;
      // what the first camera has behind the World, or nothing where the environment is
      views.clear[v4 + k] = this.background ? views.clear[k]! : 0;
      views.backdrop[v4 + k] = 0;
      views.originShift[v4 + k] = 0;
    }
    views.jitter[view * 2] = views.jitter[view * 2 + 1] = views.prevJitter[view * 2] = views.prevJitter[view * 2 + 1] = 0;

    params.eye[view * 3] = x;
    params.eye[view * 3 + 1] = y;
    params.eye[view * 3 + 2] = z;
    params.fovY[view] = Math.PI / 2;
    params.orthoHalfHeight[view] = 0;
    params.near[view] = near;
    params.far[view] = far;
    params.sx[view] = params.sy[view] = 1;
    params.layerMask[view] = ALL_LAYERS;
    params.levelOffset[view] = params.lodParent[view] = params.previewGroup[view] = params.previewLevel[view] = 0;
    params.targetWidth[view] = params.targetHeight[view] = side;
    params.owner[view] = job.of.node.entity;

    pass.kind[p] = PASS_KIND_GEOMETRY;
    pass.which[p] = 0;
    pass.flags[p] = PASS_FLAGS.SEEN_ONLY;
    pass.view[p] = view;
    pass.layerMaskLo[p] = pass.layerMaskHi[p] = 0xffff;
    pass.keyHash[p] = key;
    // (on a pass that draws a probe's face: the probe's row, and the face)
    pass.targetSlot[p] = job.row;
    pass.targetLayer[p] = face;
    pass.sourceSlot[p] = pass.sourceLayer[p] = pass.loadMask[p] = 0;
  }
}

/** The probes' writer, its maps' PNG and JPEG images decoded by `decode`. */
export function probeRowsWith(decode: EnvironmentImageDecoder): RowWriterFactory {
  return (context) => new ProbeRows(context, decode);
}

/** The engine's writer (`parts.ts`): images decoded on the page. */
export const probeRows: RowWriterFactory = probeRowsWith(decodeOnPage);
