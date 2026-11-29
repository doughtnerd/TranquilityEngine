/**
 * Audio packages at runtime (ADR 0351 §7, §9; A5): `Audio.package(name)` handles, reference-counted loads and unloads, the
 * strict rule, preload packages and the `PKG` capture events. ADR 0535 composes it from focused parts:
 *
 * - `packageDefinitions.ts` — which packages there are and what each holds (a build's media table, or `audio.json` over
 *   the sources by the export's own `packageContents` rule), their language part units.
 * - `packageClips.ts` — the clips loaded packages hold (reference-counted across packages), their voices, the unload's
 *   stop and `finish`, and when a decoder package may leave the decoder.
 * - `packageFetch.ts` — a package file fetched with progress.
 *
 * This module keeps each unit's lifecycle (references, loads, failures, release), the language switch, the handles,
 * the Worlds' references and the play rules (`mediaRefusal`, `mediaSource`, `mediaPlay`).
 *
 * **Loading** (W12). A build's package is fetched with progress and its TOC read (`readAudioPack`). On a backend with
 * packages (`AudioBackend.packs`: the core) the bytes go to its decoder worker (`loadPack`, with the package URL to fetch
 * again if the worker restarts), and the runtime answers which loaded package holds a path (`core/packMedia.ts`), so the
 * clip registry and the stream manager read entries from the worker, never fetching. Every entry living in the clip arena
 * (`inClipArena`) is then committed to it (`holdClip`), and the package is `loaded` once all of them are resident:
 * `progress` follows the fetch, then the commits, and `memoryBytes` is the arena those clips take plus the `compressed`
 * Vorbis/Opus bytes the worker holds. A `stream` entry's media stays loose (its `url`); its prefetch head (16-bit PCM in
 * the package) is committed as a span clip, so a play starts on it at once and hands over to the stream ring (the core's
 * head hand-over). Over a backend without packages (the Babylon fallback) each entry's bytes become an in-memory URL the
 * backend loads the clip from, and `memoryBytes` is the TOC's estimate (`packEntryMemoryBytes`). Over the sources a
 * package holds its sounds' project files: loading it makes them playable, so a missing load shows before export.
 *
 * **Ownership.** Every reference has an owner and a World: a script's `load()` is owned by the World it runs in (the
 * active one), an `AudioPackageLoader` by itself, a scene's preparation and the preload packages by its World. A World
 * torn down (Play stop, `destroyWorld`) drops the references it owned; the audio session's release (ADR 0218) drops all.
 *
 * **Unloading** the last reference stops the voices of every clip no other loaded package holds with a 50 ms fade
 * (`finish: true` lets them end first) and frees the clip. The package leaves the decoder worker (`releasePack`) once its
 * finishing voices have ended (at once otherwise: a fading voice plays from the arena or from its stream's own copy).
 *
 * **Language parts** (ADR 0354 §6, L3). A build's package whose contents reach localised files has a base part (its
 * `url`) and one part per shipped language (`languages`, `<name>.<code>.mycopak`); the media table gives each localised
 * sound its `language` part(s). Internally each part is a unit of its own (`partKey`) with its own load, clips and decoder
 * package, held by the package while it has references. `load()` loads the base and the part of the package language
 * (its chain's first language with a part), and the handle's state, progress, `bytes` and `memoryBytes` cover both. The
 * package language is the voice language a text language follows (0357 §2) until the audio language switch sets it with
 * `switchPackageLanguage`, which loads every loaded package's new part, then unloads the old ones. Strict packaging
 * applies per part: a localised sound whose part isn't loaded is refused with `notLoaded`.
 */
