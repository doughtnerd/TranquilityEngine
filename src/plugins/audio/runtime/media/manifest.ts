/**
 * Internal (ADR 0351 §7, 0507): the shape of a build's media table, `game.json`'s `audio`. The export writes it
 * (`export/audio.ts`), the player hands it to the audio plugin (`mediaTable.ts`), which owns what it means; the build
 * format (`export/format.ts`) refers to it here, so the runtime plugin never imports the export tool.
 */
import type { LoadMode } from "../../../../engine/audio/encoding/types";
import type { PackCodec } from "../../../../engine/audio/packaging/format";
import type { ImportPlatform } from "../../../../engine/scene/importSettings";

/** `game.json`'s `audio` (ADR 0351 §7). */
export interface AudioManifest {
  /** The platform the build's audio was converted for. */
  readonly platform: ImportPlatform;
  /** The build's packages (`audio/packages/<name>.mycopak`), in `audio.json`'s order. */
  readonly packages: readonly AudioManifestPackage[];
  /** Converted or packaged sounds by project path (references in scenes, playlists and scripts stay project paths). */
  readonly media: Readonly<Record<string, AudioMediaEntry>>;
}

export interface AudioManifestPackage {
  readonly name: string;
  /** The package file (its base part when it has language parts), relative to the build's root. */
  readonly url: string;
  readonly bytes: number;
  /** Loaded at engine start, before the first scene. */
  readonly preload: boolean;
  /**
   * ADR 0354 §6: its language parts (`audio/packages/<name>.<code>.mycopak`), one per shipped language, when its contents
   * reach localised files. Omitted for a package without any.
   */
  readonly languages?: Readonly<Record<string, { readonly url: string; readonly bytes: number }>>;
}

/**
 * One sound in the media table: in a package (`package`), or a loose file. `url` (relative to the build's root) is a
 * packaged `stream` sound's loose media (`audio/stream/<hash>.<ext>`); a converted loose file has none: it keeps its own
 * project path, which `Assets` serves.
 */
export interface AudioMediaEntry {
  /** The first package holding it (in `audio.json`'s order). */
  readonly package?: string;
  /** Every package holding it, when there are several (A3): its bytes are in each, and loading any one makes it playable. */
  readonly packages?: readonly string[];
  /**
   * ADR 0354 §6: a localised file's language part, in its package(s): the first shipped language whose part holds it
   * (its own language, or one that falls back to it). Omitted for a sound in a base part or loose.
   */
  readonly language?: string;
  /** Every language part holding it, when there are several (`fr-CA`'s part may hold the `fr` file). */
  readonly languages?: readonly string[];
  readonly url?: string;
  readonly codec: PackCodec;
  readonly load: LoadMode;
  readonly rate: number;
  readonly channels: number;
  /** Frames per channel it decodes to. */
  readonly frames: number;
}
