// The Packages screen's model (ADR 0351 §6, 0552): what every panel reads (the project, `audio.json`'s document and
// value, the plan source and dependencies), which report a platform shows, and the actions that reach past
// `audio.json` (renames that rewrite scenes, prefabs and sidecars; Convert now). The panels in `index.tsx` render
// this and call these.
import { editProjectFiles } from "../../../editor/projectFileEdits";
import type { EditorProject } from "../../../editor/projects";
import { currentProject, status } from "../../../editor/state";
import { applyEdit } from "../../../editor/sdk/editResult";
import type { EditResult } from "../../../editor/editResult";
import { audioDependencies } from "../../../engine/audio/packaging/definitions";
import type { AudioProject } from "../../../engine/audio/project/types";
import type { ImportPlatform } from "../../../engine/scene/importSettings";
import type { SourceFacts } from "../../encoding/estimate";
import { convertProjectNow, projectPlanSource } from "../../encoding/studioEncoding";
import { configOf, studioPlan, type StudioPlanSource } from "../../encoding/studioPlan";
import { openMixDocument } from "../mixer/mixerDocument";
import { peaksOf } from "../samples/sampleSession";
import { addPackage, defsOf, packageRenameEdit, renamePackage } from "./packagesModel";
import { converting, exactReports, selectedPackage, selectedProfile } from "./packagesState";
import { addProfile, profileRenameEdit, renameProfile } from "./profilesModel";
import { estimatedReport, exactReport, type PlatformReport } from "./reportModel";

/** What every panel reads. */
export interface PackagesScreen {
  readonly project: EditorProject;
  readonly audio: AudioProject;
  readonly source: StudioPlanSource;
  readonly deps: ReturnType<typeof audioDependencies>;
  readonly readOnly: boolean;
  /** Apply an edit of `audio.json` as one undo step labelled `label`; false when it was refused or changed nothing. */
  commit(result: EditResult<AudioProject>, label: string): boolean;
}

/** The screen over the current project's `audio.json`; null with no project. */
export function packagesScreen(): PackagesScreen | null {
  const project = currentProject.value;
  const doc = openMixDocument(project);
  if (!project || !doc) return null;
  const json = (p: string) => (project.assets.has(p) ? project.assets.get(p) : undefined);
  return {
    project,
    audio: doc.value.value,
    source: projectPlanSource(project),
    deps: audioDependencies(json, (p) => project.assets.has(p)),
    readOnly: doc.readOnly,
    commit: (result, label) => applyEdit(result, label, (next) => doc.edit(next, { label }), doc.value.peek()),
  };
}

/** The package the Contents tab and the Inspector show: the selected one, else the first. */
export function shownPackage(s: PackagesScreen): string | null {
  return selectedPackage.value ?? defsOf(s.audio)[0]?.name ?? null;
}

const facts = (project: EditorProject) => (path: string): SourceFacts => {
  const peaks = peaksOf(project, path);
  return { bytes: project.sizeOf(path) ?? 0, frames: peaks?.frames ?? null, rate: peaks?.rate ?? null, channels: peaks?.channels ?? null };
};

/** The report for `platform`: Convert now's while `audio.json` hasn't changed since, else the estimate. */
export function reportFor(s: PackagesScreen, platform: ImportPlatform): PlatformReport {
  const exact = exactReports.value.get(platform);
  const plan = studioPlan(s.source, platform);
  if (exact && exact.against === s.audio) return exactReport(exact.report, plan);
  return estimatedReport(plan, facts(s.project));
}

/** Add a package and select it. */
export function addPackageSelected(s: PackagesScreen): void {
  const r = addPackage(s.audio);
  if (s.commit(r, "New package") && "next" in r) selectedPackage.value = defsOf(r.next).at(-1)!.name;
}

/** Add a profile and select it. */
export function addProfileSelected(s: PackagesScreen): void {
  const r = addProfile(s.audio);
  if (s.commit(r, "New profile") && "next" in r) selectedProfile.value = Object.keys(configOf(r.next).profiles).at(-1)!;
}

/** Rename a package, keep it selected, and rewrite the `AudioPackageLoader` fields naming it in scenes and prefabs. */
export function renamePackageEverywhere(s: PackagesScreen, from: string, to: string): void {
  if (!s.commit(renamePackage(s.audio, from, to), `Rename package ${from} to ${to}`)) return;
  if (selectedPackage.peek() === from) selectedPackage.value = to;
  void editProjectFiles(s.project, packageRenameEdit(from, to), `Rename package ${from} to ${to}`).then((changed) => {
    if (changed.length > 0) status.value = { kind: "info", text: `Renamed ${from} to ${to} in ${changed.length} scene${changed.length === 1 ? "" : "s"} and prefab${changed.length === 1 ? "" : "s"}.` };
  });
}

/** Rename a profile, select it, and rewrite the sidecars that choose it. */
export function renameProfileEverywhere(s: PackagesScreen, from: string, to: string): void {
  if (!s.commit(renameProfile(s.audio, from, to), `Rename profile ${from} to ${to}`)) return;
  selectedProfile.value = to;
  void editProjectFiles(s.project, profileRenameEdit(from, to), `Rename profile ${from} to ${to}`);
}

/** Convert now for `platform`, keeping its report against the `audio.json` value it ran on. */
export function convertNow(s: PackagesScreen, platform: ImportPlatform): void {
  if (converting.peek()) return;
  const abort = new AbortController();
  converting.value = { platform, done: 0, total: 0, abort };
  const against = s.audio;
  void convertProjectNow(s.project, platform, (p) => (converting.value = { platform, done: p.done, total: p.total, abort }), abort.signal)
    .then((report) => {
      if (report) exactReports.value = new Map([...exactReports.peek(), [platform, { report, against }]]);
      status.value = { kind: "info", text: report ? `Converted ${report.totals.files} sound${report.totals.files === 1 ? "" : "s"} for ${platform}.` : "No audio to convert." };
    })
    .catch((err: unknown) => {
      status.value = { kind: abort.signal.aborted ? "info" : "error", text: abort.signal.aborted ? "Conversion cancelled." : `Convert now failed: ${err instanceof Error ? err.message : String(err)}` };
    })
    .finally(() => (converting.value = null));
}
