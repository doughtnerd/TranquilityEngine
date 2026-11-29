// The Localisation panel (ADR 0356 §9, T7): Strings, Report and Exchange tabs over the open project's string tables.
// A view: it connects the pure models (`stringsModel.ts`, `reportModel.ts`, `textFit.ts`, `exchangeModel.ts`) to the project
// through `localisationActions.ts` (ADR 0533):
// every write goes through the files' asset documents (the `strings` kind), so each edit is one undo step in that
// file's history and Ctrl+Z in the panel undoes the chosen table's last edit. Tables audio data names are the Studio's
// (0357 §1): while the Studio holds the project they show read-only with "Edit in the Studio". The Report adds Svelte
// UI's unkeyed text (dismissals kept in `.myco/localisation-ignore.json`) and, on request, the text fit check over what
// the open scene's views render (ADR 0423 wave F).
import { signal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { gatherKeys } from "../../../engine/localisation/exchange/gather";
import type { ImportPreview } from "../../../engine/localisation/exchange/importPreview";
import type { ExchangeProject } from "../../../engine/localisation/exchange/model";
import { languageOf } from "../../../engine/localisation/languages";
import { languagesOf, stringsFiles, tableAccessOf } from "./projectStrings";
import { stringsPathKind } from "../../../engine/localisation/strings/format";
import { openIn } from "../../assetKindHost";
import { currentProject, docVersion } from "../../state";
import { loadSvelteParser, svelteParserLoaded } from "../../uiEdit/svelteText";
import { unkeyedTextOf } from "../../uiViewStrings";
import { Panel, usePanelState } from "../../widgets/panel/Panel";
import { importPreviewOf, type ExportChoice } from "./exchangeModel";
import { ExchangeView } from "./ExchangeView";
import { exchangeProjectOf } from "./localisationData";
import { localisationReport } from "./reportModel";
import { refreshStudioLock } from "./studioLock";
import type { FitResult } from "../../textFit";
import { ReportView } from "./ReportView";
import { STRINGS_KIND } from "../../stringsKind";
import { addKey, ALL_STRINGS, deleteKey, duplicateKey, filterRows, renameKey, setMaxLength, setNotes, setReferenceText, setReviewed, setTranslation, stringRows, type StringsQuery } from "./stringsModel";
import { StringsView } from "./StringsView";
import { applyImport, checkTextFit, dismissText, downloadExport, gatherFiles, ignoredText, openReportRow, readIgnored, stringsWrites } from "./localisationActions";
import "./localisation.css";
import { EmptyState } from "../../widgets/EmptyState";

type Tab = "strings" | "report" | "exchange";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "strings", label: "Strings" },
  { id: "report", label: "Report" },
  { id: "exchange", label: "Exchange" },
];

/** Bumped once Svelte's parser has loaded (the unkeyed-text list reads components through it). */
const parserReady = signal(0);

