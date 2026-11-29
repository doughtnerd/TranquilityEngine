// Which project files are sound files (ADR 0479): the one list of audio file extensions, and the rules built on it.
// The export converts and ships these, the editor gives them the audio asset kind, the Studio lists and imports them and
// a debug-link build serves them to a replay. The list is the decoder's containers (WAV, FLAC, MP3, Ogg Vorbis and Opus,
// AAC in MP4 or ADTS) plus AIFF, the lossless source ADR 0351 names: the core warns once that it can't decode an AIFF
// file, and `auto` encoding counts it as lossless like WAV and FLAC.
//
// It imports no values but a suffix, so pure modules (encoding defaults, the export plan) use it without pulling in parsers.
import { SAMPLE_SUFFIX } from "./sample/types";
import type { AUDIO_TYPES } from "../core/mimeTypes";

/** Sound file extensions, lower case with the dot. Each has a row in the MIME table (the compiler refuses one without). */
export const AUDIO_EXTENSIONS = [".wav", ".wave", ".flac", ".aif", ".aiff", ".aifc", ".mp3", ".ogg", ".oga", ".opus", ".m4a", ".aac"] as const satisfies readonly (keyof typeof AUDIO_TYPES)[];

/** The lossless ones: `auto` encoding converts these to Vorbis and ships the rest as they are (ADR 0351). */
const LOSSLESS_EXTENSIONS: readonly string[] = [".wav", ".wave", ".flac", ".aif", ".aiff", ".aifc"];

/** The extension of `path`'s file name, lower case with the dot ("" when it has none). */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** True when `path` names a sound file (by its extension, any case). */
export const isAudioPath = (path: string): boolean => (AUDIO_EXTENSIONS as readonly string[]).includes(extensionOf(path));

/** True when `path` names a lossless sound file (WAV, FLAC, AIFF). */
export const isLosslessAudio = (path: string): boolean => LOSSLESS_EXTENSIONS.includes(extensionOf(path));

/** `path` without its sound file extension (unchanged when it isn't a sound file). */
export const withoutAudioExtension = (path: string): string => (isAudioPath(path) ? path.slice(0, path.length - extensionOf(path).length) : path);

/** True for a flattened render (`<stem>.flat<n>.wav`, ADR 0342 Flatten): a source version of its sample, not a sample. */
export const isFlatRender = (path: string): boolean => /\.flat\d+\.wav$/i.test(path);

/**
 * True for a sample (ADR 0342): a sound file or a derived sample (`*.sample.json`), but not a flattened render (the
 * version menu lists it under its sample). An import sidecar (`*.meta.json`) is neither, by its last suffix.
 */
export const isSamplePath = (path: string): boolean => !isFlatRender(path) && (isAudioPath(path) || path.toLowerCase().endsWith(SAMPLE_SUFFIX));
