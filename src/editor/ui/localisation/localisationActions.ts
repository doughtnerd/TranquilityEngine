// What the Localisation panel does to the project (ADR 0356 §9, 0533), apart from drawing it: guarded writes of table,
// key and translation edits through the strings files' asset documents (one undo step each), the export download,
// applying an import, the text fit check over the open scene's views, gathering the files the Report reads, and the
// dismissed unkeyed text (`.myco/localisation-ignore.json`). The panel renders and calls these.
import { signal } from "@preact/signals";
import { formatJson } from "../../../engine/core/jsonText";
import { viewport } from "../../../engine/editor";
import type { ImportPreview } from "../../../engine/localisation/exchange/importPreview";
import type { ExchangeProject } from "../../../engine/localisation/exchange/model";
import { stringsPathKind, translationPath, type StringTable } from "../../../engine/localisation/strings/format";
import type { TranslationFile } from "../../../engine/localisation/strings/translation";
import { estimateText } from "../../../engine/ui/layout";
import { openAssetDocument } from "../../assetDocuments";
import { openAsset } from "../../assetKindHost";
import { openScript } from "../../code/codeBuffers";
import type { EditResult } from "../../editResult";
import { errorStatus } from "../../messages";
import { joinPath } from "../../projectPaths";
import type { EditorProject } from "../../projects";
import { openScene, status } from "../../state";
import { STRINGS_KIND, type StringsFile } from "../../stringsKind";
import { fitCheck, type FitMeasure, type FitResult } from "../../textFit";
import { loadSvelteParser } from "../../uiEdit/svelteText";
import { fitTargets, type SizeOf } from "../../uiViewStrings";
import { exportFiles, importWrites, type ExportChoice } from "./exchangeModel";
import type { TableAccess } from "./localisationData";
import { stringsFileJson } from "./projectStrings";
import type { KeyChange } from "./stringsModel";

const IGNORE_FILE = ".myco/localisation-ignore.json";

/** Dismissed unkeyed text (`.myco/localisation-ignore.json`), as last read. */
export const ignoredText = signal<readonly string[]>([]);

/** Read the dismissed unkeyed text again (none when the project has no folder or the file can't be read). */
export async function readIgnored(project: EditorProject): Promise<void> {
  const fs = project.fileSystem, root = project.root;
  if (!fs || !root) return;
  try {
    const path = joinPath(root, IGNORE_FILE);
    const raw: unknown = (await fs.exists(path)) ? JSON.parse(await fs.readText(path)) : [];
    ignoredText.value = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    ignoredText.value = [];
  }
}

/** Dismiss one unkeyed text: shown dismissed at once, saved when the project can be. */
export async function dismissText(project: EditorProject, id: string): Promise<void> {
  const next = [...new Set([...ignoredText.peek(), id])];
  ignoredText.value = next;
  const fs = project.fileSystem, root = project.root;
  if (!fs || !root || !project.canSave) return;
  try {
    await fs.mkdir(joinPath(root, ".myco"));
    await fs.writeText(joinPath(root, IGNORE_FILE), formatJson(next));
  } catch (err) {
    status.value = errorStatus("Couldn't save the dismissed text", err);
  }
}

/** Open a report row's file: a component or script in the Code panel at its line, anything else as its asset. */
export function openReportRow(path: string, line?: number): void {
  if (line !== undefined && /\.(svelte|ts|tsx|js|mjs)$/i.test(path)) openScript(path, { line, column: 1 });
  else openAsset(path);
}

/** The files gathering reads: every project file's value (strings files as their documents hold them), and the scripts' text. */
export function gatherFiles(project: EditorProject): [string, unknown][] {
  const out: [string, unknown][] = project.files.map((f) => [f, stringsPathKind(f) ? stringsFileJson(project, f) : project.assets.get(f)]);
  for (const [f, text] of project.scripts) out.push([f, text]);
  return out;
}

const refuse = (verb: string, refused: string) => void (status.value = { kind: "info", text: `Can't ${verb}: ${refused}.` });

function writeTable(project: EditorProject, path: string, table: StringTable, label: string): void {
  openAssetDocument<StringsFile>(project, path, STRINGS_KIND).edit({ kind: "table", table }, { label });
}