import { World } from "../../../../engine/core/World";
import { isPlaylistPath, parsePlaylistBody } from "../../../../engine/audio/playlist/format";
import { referencedPaths } from "../../../../engine/audio/playlist/references";
import { resolveEncoding } from "../../../../engine/audio/encoding/resolve";
import type { EncodingConfig, LoadMode } from "../../../../engine/audio/encoding/types";
import { readAudioPack, type PackEntry } from "../../../../engine/audio/packaging/format";
import { packEntryMemoryBytes } from "../../../../engine/audio/packaging/memory";
import { Assets } from "../../../../engine/scene/Assets";
import { audioBackend, hasAudioBackend, isPendingCoreBackend, onAudioBackendAttached, type AudioBackend, type AudioPacks, type AudioVoice, type PackClipHold, type PlayRequest } from "../backend";
import { inClipArena, setPackedSounds, streamsFromPack } from "../core/packMedia";
import { warnOnce } from "../core/handle";
import { onAudioSessionReleased } from "../audioSession";
import { taps } from "../mix/profileTaps";
import { NULL_PROFILE_SINK, type ProfilePackageEvent } from "../mix/profileSink";
import { buildUrl, installedAudio, mediaEntry } from "./mediaTable";
import { audioLanguage } from "../localisation/languageState";
import { definitions, forgetDefinitions, holdersOf, isPartKey, packageOfUnit, partCodeFor, partKey, unitInMessage, unitLabel, type Definition } from "./packageDefinitions";
import { objectUrlOf, PackageClips, releaseDecoderPack, revokeUrl, type DecoderPack } from "./packageClips";
import { fetchPackage, ownBuffer } from "./packageFetch";

/** ADR 0351 §9: a package of sounds a game loads and unloads (`Audio.package(name)`). */
export interface AudioPackage {
  readonly name: string;
  readonly state: "unloaded" | "loading" | "loaded" | "failed";
  /** 0..1 while loading (1 once loaded, 0 when unloaded). */
  readonly progress: number;
  /** Its download size for this platform, bytes (0 over the sources in the editor); with language parts, the base and the current language's part. */
  readonly bytes: number;
  /** What it holds in memory while loaded, bytes: decoded clips, compressed bytes, prefetch heads (the base and the current language's part). */
  readonly memoryBytes: number;
  /** ADR 0354 §6: the languages it has a part for (empty for a package without localised sounds, and over the sources). */
  readonly languages: readonly string[];
  /** Reference-counted: resolves once it is loaded, rejects with the reason (an unknown name, a failed fetch). */
  load(): Promise<void>;
  /**
   * Drops one reference. The last one stops the voices of the sounds no other loaded package holds with a 50 ms fade
   * (`finish: true` lets them end first) and frees them.
   */
  unload(options?: { finish?: boolean }): void;
}

/** One row of `Audio.debug().packages`. */
export interface AudioPackageDebug {
  readonly name: string;
  readonly state: AudioPackage["state"];
  readonly refs: number;
  readonly bytes: number;
  readonly memoryBytes: number;
  readonly preload: boolean;
}

// --- state ------------------------------------------------------------------------------------------------------------

interface Ref {
  readonly owner: object;
  readonly world: World | null;
}

/** One unit's lifecycle: a package's base, or one of its language parts. */
interface Pkg {
  readonly name: string;
  state: AudioPackage["state"];
  progress: number;
  /** Over a backend without packages: the TOC's estimate (a package in the decoder sums its clips, `memoryOf`). */
  memoryBytes: number;
  refs: Ref[];
  loading: Promise<void> | null;
  /** Bumped by every unload and failure, so a load that finishes afterwards is dropped. */
  generation: number;
  /** The sounds it holds while loaded. */
  paths: string[];
  /** W12: its decoder package while it is held there. */
  pack: DecoderPack | null;
}

const pkgs = new Map<string, Pkg>();
const clips = new PackageClips({
  invalidateCached(path) {
    if (!hasAudioBackend()) return;
    try {
      audioBackend().clipCache?.invalidateClip(path);
    } catch {
      // a backend going away
    }
  },
});
/** W12: the decoder ids handed out (one per load, never reused in a session). */
let nextPackId = 0;

function pkgOf(name: string): Pkg {
  let p = pkgs.get(name);
  if (!p) pkgs.set(name, (p = { name, state: "unloaded", progress: 0, memoryBytes: 0, refs: [], loading: null, generation: 0, paths: [], pack: null }));
  return p;
}

/** The memory package `p` holds while loaded: its clips' arena bytes and the compressed bytes the decoder holds for it. */
function memoryOf(p: Pkg): number {
  if (p.state !== "loaded") return 0;
  return p.pack === null ? p.memoryBytes : clips.memoryOf(p.paths);
}

