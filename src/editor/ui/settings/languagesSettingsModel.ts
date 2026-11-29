// Project Settings > Languages (ADR 0354 §1 L7, extended by 0356 §3 T7 and 0357 §2 S5): `project.json`'s `languages`
// section as part of the settings draft, through its settings section handle (ADR 0253), and the section's edits, each
// refused or next (0313): add, remove, move and rename languages (a regional code pre-fills its parent as fallback), a
// language's code, own fallback chain, `ship`, `direction`, fonts and `voice: false`; the project's reference, start
// language, fallback chain, `useSystemLanguage`, `remember` and `voice` mode (followText or separate).
//
// The editor owns `project.json`; the Studio edits this section only while no editor holds the project (0354 §1), so
// the editor never has to wait for it. The edits' rules are `../../languageEdits.ts`, shared with the Studio; this
// module lifts them into the draft.
//
// Pure.
import {
  languagesToJson, parseLanguages, type LanguageSettings, type TextDirection, type VoiceMode,
} from "../../../engine/localisation/languages";
import * as edits from "../../languageEdits";
import type { SettingsDraft, SettingsProblem } from "../../projectSettingsModel";
import { settingsSection } from "../../settingsSection";
import { mapEdit, type EditResult } from "../../sdk/editResult";

/** The `languages` key of the draft: read leniently (English only when absent), written minimal. */
export const languagesSettings = settingsSection<LanguageSettings>({
  key: "languages",
  parse: (written) => {
    const { languages, problems } = parseLanguages(written);
    return { settings: languages, problems };
  },
  write: (draft, s) => ({ ...draft, languages: languagesToJson(s) }),
});

/** What keeps the draft from saving, under `languages`. */
export const languagesProblems = (draft: SettingsDraft): SettingsProblem[] => languagesSettings.problems(draft);

/** Lift an edit of the section into the draft. */
const onDraft = (draft: SettingsDraft, edit: (s: LanguageSettings) => EditResult<LanguageSettings>): EditResult<SettingsDraft> =>
  mapEdit(edit(languagesSettings.read(draft)), (s) => languagesSettings.write(draft, s));

type DraftEdit = EditResult<SettingsDraft>;

export const addLanguage = (draft: SettingsDraft, rawCode: string, name = ""): DraftEdit => onDraft(draft, (s) => edits.addLanguage(s, rawCode, name));
export const removeLanguage = (draft: SettingsDraft, code: string): DraftEdit => onDraft(draft, (s) => edits.removeLanguage(s, code));
export const moveLanguage = (draft: SettingsDraft, code: string, by: -1 | 1): DraftEdit => onDraft(draft, (s) => edits.moveLanguage(s, code, by));
export const renameLanguage = (draft: SettingsDraft, code: string, name: string): DraftEdit => onDraft(draft, (s) => edits.renameLanguage(s, code, name));
export const setLanguageCode = (draft: SettingsDraft, code: string, rawNext: string): DraftEdit => onDraft(draft, (s) => edits.setLanguageCode(s, code, rawNext));
export const setShip = (draft: SettingsDraft, code: string, ship: boolean): DraftEdit => onDraft(draft, (s) => edits.setShip(s, code, ship));
export const setDirection = (draft: SettingsDraft, code: string, direction: TextDirection): DraftEdit => onDraft(draft, (s) => edits.setDirection(s, code, direction));
export const setLanguageVoice = (draft: SettingsDraft, code: string, voice: boolean): DraftEdit => onDraft(draft, (s) => edits.setLanguageVoice(s, code, voice));
export const addFont = (draft: SettingsDraft, code: string, path: string): DraftEdit => onDraft(draft, (s) => edits.addFont(s, code, path));
export const removeFont = (draft: SettingsDraft, code: string, path: string): DraftEdit => onDraft(draft, (s) => edits.removeFont(s, code, path));
export const setLanguageFallback = (draft: SettingsDraft, code: string, codes: readonly string[]): DraftEdit => onDraft(draft, (s) => edits.setLanguageFallback(s, code, codes));
export const setProjectFallback = (draft: SettingsDraft, codes: readonly string[]): DraftEdit => onDraft(draft, (s) => edits.setProjectFallback(s, codes));
export const setReference = (draft: SettingsDraft, code: string, tableCount: number): DraftEdit => onDraft(draft, (s) => edits.setReference(s, code, tableCount));
export const setDefault = (draft: SettingsDraft, code: string): DraftEdit => onDraft(draft, (s) => edits.setDefault(s, code));
export const setUseSystemLanguage = (draft: SettingsDraft, on: boolean): DraftEdit => onDraft(draft, (s) => edits.setUseSystemLanguage(s, on));
export const setRemember = (draft: SettingsDraft, on: boolean): DraftEdit => onDraft(draft, (s) => edits.setRemember(s, on));
export const setVoiceMode = (draft: SettingsDraft, voice: VoiceMode): DraftEdit => onDraft(draft, (s) => edits.setVoiceMode(s, voice));
