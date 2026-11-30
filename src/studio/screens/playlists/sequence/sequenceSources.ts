// What the Sequence view reads from the project about a clip's source: a sample's length (its peaks, after its trim),
// loops, markers, kind and tempo from its edits (`readSample`: an audio file's sidecar or a derived `*.sample.json`,
// ADR 0342, unsaved Samples-screen edits included), the peaks to draw, and a linked playlist (none has a natural length the Studio can know
// before it plays, so playlist clips use their own length). Peaks come from the Samples screen's shared reader, so
// a file is decoded once for both screens. Tracks the project's signals.
import { audioProject } from "../../../shell/audioProject";
import { docVersion } from "../../../../editor/state";
import type { EditorProject } from "../../../../editor/projects";
import type { PeakMips } from "../../../../plugins/audio/editor/music/peaksMip";
import { lengthOf, pcmNow, peaksOf } from "../../samples/sampleSession";
import { readSample } from "../../samples/sampleRead";
import type { Pcm } from "../../samples/seam";
import type { SourceFacts, SourceOf } from "./sequenceModel";

/** A sample's facts for the timeline (length null until its peaks are read). */
function sampleFacts(p: EditorProject, path: string): SourceFacts {
  const { file, base, edits } = readSample(p, path);
  const fileLength = lengthOf(p, file);
  const trim = edits?.trim ?? null;
  const start = base + (trim ? trim[0] : 0);
  const end = trim ? base + trim[1] : fileLength;
  return {
    length: end !== null && end !== undefined ? Math.max(0, end - start) : null,
    start,
    loops: (edits?.loops ?? []).map((l) => ({ id: l.id, start: base + l.start, end: base + l.end, active: l.active, binding: l.binding, exit: l.exit, exitFadeMs: l.exitFadeMs, reentry: l.reentry })),
    // A sample's Entry marker is its pre-entry for a Switch change (ADR 0350); a clip in a sequence doesn't use it.
    markers: (edits?.markers ?? []).flatMap((m) => (m.type === "entry" ? [] : [{ id: m.id, name: m.name, at: base + m.at, type: m.type }])),
    kind: edits?.kind,
    bpm: edits?.tempo?.bpm ?? null,
  };
}

/** The project's `SourceOf` (tracks the project). */
export function projectSources(): SourceOf {
  const p = audioProject.value;
  void docVersion.value;
  const cache = new Map<string, SourceFacts | null>();
  return (c) => {
    if (!p || c.sample === undefined) return null;
    if (!cache.has(c.sample)) cache.set(c.sample, sampleFacts(p, c.sample));
    return cache.get(c.sample)!;
  };
}

/** A sample's tempo (its sidecar's or derived sample's edits), null when it has none, undefined when unknown (the lint's `sampleTempo`). */
export function projectSampleTempo(path: string): { bpm: number } | null | undefined {
  const p = audioProject.peek();
  if (!p) return undefined;
  const { edits } = readSample(p, path);
  if (edits === undefined) return undefined;
  return edits?.tempo ? { bpm: edits.tempo.bpm } : null;
}

/** A sample's decoded audio (its audio file's), for the spectrogram; null while it decodes (decoding starts on the first ask). */
export function projectPcm(path: string): Pcm | null {
  const p = audioProject.value;
  if (!p) return null;
  return pcmNow(p, readSample(p, path).file);
}

/** The peaks to draw for a sample (its audio file's), null while they load. */
export function projectPeaks(path: string): PeakMips | null {
  const p = audioProject.value;
  if (!p) return null;
  return peaksOf(p, readSample(p, path).file);
}