/** The packed sound at a path for the core (`packMedia.ts`): the first holding package still in the decoder. */
setPackedSounds((path) => clips.packedSound(path, (name, id) => pkgs.get(name)?.pack?.id === id));

// --- language parts (ADR 0354 §6) ---------------------------------------------------------------------------------------

/** The language `switchPackageLanguage` last committed; null: follow `Audio.language`. */
let packageLanguage: string | null = null;

/** The part of `def` loaded now (the package language's), or null without parts. */
function currentPartCode(def: Definition): string | null {
  return def.parts ? partCodeFor(def, packageLanguage ?? audioLanguage()) : null;
}

/** The unit of `def`'s current part, if it has parts. */
function currentPart(def: Definition): Pkg | null {
  const code = currentPartCode(def);
  return code === null ? null : (pkgs.get(partKey(def.name, code)) ?? null);
}

/** Holds and loads language part `code` of package `def` for the package (one reference, the package's). */
function holdPart(def: Definition, code: string): Promise<void> {
  const unit = definitions().units.get(partKey(def.name, code));
  if (!unit) return Promise.resolve();
  const p = pkgOf(unit.name);
  if (p.refs.length === 0) p.refs.push({ owner: PART_OWNER, world: null });
  return startLoad(p, unit);
}

/** The package's own reference on its parts. */
const PART_OWNER = {};

/** Lets go of every part of package `name` but `keep` (`finish`: their voices end first). */
function releaseParts(name: string, keep: string | null, finish: boolean): void {
  for (const p of [...pkgs.values()]) {
    if (!isPartKey(p.name) || packageOfUnit(p.name) !== name || p.name === keep) continue;
    if (p.refs.length > 0 || p.state !== "unloaded") release(p, finish);
  }
}

let switchSerial = 0;

/**
 * @internal The audio language switch (ADR 0354 §4, §6): loads language `code`'s part of every loaded (or loading)
 * package, then makes `code` the package language and unloads the other parts, after their voices finish (`"finish"`,
 * the default) or at once with a 50 ms fade (`"stop"`). Resolves once the new parts are in (a part that fails was
 * warned about and doesn't stop the switch); a later call supersedes a pending one, which then resolves without
 * switching. With no package parts it completes at once.
 */
export function switchPackageLanguage(code: string, options?: { playing?: "finish" | "stop" }): Promise<void> {
  const serial = ++switchSerial;
  const defs = definitions();
  const held = (def: Definition) => (pkgs.get(def.name)?.refs.length ?? 0) > 0;
  const loads: Promise<void>[] = [];
  for (const def of defs.list) {
    const next = held(def) ? partCodeFor(def, code) : null;
    if (next !== null) loads.push(holdPart(def, next).catch(() => undefined));
  }
  const finishSwitch = () => {
    if (serial !== switchSerial) return;
    packageLanguage = code;
    const finish = options?.playing !== "stop";
    for (const def of definitions().list) {
      if (!def.parts) continue;
      const next = held(def) ? partCodeFor(def, code) : null;
      releaseParts(def.name, next === null ? null : partKey(def.name, next), finish);
      // A package that started loading during the switch took the old part: it takes the new one now.
      if (next !== null) void holdPart(def, next).catch(() => undefined);
    }
  };
  // With nothing to load the switch completes in this call (so a language change without packages stays synchronous).
  if (loads.length === 0) {
    finishSwitch();
    return Promise.resolve();
  }
  return Promise.all(loads).then(finishSwitch);
}

/** @internal The language whose package parts are committed (`switchPackageLanguage`). */
export function committedPackageLanguage(): string | null {
  return packageLanguage;
}

// --- the backend's decoder ----------------------------------------------------------------------------------------------

/** W12: the installed backend's packages, once the core has loaded (null for a backend without them, or none). */
const attachWaiters: ((b: AudioBackend) => void)[] = [];
onAudioBackendAttached((b) => {
  for (const w of attachWaiters.splice(0)) w(b);
});

/** Whether the backend is the pending stand-in of a core still loading (what `packHostFor` would wait on). */
function corePending(): boolean {
  try {
    return isPendingCoreBackend(audioBackend());
  } catch {
    return false;
  }
}