function writeTranslation(project: EditorProject, tablePath: string, translation: TranslationFile, label: string): void {
  openAssetDocument<StringsFile>(project, translationPath(tablePath, translation.language), STRINGS_KIND).edit({ kind: "translation", translation }, { label });
}

/** The panel's edits, each written only when it isn't refused and the table may be written now (else the status says why). */
export interface StringsWrites {
  /** A table edit (`verb` names it in the status and, capitalised, in the undo history). */
  table(table: string, verb: string, r: EditResult<StringTable>): void;
  /** A key change: the table and every translation it touched, one undo step each. */
  keyChange(table: string, verb: string, r: EditResult<KeyChange>): void;
  /** A translation edit. */
  translation(table: string, verb: string, r: EditResult<TranslationFile>): void;
}

export function stringsWrites(project: EditorProject, accessOf: (table: string) => TableAccess): StringsWrites {
  /** The undo label, or null after saying why the edit can't be written. */
  const allowed = (table: string, verb: string, r: EditResult<unknown>): string | null => {
    if ("refused" in r) return refuse(verb, r.refused), null;
    const access = accessOf(table);
    if (!access.editable) return refuse(verb, access.reason), null;
    return verb.charAt(0).toUpperCase() + verb.slice(1);
  };
  return {
    table(table, verb, r) {
      const label = allowed(table, verb, r);
      if (label !== null && "next" in r) writeTable(project, table, r.next, label);
    },
    keyChange(table, verb, r) {
      const label = allowed(table, verb, r);
      if (label === null || !("next" in r)) return;
      writeTable(project, table, r.next.table, label);
      for (const tr of Object.values(r.next.translations)) writeTranslation(project, table, tr, label);
    },
    translation(table, verb, r) {
      const label = allowed(table, verb, r);
      if (label !== null && "next" in r) writeTranslation(project, table, r.next, label);
    },
  };
}

/** Download the chosen export's files, named after the project, and say which. */
export function downloadExport(data: ExchangeProject, choice: ExportChoice, projectName: string): void {
  const files = exportFiles(data, choice.format, { tables: choice.tables, languages: choice.languages, onlyNeedsWork: choice.onlyNeedsWork }, (projectName || "strings").replace(/[^\w-]+/g, "-"));
  for (const f of files) {
    const url = URL.createObjectURL(new Blob([f.text], { type: f.mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  status.value = { kind: "info", text: `Exported ${files.map((f) => f.name).join(", ")}.` };
}

/** Write a previewed import into the translations the editor may write now, and say what it wrote and left out. */
export function applyImport(project: EditorProject, data: ExchangeProject, preview: ImportPreview, writable: (table: string) => boolean): void {
  const { files, blocked } = importWrites(data, preview, writable);
  for (const f of files) writeTranslation(project, f.table, f.translation, `Import translations (${f.language})`);
  status.value = { kind: "info", text: `Imported into ${files.length} translation file${files.length === 1 ? "" : "s"}${blocked.length ? `; left out ${blocked.join(", ")} (the Studio's, while it runs)` : ""}.` };
}

/** The fit check's measurer: the engine's canvas text measuring where there's a canvas, else the UI core's estimate. */
async function engineMeasure(): Promise<FitMeasure> {
  try {
    const m = await import("../../../engine/render/babylon/uiText");
    return m.measureText;
  } catch {
    return estimateText;
  }
}

/** The text fit check over what the open scene's views render (ADR 0423 wave F), or null after saying why it failed. */
export async function checkTextFit(project: EditorProject, data: ExchangeProject): Promise<FitResult | null> {
  try {
    const measure = await engineMeasure();
    await loadSvelteParser();
    const scene = openScene.value;
    const sizeOf: SizeOf = (c) => (scene ? (viewport(scene.sync.world).uiElementBox(c)?.size ?? null) : null);
    const { targets, unrendered } = fitTargets(scene?.sync.sceneNode ?? null, sizeOf, project.files);
    return fitCheck({ project: data, targets, unrendered, measure });
  } catch (err) {
    status.value = errorStatus("Couldn't check the text fit", err);
    return null;
  }
}
