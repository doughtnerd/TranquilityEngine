// What the Playlists screen's panels read from the project beside the open playlist (ADR 0517): whether it can be saved,
// a linked entry's facts and body, a sample's length, the open playlist's live levels and a Clip's source (0562). Each
// tracks the signals it reads.
import type { Entry, PlaylistBody } from "../../../engine/audio/playlist/types";
import { audioProject } from "../../shell/audioProject";
import { shownNow, voiceTime } from "./auditionView";
import { liveWeights } from "./blendViewModel";
import { entryLevels } from "./liveModel";
import { editContext, loadPlaylist, testValues } from "./playlistsScreen";
import { factsOf } from "./playlistTree";
import { projectPeaks, projectSources } from "./sequence/sequenceSources";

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

/** The open playlist's live level per entry, 0..1: a Blend's weights at the test values, else what the audition plays. */
export function openEntryLevels(body: PlaylistBody): number[] {
  return body.type === "blend" ? liveWeights(body, editContext.value.parameters, testValues.value, voiceTime() ?? 0) : entryLevels(body, shownNow(), loadPlaylist);
}

/** A Clip's sample for its lanes (peaks, playable start and length, loops); null for another type or with no sample. */
export function clipSourceOf(body: PlaylistBody) {
  const sample = body.type === "clip" && body.entries[0]?.kind === "sample" ? body.entries[0].sample : null;
  if (!sample) return null;
  const facts = sampleFacts()(sample);
  return { peaks: projectPeaks(sample), start: facts?.start ?? 0, length: facts?.length ?? null, loops: facts?.loops ?? [] };
}