/** At once when a backend is installed (so a load's fetch starts in the same turn), else once the core has loaded. */
function packHostFor(): AudioPacks | null | Promise<AudioPacks | null> {
  let b: AudioBackend;
  try {
    b = audioBackend();
  } catch {
    return null;
  }
  if (isPendingCoreBackend(b)) return new Promise<AudioBackend>((resolve) => attachWaiters.push(resolve)).then((next) => next.packs ?? null);
  return b.packs ?? null;
}

/** A `PKG` capture event; `memoryBytes` (loaded and unload) is what the package holds resident (the Profiler's memory track). */
function emit(name: string, event: ProfilePackageEvent, bytes: number, memoryBytes?: number): void {
  const sink = taps.sink;
  if (sink !== NULL_PROFILE_SINK) sink.audioPackage?.(unitLabel(name), event, bytes, memoryBytes);
}

// --- a unit's lifecycle -------------------------------------------------------------------------------------------------

/** Lets go of package `p`'s clips and state (its last reference went, or its load failed). */
function release(p: Pkg, finish: boolean): void {
  p.generation++;
  const was = p.state;
  const bytes = definitions().units.get(p.name)?.bytes ?? 0;
  const held = memoryOf(p);
  p.state = "unloaded";
  p.progress = 0;
  p.memoryBytes = 0;
  p.loading = null;
  p.refs = [];
  const pack = p.pack;
  p.pack = null;
  const paths = p.paths;
  p.paths = [];
  // W12: the package leaves the decoder once its finishing voices have ended (at once without any).
  clips.letGo(p.name, paths, finish, pack);
  if (was === "loaded" || was === "loading") emit(p.name, "unload", bytes, held);
  // ADR 0354 §6: a package's language parts go with it.
  if (!isPartKey(p.name)) releaseParts(p.name, null, finish);
}

/** The share of a package load's `progress` its fetch takes (the arena commits take the rest). */
const FETCH_SHARE = 0.8;

/**
 * W12: package `p`'s bytes into the backend's decoder (`host`), its entries registered for the core (`packMedia.ts`),
 * and its arena-resident entries committed to the clip arena; resolves once every commit is resident or failed (a
 * failed one was warned by the clip registry). `refetch` fetches the package again for a restarted decoder.
 */
async function loadIntoDecoder(p: Pkg, generation: number, host: AudioPacks, entries: readonly PackEntry[], bytes: Uint8Array, refetch: () => Promise<Uint8Array>): Promise<void> {
  const packId = ++nextPackId;
  p.pack = { host, id: packId };
  await host.loadPack(packId, ownBuffer(bytes), () => refetch().then(ownBuffer));
  if (p.generation !== generation) return;
  const holds: PackClipHold[] = [];
  for (const e of entries) {
    const media = mediaEntry(e.path);
    const streamUrl = e.load === "stream" && media?.url ? buildUrl(media.url) : null;
    const c = clips.hold(p.name, e.path, { url: null, streamUrl, load: e.load, entry: e, packId });
    if (!c.hold && inClipArena(e)) {
      try {
        c.hold = host.holdClip(e.path, e.load === "stream" ? e.prefetch!.frames : undefined);
      } catch {
        c.hold = null;
      }
    }
    if (c.hold) holds.push(c.hold);
  }
  p.paths = entries.map((e) => e.path);
  let settled = 0;
  await Promise.all(
    holds.map((h) =>
      h.settled().then(() => {
        settled++;
        if (p.generation === generation) p.progress = FETCH_SHARE + ((1 - FETCH_SHARE) * settled) / holds.length;
      }),
    ),
  );
}

