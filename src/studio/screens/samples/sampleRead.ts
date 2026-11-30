// A sample's edits as the Studio's other readers see them (ADR 0342, 0233): through `readAsset`, so an open sidecar or
// derived-sample document's edits (the Samples screen's, not yet written) show at once, not once their write lands.
// One reading rule for the Sequence view's sources, the Samples list's meta line and its thumbnails:
// - an audio file's edits are its sidecar's (`<file>.meta.json`): the `sample` block, or the legacy loop fields as one
//   loop (`sampleEditsFromSidecar`); none of either is null, and a sidecar that doesn't parse is unknown;
// - a derived sample (`*.sample.json`) plays its source from its range's start with its own `sample` block; one not
//   read yet is unknown.
import { readAsset } from "../../../editor/assetDocuments";
import type { EditorProject } from "../../../editor/projects";
import { sampleEditsFromSidecar } from "../../../engine/audio/sample/format";
import type { DerivedSampleAsset, SampleEdits } from "../../../engine/audio/sample/types";
import { parseImportSettings, sidecarPath, type ImportSettings } from "../../../engine/scene/importSettings";
import { DERIVED_KIND, SIDECAR_KIND, isDerived, registerSampleKinds } from "./sampleSession";

/** What `readSample` gives for a sample path. */
export interface SampleRead {
  /** The audio file it plays (a derived sample's source, "" when it names none). */
  readonly file: string;
  /** Where its playable part starts in that file, seconds (a derived sample's range start). */
  readonly base: number;
  /** Its sample edits: null when it has none, undefined when that can't be known. */
  readonly edits: SampleEdits | null | undefined;
  /** The derived sample as it reads now (null for an audio file). */
  readonly derived: DerivedSampleAsset | null;
}

/** The sample at `path` (an audio file or a `*.sample.json`) as it reads now, unsaved document edits included. Tracks them. */
export function readSample(project: EditorProject, path: string): SampleRead {
  registerSampleKinds();
  if (isDerived(path)) {
    const derived = readAsset<DerivedSampleAsset>(project, path, DERIVED_KIND).value;
    if (project.assets.get(path) === undefined) return { file: path, base: 0, edits: undefined, derived };
    return { file: derived.source, base: derived.range?.[0] ?? 0, edits: derived.sample, derived };
  }
  const side = sidecarPath(path);
  if (!readable(project.assets.get(side))) return { file: path, base: 0, edits: undefined, derived: null };
  const settings = readAsset<ImportSettings>(project, side, SIDECAR_KIND).value;
  return { file: path, base: 0, edits: settings.sample || settings.loopStart !== null ? sampleEditsFromSidecar(settings) : null, derived: null };
}

/** A sidecar's saved JSON parses (`readAsset` reads one that doesn't as the defaults; here it is unknown). */
function readable(raw: unknown): boolean {
  try {
    parseImportSettings(raw);
    return true;
  } catch {
    return false;
  }
}
