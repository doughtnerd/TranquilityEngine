// The open project's string tables as the Localisation panel and the Inspector's Localise control read them: every
// strings file's current value (an open asset document's, unwritten edits included, else the file's), with the
// project's languages, as an `ExchangeProject`; and whether the editor may write each table now (the ownership rule,
// `localisationData.ts` `tableAccess`, over the project's audio data and the Studio's lock).
import type { ExchangeProject } from "../../../engine/localisation/exchange/model";
import { parseLanguages, type LanguageSettings } from "../../../engine/localisation/languages";
import { stringsPathKind } from "../../../engine/localisation/strings/format";
import { readAsset } from "../../assetDocuments";
import type { EditorProject } from "../../projects";
import { exchangeProjectOf, namesStudioTables, studioOwnedTables, tableAccess, type TableAccess } from "./localisationData";
import { studioLock } from "./studioLock";
import { STRINGS_KIND, stringsFormat, type StringsFile } from "../../stringsKind";

/** The project's languages (`project.json`'s `languages`, English only when absent). */
export const languagesOf = (project: EditorProject): LanguageSettings => parseLanguages(project.settings.languages).languages;

/** The project's strings files with their current values. */
export function stringsFiles(project: EditorProject): [string, StringsFile][] {
  return project.files.filter((f) => stringsPathKind(f) !== null).map((f) => [f, readAsset<StringsFile>(project, f, STRINGS_KIND).value]);
}

/** The project's tables and translations. */
export const projectStrings = (project: EditorProject): ExchangeProject => exchangeProjectOf(languagesOf(project), stringsFiles(project));

/** A strings file's current value as the JSON it saves as (what gathering and Extract read). */
export function stringsFileJson(project: EditorProject, path: string): unknown {
  return JSON.parse(stringsFormat.format(readAsset<StringsFile>(project, path, STRINGS_KIND).value));
}

/** Whether the editor may write each of the project's tables now: the ownership rule over its audio data and the Studio's lock, as last read. */
export function tableAccessOf(project: EditorProject): (table: string) => TableAccess {
  const owned = studioOwnedTables(project.files.filter(namesStudioTables).map((f) => [f, project.assets.get(f)] as const));
  const lock = studioLock.value;
  return (table) => tableAccess({ canSave: project.canSave, studioOwned: owned.has(table), studioLock: lock });
}