/** Starts (or joins) the load of package `p`. */
function startLoad(p: Pkg, def: Definition): Promise<void> {
  if (p.state === "loaded") return Promise.resolve();
  if (p.loading) return p.loading;
  const generation = ++p.generation;
  p.state = "loading";
  p.progress = 0;
  emit(p.name, "loadStart", def.bytes);
  const run = async () => {
    const held: { path: string; url: string | null; streamUrl: string | null; load: LoadMode }[] = [];
    let memory = 0;
    if (def.url !== null) {
      const url = buildUrl(def.url);
      // The backend first (the core may still be loading): with packages, the arena commits take the end of `progress`.
      const found = packHostFor();
      const host = found instanceof Promise ? await found : found;
      if (p.generation !== generation) return;
      const share = host ? FETCH_SHARE : 1;
      const bytes = await fetchPackage(url, def.bytes, (x) => {
        if (p.generation === generation) p.progress = x * share;
      });
      const read = readAudioPack(bytes);
      if ("error" in read) throw new Error(`${def.url}: ${read.error}`);
      if (p.generation !== generation) return;
      if (host) {
        await loadIntoDecoder(p, generation, host, read.pack.toc.entries.slice(), bytes, () => fetchPackage(url, def.bytes, () => {}));
        if (p.generation !== generation) return;
        p.progress = 1;
        p.state = "loaded";
        p.loading = null;
        emit(p.name, "loaded", def.bytes, memoryOf(p));
        return;
      }
      for (const e of read.pack.toc.entries) {
        memory += packEntryMemoryBytes(e);
        const media = mediaEntry(e.path);
        const streamUrl = e.prefetch && media?.url ? buildUrl(media.url) : null;
        held.push({ path: e.path, url: e.prefetch ? null : objectUrlOf(read.pack.data(e.path)!), streamUrl, load: e.load });
      }
    }
    if (p.generation !== generation) {
      for (const h of held) revokeUrl(h.url);
      return;
    }
    if (def.url === null) {
      // Over the sources: the sounds it holds that the runtime has seen are known lazily (`holds`); nothing to fetch.
      p.paths = [];
    } else {
      for (const h of held) clips.hold(p.name, h.path, h);
      p.paths = held.map((h) => h.path);
    }
    p.memoryBytes = memory;
    p.progress = 1;
    p.state = "loaded";
    p.loading = null;
    emit(p.name, "loaded", def.bytes, memoryOf(p));
  };
  p.loading = run().catch((err: unknown) => {
    if (p.generation !== generation) return;
    const why = err instanceof Error ? err.message : String(err);
    const label = isPartKey(p.name) ? `Audio.package("${packageOfUnit(p.name)}")'s ${p.name.slice(p.name.indexOf("|") + 1)} part` : `Audio.package("${p.name}")`;
    warnOnce(`package:failed:${p.name}:${why}`, `${label} failed to load (${why}).`);
    emit(p.name, "failed", def.bytes);
    p.generation++;
    p.state = "failed";
    p.progress = 0;
    p.loading = null;
    p.refs = [];
    // W12: a decoder load that failed holds nothing more (its entries were never registered).
    if (p.pack) releaseDecoderPack(p.pack);
    p.pack = null;
    throw new Error(`${label} failed to load: ${why}`);
  });
  return p.loading;
}

/** Adds a reference to package `name` for `owner` in `world` and loads it. Rejects for an unknown name. */
function acquire(name: string, owner: object, world: World | null): Promise<void> {
  const def = definitions().byName.get(name);
  if (!def) {
    warnOnce(`package:unknown:${name}`, `Audio.package("${name}"): there's no package by that name${definitions().list.length ? ` (packages: ${definitions().list.map((d) => d.name).join(", ")})` : " in this project"}.`);
    return Promise.reject(new Error(`Audio.package("${name}"): no package by that name`));
  }
  const p = pkgOf(name);
  p.refs.push({ owner, world });
  const base = startLoad(p, def);
  // ADR 0354 §6: the base and the package language's part.
  const code = currentPartCode(def);
  if (code === null) return base;
  return Promise.all([base, holdPart(def, code)]).then(
    () => undefined,
    (err: unknown) => {
      // A base that failed holds no part; a part that failed leaves the base loaded (a later load tries the part again).
      if (p.state === "failed") releaseParts(name, null, false);
      throw err;
    },
  );
}

/** A package's state with its current part: failed or loading if either is, loaded once both are. */
function stateOf(def: Definition | undefined, name: string): AudioPackage["state"] {
  const base = pkgs.get(name)?.state ?? "unloaded";
  const part = def ? currentPart(def) : null;
  if (!def?.parts || base === "unloaded") return base;
  const ps = part?.state ?? "unloaded";
  if (base === "failed" || ps === "failed") return "failed";
  if (base === "loaded" && ps === "loaded") return "loaded";
  return "loading";
}

