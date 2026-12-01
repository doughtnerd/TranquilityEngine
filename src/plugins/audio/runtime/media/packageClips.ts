// ADR 0351 §9 (W12), split out of `packages.ts` by ADR 0535: the clips loaded packages hold, reference-counted across
// packages, and the voices playing them. A clip lives while some loaded package holds it; when the last one lets go its
// voices stop with `PACKAGE_UNLOAD_FADE` (or, finishing, end first) and the clip is freed: its arena hold, its
// in-memory URL, or the backend's cached copy. A decoder package let go while some of its clips still finish leaves the
// decoder once they have. The package lifecycle (`packages.ts`) decides when a package holds or lets go; it reaches
// nothing here but through this class.
import type { LoadMode } from "../../../../engine/audio/encoding/types";
import type { PackEntry } from "../../../../engine/audio/packaging/format";
import type { AudioPacks, AudioVoice, PackClipHold } from "../backend";
import { streamsFromPack, type PackedSound } from "../core/packMedia";

/** The fade a package unload stops its voices with, seconds (ADR 0351 §9). */
export const PACKAGE_UNLOAD_FADE = 0.05;

/** One loaded package's clip. */
export interface PackageClip {
  /** Loaded packages holding it. */
  readonly holders: Set<string>;
  /** Its bytes as an in-memory URL (a build's entry over a backend without packages), or null. */
  url: string | null;
  /** A `stream` entry: its loose media's URL. */
  streamUrl: string | null;
  load: LoadMode;
  /** W12: its TOC record, when a package in the backend's decoder holds it (null otherwise). */
  entry: PackEntry | null;
  /** W12: each holding package's decoder id (`AudioPacks.loadPack`). */
  readonly packs: Map<string, number>;
  /** W12: its arena hold (a `decode` or ADPCM `compressed` entry, a `stream` entry's head), or null. */
  hold: PackClipHold | null;
}

/** What a package hands `hold` for one of its clips. */
export interface ClipData {
  readonly url: string | null;
  readonly streamUrl: string | null;
  readonly load: LoadMode;
  readonly entry?: PackEntry;
  /** W12: the holding package's decoder id. */
  readonly packId?: number;
}

/** A decoder package a package held: its backend's packages and its id there. */
export interface DecoderPack {
  readonly host: AudioPacks;
  readonly id: number;
}

/** Bytes as an in-memory URL, or null where there are none (no `Blob` URLs). */
export function objectUrlOf(bytes: Uint8Array): string | null {
  try {
    return URL.createObjectURL(new Blob([bytes.slice()]));
  } catch {
    return null;
  }
}

/** Lets go of an in-memory URL (null: nothing held). */
export function revokeUrl(url: string | null): void {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // nothing held
  }
}

/** Lets a decoder package go, ignoring a decoder going away. */
export function releaseDecoderPack(pack: DecoderPack): void {
  try {
    pack.host.releasePack(pack.id);
  } catch {
    // a decoder going away
  }
}

/** What the clips need from outside: the installed backend's cache of a clip loaded from its URL. */
export interface PackageClipsDeps {
  /** Drops the backend's cached copy of a clip that had no arena hold (a backend going away: nothing). */
  readonly invalidateCached: (path: string) => void;
}

/** Every clip the loaded packages hold, and the voices playing them. */
export class PackageClips {
  private readonly clips = new Map<string, PackageClip>();
  /** Voices playing each packaged sound, for an unload's stop. */
  private readonly voices = new Map<string, Set<AudioVoice>>();
  /** Clips whose last package went with `finish: true`: freed once their voices end. */
  private readonly finishing = new Set<string>();
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  /** W12: decoder packages released while some of `paths` still finish, let go once none does. */
  private readonly packReleases: { readonly pack: DecoderPack; readonly paths: readonly string[] }[] = [];

  constructor(private readonly deps: PackageClipsDeps) {}

  get(path: string): PackageClip | undefined {
    return this.clips.get(path);
  }

  has(path: string): boolean {
    return this.clips.has(path);
  }

  /** Takes the clip at `path` into package `name` (with its decoder package id and TOC record when it is in the decoder). */
  hold(name: string, path: string, data: ClipData): PackageClip {
    this.finishing.delete(path);
    const c = this.clips.get(path);
    if (c) {
      c.holders.add(name);
      if (!c.url && data.url) c.url = data.url;
      else revokeUrl(data.url === c.url ? null : data.url);
      if (data.packId !== undefined) c.packs.set(name, data.packId);
      if (!c.entry && data.entry) c.entry = data.entry;
      if (!c.streamUrl && data.streamUrl) c.streamUrl = data.streamUrl;
      return c;
    }
    const made: PackageClip = { holders: new Set([name]), url: data.url, streamUrl: data.streamUrl, load: data.load, entry: data.entry ?? null, packs: new Map(data.packId !== undefined ? [[name, data.packId]] : []), hold: null };
    this.clips.set(path, made);
    return made;
  }

