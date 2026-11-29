// The Languages tab's model (ADR 0354 §1, §2, §9): who may edit `project.json`'s `languages` (the editor owns the file;
// the Studio edits the section only while no editor holds the project lock, else shows it read-only with "Edit in the
// editor"; the section's edits are the editor's own, `editor/ui/settings/languageEdits.ts`, so both apps keep one set of rules),
// `audio.json`'s `localisation` settings (roots, loudness, duration tolerance, what a missing line does), each refused
// or next (0313), and the per-user preview language. Pure.
import { AUDIO_LOCALISATION_LIMITS, defaultAudioLocalisation } from "../../../engine/audio/localisation/format";
import type { AudioLocalisation } from "../../../engine/audio/localisation/types";
import type { AudioProject } from "../../../engine/audio/project/types";
import { cleanFolder, languageOf, type LanguageSettings } from "../../../engine/localisation/languages";
import { refuse, type EditResult } from "../../../editor/sdk/editResult";

// --- the lock rule -------------------------------------------------------------------------------------------------------

/** Whether the Studio may edit `project.json`'s languages now, and why not. */
export type LanguagesAccess =
  | { readonly editable: true }
  | { readonly editable: false; readonly reason: string; readonly editInEditor: boolean };

export interface AccessFacts {
  /** The project can be saved to (not a sample, not opened read-only). */
  readonly canSave: boolean;
  /** The editor's lock on the project: held, not held, or not known yet (still being read). */
  readonly editorLock: "held" | "none" | "unknown";
}

/** 0354 §1 ownership: editable only with a writable project and no editor holding it. */
export function languagesAccess(f: AccessFacts): LanguagesAccess {
  if (!f.canSave) return { editable: false, reason: "The project is read-only.", editInEditor: false };
  if (f.editorLock === "held") return { editable: false, reason: "The editor has this project open, and project.json is the editor's: change languages in its Project Settings.", editInEditor: true };
  if (f.editorLock === "unknown") return { editable: false, reason: "Checking whether the editor has this project open…", editInEditor: false };
  return { editable: true };
}

// --- audio.json localisation ---------------------------------------------------------------------------------------------

const withLocalisation = (p: AudioProject, change: (l: AudioLocalisation) => AudioLocalisation): EditResult<AudioProject> =>
  ({ next: { ...p, localisation: change(p.localisation ?? defaultAudioLocalisation()) } });

/** The localised roots, from typed folders. */
export function setRoots(p: AudioProject, folders: readonly string[]): EditResult<AudioProject> {
  const roots: string[] = [];
  for (const f of folders) {
    const c = cleanFolder(f);
    if (c === null) return refuse(`"${f}" isn't a project folder`);
    const clash = roots.find((x) => x === c || c.startsWith(`${x}/`) || x.startsWith(`${c}/`));
    if (clash !== undefined) return refuse(`"${c}" ${clash === c ? "is listed twice" : `overlaps "${clash}"`}`);
    roots.push(c);
  }
  if (roots.length > AUDIO_LOCALISATION_LIMITS.roots) return refuse(`at most ${AUDIO_LOCALISATION_LIMITS.roots} roots`);
  return withLocalisation(p, (l) => ({ ...l, roots }));
}

export function setLoudness(p: AudioProject, mode: AudioLocalisation["loudness"]["mode"], target: number): EditResult<AudioProject> {
  const [lo, hi] = AUDIO_LOCALISATION_LIMITS.target;
  if (!(target >= lo && target <= hi)) return refuse(`the target is ${lo} to ${hi}`);
  return withLocalisation(p, (l) => ({ ...l, loudness: { mode, target } }));
}

export function setTolerance(p: AudioProject, share: number): EditResult<AudioProject> {
  const [lo, hi] = AUDIO_LOCALISATION_LIMITS.durationTolerance;
  if (!(share >= lo && share <= hi)) return refuse(`the tolerance is ${lo * 100}% to ${hi * 100}%`);
  return withLocalisation(p, (l) => ({ ...l, durationTolerance: share }));
}

export const setMissing = (p: AudioProject, missing: AudioLocalisation["missing"]): EditResult<AudioProject> => withLocalisation(p, (l) => ({ ...l, missing }));

// --- preview language ----------------------------------------------------------------------------------------------------

/** The preview language (0354 §1, per user): the stored one when it is a project language, else the start language. */
export const previewLanguageOf = (stored: string | null, s: LanguageSettings): string => (stored ? languageOf(s, stored)?.code : undefined) ?? s.default;
