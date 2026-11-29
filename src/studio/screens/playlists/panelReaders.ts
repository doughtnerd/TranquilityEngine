// What the Playlists screen's panels read from the project beside the open playlist (ADR 0517): whether it can be saved,
// a linked entry's facts and body, a sample's length. Each tracks the signals it reads.
import type { Entry, PlaylistBody } from "../../../engine/audio/playlist/types";
import { audioProject } from "../../shell/audioProject";
import { loadPlaylist } from "./playlistsScreen";
import { factsOf } from "./playlistTree";
import { projectSources } from "./sequence/sequenceSources";

/** The project can be saved (edits are allowed). */
export const writable = (): boolean => !!audioProject.value?.canSave;

/** A linked entry's playlist facts (its type and axes), null for any other entry or an unreadable file. */
export function factsOfEntry(e: Entry): ReturnType<typeof factsOf> | null {
  if (e.kind !== "linked") return null;
  const b = loadPlaylist(e.playlist);
  return b ? factsOf(b) : null;
}

/** The playlist an entry plays: an embedded one's body, a linked one's file; null for a sample, line or generator. */
export const bodyOfEntry = (e: Entry): PlaylistBody | null => (e.kind === "embedded" ? e.embedded : e.kind === "linked" ? loadPlaylist(e.playlist) : null);

/** A sample's length in seconds (its playable part), null until its peaks are read. Tracks the project. */
export function sampleLength(): (sample: string) => number | null {
  const of = projectSources();
  return (sample) => of({ sample } as never)?.length ?? null;
}

/** A sample's facts as the Library and a Clip's waveform show them. */
export function sampleFacts(): (sample: string) => ReturnType<ReturnType<typeof projectSources>> {
  const of = projectSources();
  return (sample) => of({ sample } as never);
}