  /** Keeps `voice`, playing the sound at `path`, so an unload can stop it. */
  trackVoice(path: string, voice: AudioVoice): void {
    let set = this.voices.get(path);
    if (!set) this.voices.set(path, (set = new Set()));
    set.add(voice);
  }

  /**
   * Package `name` lets go of its clips at `paths` (its last reference went, or its load failed). A clip no other package
   * holds stops its voices with `PACKAGE_UNLOAD_FADE` and is freed, or with `finish` (and live voices) is freed once they
   * end. The package's decoder package `pack` leaves the decoder once its finishing clips have ended (at once without).
   */
  letGo(name: string, paths: readonly string[], finish: boolean, pack: DecoderPack | null): void {
    for (const path of paths) {
      const c = this.clips.get(path);
      if (!c) continue;
      c.holders.delete(name);
      c.packs.delete(name);
      if (c.holders.size > 0) continue;
      const live = this.liveVoices(path);
      if (finish && live.length > 0) {
        this.finishing.add(path);
        continue;
      }
      for (const v of live) {
        try {
          v.stop(PACKAGE_UNLOAD_FADE);
        } catch {
          // a voice already gone
        }
      }
      this.free(path);
    }
    if (pack) this.packReleases.push({ pack, paths: paths.filter((path) => this.finishing.has(path)) });
    this.sweep();
  }

  /** The memory the clips at `paths` take: their arena holds and the compressed bytes the decoder holds for them. */
  memoryOf(paths: readonly string[]): number {
    let total = 0;
    for (const path of paths) {
      const c = this.clips.get(path);
      if (!c?.entry) continue;
      if (c.hold) total += c.hold.bytes;
      else if (streamsFromPack({ load: c.entry.load, codec: c.entry.codec })) total += c.entry.bytes;
    }
    return total;
  }

  /** The packed sound at `path` for the core (`packMedia.ts`): the first holding package `current` says is still in the decoder. */
  packedSound(path: string, current: (name: string, packId: number) => boolean): PackedSound | null {
    const c = this.clips.get(path);
    if (!c?.entry) return null;
    for (const [name, id] of c.packs) {
      if (!current(name, id)) continue;
      const e = c.entry;
      return { pack: id, load: e.load, codec: e.codec, headFrames: e.prefetch?.frames ?? 0, url: c.streamUrl };
    }
    return null;
  }

  /** The audio session's release: every clip and voice dropped, every decoder package still waiting let go. */
  reset(): void {
    for (const c of this.clips.values()) {
      revokeUrl(c.url);
      try {
        c.hold?.release();
      } catch {
        // its backend went with the session
      }
    }
    this.clips.clear();
    this.voices.clear();
    this.finishing.clear();
    if (this.finishTimer !== null) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    // W12: the decoder worker is the page's and outlives the session: it lets go of every package.
    for (const r of this.packReleases.splice(0)) releaseDecoderPack(r.pack);
  }

  /** The live voices of `path` (pruned). */
  private liveVoices(path: string): AudioVoice[] {
    const set = this.voices.get(path);
    if (!set) return [];
    for (const v of set) {
      let alive = false;
      try {
        alive = v.alive ?? v.playing;
      } catch {
        alive = false;
      }
      if (!alive) set.delete(v);
    }
    if (set.size === 0) this.voices.delete(path);
    return [...set];
  }

  private free(path: string): void {
    const c = this.clips.get(path);
    this.clips.delete(path);
    this.finishing.delete(path);
    this.voices.delete(path);
    revokeUrl(c?.url ?? null);
    if (c?.hold) {
      // W12: the arena hold goes; the clip unloads one frame after its last voice let go too.
      c.hold.release();
      c.hold = null;
    }
    // ADR 0660: detached from the registry either way, so the holds of Worlds that played it don't keep it in the arena.
    this.deps.invalidateCached(path);
  }

  /** Frees the finishing clips whose voices have ended, lets go of the decoder packages that waited on them; polls while some remain. */
  private sweep(): void {
    for (const path of [...this.finishing]) if (this.liveVoices(path).length === 0) this.free(path);
    for (let i = this.packReleases.length - 1; i >= 0; i--) {
      const r = this.packReleases[i]!;
      if (r.paths.some((p) => this.finishing.has(p))) continue;
      this.packReleases.splice(i, 1);
      releaseDecoderPack(r.pack);
    }
    if (this.finishing.size > 0 && this.finishTimer === null) {
      this.finishTimer = setTimeout(() => {
        this.finishTimer = null;
        this.sweep();
      }, 250);
    }
  }
}