export function LocalisationPanel() {
  docVersion.value;
  const project = currentProject.value;
  const tab = usePanelState<Tab>("tab", "strings");
  const query = usePanelState<StringsQuery>("query", ALL_STRINGS);
  const fit = usePanelState<FitResult | null>("fit", null);
  const fitting = usePanelState("fitting", false);
  const choice = usePanelState<ExportChoice>("export", { format: "xliff", tables: [], languages: [], onlyNeedsWork: false });
  const pending = usePanelState<{ preview: ImportPreview; names: string[] } | null>("import", null);
  useEffect(() => {
    if (!project) return;
    void refreshStudioLock(project);
    void readIgnored(project);
    const timer = setInterval(() => void refreshStudioLock(project), 5000);
    return () => clearInterval(timer);
  }, [project]);
  // A table opened from the Assets panel (double-click) becomes the Strings tab's table.
  const opened = openIn("localisation");
  useEffect(() => {
    if (opened && stringsPathKind(opened)?.kind === "table") {
      query.value = { ...query.peek(), table: opened };
      tab.value = "strings";
    }
  }, [opened]);
  if (!project) return <Panel><EmptyState compact title="No project open" /></Panel>;

  const languages = languagesOf(project);
  const data: ExchangeProject = exchangeProjectOf(languages, stringsFiles(project));
  const accessOf = tableAccessOf(project);
  const writable = (table: string) => accessOf(table).editable;
  const named = (code: string) => ({ code, name: languageOf(languages, code)?.name ?? code, direction: languageOf(languages, code)?.direction ?? ("ltr" as const) });
  const targets = languages.list.map((l) => l.code).filter((c) => c !== languages.reference);

  const write = stringsWrites(project, accessOf);
  const apply = () => {
    const p = pending.value;
    if (!p) return;
    applyImport(project, data, p.preview, writable);
    pending.value = null;
  };
  const runFit = async () => {
    fitting.value = true;
    const result = await checkTextFit(project, data);
    if (result) fit.value = result;
    fitting.value = false;
  };

  const selectedTable = query.value.table;
  const rows = stringRows(data);
  const gathered = tab.value === "report" ? gatherKeys({ files: gatherFiles(project), languages }) : null;
  parserReady.value;
  if (gathered && !svelteParserLoaded()) void loadSvelteParser().then(() => parserReady.value++, () => {});
  const unkeyed = gathered && svelteParserLoaded() ? unkeyedTextOf(project.files) : [];

  return (
    <Panel class="localisation">
      <div class="loc-root" tabIndex={-1} data-asset-document={selectedTable ?? data.tables[0]?.path}>
        <div class="loc-tabs" role="tablist" aria-label="Localisation views">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`loc-tab-${t.id}`}
              aria-selected={tab.value === t.id}
              tabIndex={tab.value === t.id ? 0 : -1}
              onClick={() => (tab.value = t.id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (!step) return;
                e.preventDefault();
                tab.value = TABS[(TABS.findIndex((x) => x.id === tab.value) + step + TABS.length) % TABS.length].id;
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div class="loc-tabpanel" role="tabpanel" aria-labelledby={`loc-tab-${tab.value}`}>
          {tab.value === "strings" && (
            <StringsView
              tables={data.tables.map((t) => {
                const a = accessOf(t.path);
                return { path: t.path, keys: t.table.strings.length, readOnly: a.editable ? null : a.reason, editInStudio: !a.editable && a.editInStudio };
              })}
              reference={named(languages.reference)}
              languages={targets.map(named)}
              rows={filterRows(rows, query.value)}
              total={rows.length}
              query={query.value}
              onQuery={(q) => (query.value = q)}
              onAddKey={(t, k) => write.table(t, `add ${k}`, addKey(data, t, k))}
              onRenameKey={(t, k, n) => write.keyChange(t, `rename ${k}`, renameKey(data, t, k, n))}
              onDuplicateKey={(t, k) => write.table(t, `duplicate ${k}`, duplicateKey(data, t, k))}
              onDeleteKey={(t, k) => write.keyChange(t, `delete ${k}`, deleteKey(data, t, k))}
              onReferenceText={(t, k, v) => write.table(t, `edit ${k}`, setReferenceText(data, t, k, v))}
              onNotes={(t, k, v) => write.table(t, `edit ${k}'s notes`, setNotes(data, t, k, v))}
              onMaxLength={(t, k, v) => write.table(t, `set ${k}'s length limit`, v !== null && !Number.isFinite(v) ? { refused: "a length limit is a number" } : setMaxLength(data, t, k, v))}
              onTranslation={(t, k, c, v) => write.translation(t, `translate ${k} (${c})`, setTranslation(data, t, k, c, v))}
              onReviewed={(t, k, c, on) => write.translation(t, `${on ? "mark" : "unmark"} ${k} (${c}) reviewed`, setReviewed(data, t, k, c, on))}
              onCreateTable={project.canSave ? () => void import("../../assetKindHost").then((m) => m.kindCreators().find((k) => k.kind === STRINGS_KIND)?.create("")) : undefined}
              onEditInStudio={(t) => void import("../../studioLaunch").then((m) => m.openAudioStudio(m.studioRequest(project, { asset: t })))}
            />
          )}
          {tab.value === "report" && gathered && (
            <ReportView
              report={localisationReport(gathered, { unkeyed, ignore: ignoredText.value, fit: fit.value })}
              fitting={fitting.value}
              fitted={fit.value !== null}
              onRunFit={() => void runFit()}
              onOpen={openReportRow}
              onDismiss={(id) => void dismissText(project, id)}
            />
          )}
          {tab.value === "exchange" && (
            <ExchangeView
              tables={data.tables.map((t) => t.path)}
              languages={targets.map(named)}
              choice={choice.value}
              onChoice={(c) => (choice.value = c)}
              onExport={() => downloadExport(data, choice.value, project.name)}
              preview={pending.value?.preview ?? null}
              importing={pending.value?.names ?? []}
              blocked={pending.value ? [...new Set(pending.value.preview.changes.map((c) => c.table).filter((t) => !writable(t)))] : []}
              onPickFiles={(files) => (pending.value = { preview: importPreviewOf(data, files), names: files.map((f) => f.name) })}
              onApply={apply}
              onCancel={() => (pending.value = null)}
              canImport={project.canSave}
            />
          )}
        </div>
      </div>
    </Panel>
  );
}