/** A package's progress with its current part, weighted by their sizes. */
function progressOf(def: Definition | undefined, name: string): number {
  const base = pkgs.get(name);
  const part = def ? currentPart(def) : null;
  if (!def?.parts) return base?.progress ?? 0;
  const partBytes = currentPartBytes(def);
  const total = def.bytes + partBytes;
  if (total <= 0) return ((base?.progress ?? 0) + (part?.progress ?? 0)) / 2;
  return ((base?.progress ?? 0) * def.bytes + (part?.progress ?? 0) * partBytes) / total;
}

/** The size of a package's current part (0 without parts). */
function currentPartBytes(def: Definition): number {
  const code = currentPartCode(def);
  return code === null ? 0 : (def.parts?.[code]?.bytes ?? 0);
}

/** The memory a package holds with its current part. */
function packageMemory(def: Definition | undefined, name: string): number {
  const p = pkgs.get(name);
  const part = def ? currentPart(def) : null;
  return (p ? memoryOf(p) : 0) + (part ? memoryOf(part) : 0);
}

/** Drops one reference `owner` holds on package `name` (any one when `owner` is null); the last one releases it. */
function drop(name: string, owner: object | null, finish: boolean): void {
  const p = pkgs.get(name);
  if (!p || p.refs.length === 0) return;
  let i = -1;
  if (owner) for (let k = p.refs.length - 1; k >= 0 && i < 0; k--) if (p.refs[k].owner === owner) i = k;
  if (i < 0 && owner === null) {
    const active = World.active;
    for (let k = p.refs.length - 1; k >= 0 && i < 0; k--) if (p.refs[k].world === active) i = k;
    if (i < 0) i = p.refs.length - 1;
  }
  if (i < 0) return;
  p.refs.splice(i, 1);
  if (p.refs.length === 0) release(p, finish);
}

// --- the handles ------------------------------------------------------------------------------------------------------

const handles = new Map<string, AudioPackage>();

/** `Audio.package(name)`: the package's handle (one per name; an unknown name's `load()` rejects, with one warning). */
export function audioPackage(name: string): AudioPackage {
  const n = String(name);
  let h = handles.get(n);
  if (!h) {
    h = {
      name: n,
      get state() { return stateOf(definitions().byName.get(n), n); },
      get progress() { return progressOf(definitions().byName.get(n), n); },
      get bytes() { const d = definitions().byName.get(n); return d ? d.bytes + currentPartBytes(d) : 0; },
      get memoryBytes() { return packageMemory(definitions().byName.get(n), n); },
      get languages() { return Object.keys(definitions().byName.get(n)?.parts ?? {}); },
      load() {
        const world = World.active;
        return acquire(n, world ?? PAGE, world);
      },
      unload(options) {
        drop(n, null, options?.finish === true);
      },
    };
    handles.set(n, h);
  }
  return h;
}

/** The page's own references (a script run with no World active). */
const PAGE = {};

/** `Audio.packages`: every package this build (or project) has for the platform, in `audio.json`'s order. */
export function audioPackages(): readonly AudioPackage[] {
  return definitions().list.map((d) => audioPackage(d.name));
}

/** `Audio.debug().packages`. */
export function packagesDebug(): AudioPackageDebug[] {
  return definitions().list.map((d) => {
    const p = pkgs.get(d.name);
    return { name: d.name, state: stateOf(d, d.name), refs: p?.refs.length ?? 0, bytes: d.bytes + currentPartBytes(d), memoryBytes: packageMemory(d, d.name), preload: d.preload };
  });
}

// --- Worlds: preload, scene preparation, loaders ------------------------------------------------------------------------

/** The scene preparations' references, per World, until a loader adopts them. */
const prepared = new WeakMap<World, object>();
const preparedOf = (world: World) => prepared.get(world) ?? (prepared.set(world, {}), prepared.get(world)!);
/** Worlds whose preload packages are loaded (or loading). */
const preloadedWorlds = new WeakSet<World>();

/**
 * @internal Scene loading (the packages World service's `prepareScene`): the preload packages, the first time in `world`
 * (before its first scene starts), and the packages the scene's `AudioPackageLoader`s name; resolves once all are loaded.
 * A package that fails or doesn't exist doesn't stop the scene (it was warned).
 */
export async function preparePackages(world: World, names: readonly string[], startCore?: () => void): Promise<void> {
  const waits: Promise<void>[] = [];
  const preload = preloadedWorlds.has(world) ? [] : definitions().list.filter((d) => d.preload);
  preloadedWorlds.add(world);
  // A package loads into the core, which may not be loading yet (nothing in the World has asked for sound before its first
  // scene): the scene would wait for a load nobody began. `startCore` begins it.
  if ((preload.length > 0 || names.length > 0) && startCore && corePending()) startCore();
  for (const d of preload) waits.push(acquire(d.name, world, world));
  for (const n of new Set(names)) waits.push(acquire(n, preparedOf(world), world));
  await Promise.all(waits.map((w) => w.catch(() => undefined)));
}

/**
 * @internal An `AudioPackageLoader` activating: takes a reference on each package for `owner`, adopting the one its scene's
 * preparation took when there is one.
 */
export function adoptPackages(owner: object, world: World | null, names: readonly string[]): void {
  const prep = world ? prepared.get(world) : undefined;
  for (const n of names) {
    const p = pkgs.get(n);
    const i = prep && p ? p.refs.findIndex((r) => r.owner === prep) : -1;
    if (p && i >= 0) p.refs[i] = { owner, world };
    else void acquire(n, owner, world).catch(() => undefined);
  }
}

/** @internal An `AudioPackageLoader` going: drops its references. */
export function releasePackages(owner: object, names: readonly string[]): void {
  for (const n of names) drop(n, owner, false);
}

/** @internal A World torn down: drops every reference it owned (its scripts', preparations', preload's, loaders'). */
export function releaseWorldPackages(world: World): void {
  preloadedWorlds.delete(world);
  for (const p of [...pkgs.values()]) {
    const before = p.refs.length;
    p.refs = p.refs.filter((r) => r.world !== world);
    if (before > 0 && p.refs.length === 0) release(p, false);
  }
}

// --- the strict rule, the media a play loads, voices -------------------------------------------------------------------

/** The first of `holders` (units) that is loaded, or null. */
function loadedHolder(holders: readonly string[]): string | null {
  for (const h of holders) if (pkgs.get(h)?.state === "loaded") return h;
  return null;
}

/**
 * Why a play of the audio file `path` is refused, or null when it may play: `notLoaded` for a packaged sound whose
 * packages are all unloaded (strict; lenient warns, and in a build starts loading its first package), `failed` for media
 * the backend can't decode yet (ADPCM, Opus until A4/A7). Each warns once per sound.
 */
export function mediaRefusal(path: string): "notLoaded" | "failed" | null {
  if (!path) return null;
  const entry = mediaEntry(path);
  if (entry && (entry.codec === "adpcm" || entry.codec === "opus")) {
    const codecs = hasAudioBackend() ? audioBackend().codecs : undefined;
    if (!(entry.codec === "adpcm" ? codecs?.adpcmCompressed : codecs?.opus)) {
      warnOnce(`media:codec:${path}`, `audio: "${path}" was shipped as ${entry.codec === "adpcm" ? "ADPCM" : "Opus"}, which this audio backend can't play yet; it won't play.`);
      return "failed";
    }
  }
  const holders = holdersOf(path);
  if (holders.length === 0 || loadedHolder(holders)) return null;
  const defs = definitions();
  const names = holders.map(unitInMessage).join(" or ");
  const firstPackage = packageOfUnit(holders[0]);
  if (defs.packaging.strict) {
    warnOnce(`media:notLoaded:${path}`, `audio: "${path}" is in package ${names}, which isn't loaded; it won't play. Load it first (Audio.package(${JSON.stringify(firstPackage)}).load(), or an AudioPackageLoader).`);
    return "notLoaded";
  }
  warnOnce(`media:lenient:${path}`, `audio: "${path}" is in package ${names}, which isn't loaded${defs.built ? "; loading it now (this play is skipped)" : "; playing it from its file"} (packaging.strict is off).`);
  if (!defs.built) return null;
  // One on-demand load, owned by the World playing it; the plays meanwhile add no references.
  const first = pkgs.get(firstPackage);
  if (!first || first.state === "unloaded" || first.state === "failed") void acquire(firstPackage, World.active ?? PAGE, World.active).catch(() => undefined);
  return "notLoaded";
}

/**
 * Why a play of playlist `path` is refused: over the sources, when the playlist itself is packaged and unloaded; in a
 * build, when every sound it names directly (through `fileOf`, a sample's audio file) is refused. Null otherwise.
 */
export function playlistRefusal(path: string, fileOf: (sample: string) => string): "notLoaded" | "failed" | null {
  if (!isPlaylistPath(path) || !Assets.has(path)) return null;
  if (!definitions().built) {
    const holders = holdersOf(path);
    if (holders.length > 0 && !loadedHolder(holders)) return mediaRefusal(path);
  }
  let named: string[];
  try {
    named = referencedPaths(parsePlaylistBody(Assets.json(path), path, []), "sample");
  } catch {
    return null;
  }
  let refusal: "notLoaded" | "failed" | null = null;
  for (const s of named) {
    const file = fileOf(s);
    const r = file ? mediaRefusal(file) : null;
    if (r === null) return null;
    refusal ??= r;
  }
  return refusal;
}

/** Per sidecar object: the load mode a source resolves to on a platform (editor Play's encoding settings). */
const loadModes = new WeakMap<object, { config: EncodingConfig; platform: string; load: LoadMode }>();

/**
 * @internal The clip resolver: the URL and stream rule a play of the audio file `path` loads (its import settings at
 * `settingsPath`); null to keep `Assets`' URL and the import setting. A build's packaged sound plays its in-memory bytes
 * (or its loose streamed media); a converted sound streams when its load mode says so. Over the sources a file whose
 * encoding settings resolve to `load: "stream"` streams.
 */
export function mediaSource(path: string, settingsPath: string): { url: string | null; stream: boolean } | null {
  const entry = mediaEntry(path);
  if (entry) {
    const c = clips.get(path);
    // W12: a `compressed` Vorbis or Opus sound in the decoder plays through a stream ring from the decoder's copy.
    const stream = entry.load === "stream" || (c?.entry != null && c.packs.size > 0 && streamsFromPack(c.entry));
    if (stream && entry.url) return { url: buildUrl(entry.url), stream };
    return { url: c?.url ?? null, stream };
  }
  if (installedAudio()) return null;
  const settings = Assets.importSettings(settingsPath);
  if (settings.encoding === null && definitions().config.default === null && definitions().config.rules.length === 0) return null;
  const config = definitions().config;
  const platform = Assets.platform;
  const hit = loadModes.get(settings);
  let load: LoadMode;
  if (hit && hit.config === config && hit.platform === platform) load = hit.load;
  else {
    load = resolveEncoding({ path: settingsPath, encoding: settings.encoding, legacyStream: settings.stream }, platform, config).settings.load;
    loadModes.set(settings, { config, platform, load });
  }
  return load === "stream" ? { url: null, stream: true } : null;
}

/**
 * @internal Every clip play (`playSampleVoice`, the playlist runtime): plays `req` unless its sound is refused
 * (`mediaRefusal`: null then), and keeps the voice of a packaged sound so an unload can stop it.
 */
export function mediaPlay(req: PlayRequest): AudioVoice | null {
  if (mediaRefusal(req.path) !== null) return null;
  const voice = audioBackend().play(req);
  if (voice && clips.has(req.path)) clips.trackVoice(req.path, voice);
  else if (voice && !definitions().built && holdersOf(req.path).length > 0) {
    // Over the sources a loaded package's sounds are known as they play.
    for (const h of holdersOf(req.path)) {
      const p = pkgs.get(h);
      if (p?.state !== "loaded") continue;
      if (!p.paths.includes(req.path)) p.paths.push(req.path);
      clips.hold(h, req.path, { url: null, streamUrl: null, load: "decode" });
    }
    clips.trackVoice(req.path, voice);
  }
  return voice;
}

/** The audio session's release (ADR 0218): every package unloaded, every clip and reference dropped. */
function reset(): void {
  clips.reset();
  for (const p of pkgs.values()) {
    p.generation++;
    if (p.pack) releaseDecoderPack(p.pack);
  }
  pkgs.clear();
  forgetDefinitions();
  packageLanguage = null;
  switchSerial++;
}
onAudioSessionReleased(reset);
