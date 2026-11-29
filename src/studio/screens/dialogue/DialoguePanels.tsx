// The Dialogue screen's panels (ADR 0354 §9, 0530): the fixed panel with its tabs (Lines, Languages, Report, Events) and
// the Line inspector. Views: they render the screen (`dialogueScreen.ts`) and call the actions.
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { subtitleKeyOf } from "../../../engine/audio/localisation/lines/format";
import { AUDIO_PROJECT_FILE } from "../../../engine/audio/project/types";
import { fallbackChain } from "../../../engine/localisation/languages";
import { openRoute } from "../../shell/studioServices";
import { audition, stopAudition } from "./dialogueAudition";
import { findLine } from "./dialogueData";
import { dialogueScreen } from "./dialogueScreen";
import { auditioning, dialogueTab, selectedLine, type DialogueTab } from "./dialogueState";
import { EventsTab } from "./EventsTab";
import { inspectorLanguages } from "./inspectorModel";
import { LanguagesTab } from "./LanguagesTab";
import { editLineSetting, writeText } from "./lineActions";
import { LineInspectorView } from "./LineInspectorView";
import { LinesTab } from "./LinesTab";
import { setCooldown, setNotes, setOnce, setSubtitled, setTags } from "./linesModel";
import { ReportTab } from "./ReportTab";

function noProject() {
  return <Panel bodyClass="studio-panel-body"><EmptyState compact title="No project" body="Open a project to see its voice-over lines." /></Panel>;
}

const TABS: { id: DialogueTab; label: string }[] = [
  { id: "lines", label: "Lines" },
  { id: "languages", label: "Languages" },
  { id: "report", label: "Report" },
  { id: "events", label: "Events" },
];

export function MainPanel() {
  const s = dialogueScreen();
  if (!s) return noProject();
  const tab = dialogueTab.value;
  const move = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]!.id;
    dialogueTab.value = next;
    // The focus follows the selected tab (roving tabindex).
    queueMicrotask(() => document.getElementById(`dl-tab-${next}`)?.focus());
  };
  const sel = findLine(s.data, selectedLine.value ?? "");
  // The document Ctrl+Z acts on: the selected line's table on the Lines tab.
  const docPath = tab === "lines" ? sel?.doc.path ?? s.data.tables[0]?.path : tab === "languages" ? AUDIO_PROJECT_FILE : undefined;
  return (
    <Panel bodyClass="studio-panel-body dl-main">
      <div class="dl-doc" data-asset-document={docPath}>
        <div class="dl-tabs" role="tablist" aria-label="Dialogue views" onKeyDown={move}>
          {TABS.map((t) => (
            <button key={t.id} role="tab" id={`dl-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="dl-tabpanel" tabIndex={tab === t.id ? 0 : -1} class={tab === t.id ? "on" : undefined} onClick={() => (dialogueTab.value = t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div id="dl-tabpanel" role="tabpanel" aria-labelledby={`dl-tab-${tab}`} class="dl-tabpanel">
          {tab === "lines" ? LinesTab(s) : tab === "languages" ? LanguagesTab(s) : tab === "report" ? ReportTab(s) : EventsTab(s)}
        </div>
      </div>
    </Panel>
  );
}

export function InspectorPanel() {
  const s = dialogueScreen();
  if (!s) return noProject();
  const ref = findLine(s.data, selectedLine.value ?? "");
  const playing = auditioning.value;
  const key = ref?.line.key ?? "";
  return (
    <Panel class="dl-inspector-panel" bodyClass="smp-insp-body">
      <div class="dl-doc" data-asset-document={ref?.doc.path}>
        <LineInspectorView
          line={ref?.line ?? null}
          table={ref?.doc.path ?? null}
          languages={ref ? inspectorLanguages(s.data, ref) : []}
          preview={s.preview}
          auditioning={playing && ref && playing.key === key && playing.handle.playing ? playing.code : null}
          readOnly={s.readOnly}
          onAudition={(code) => ref && audition(s, key, code)}
          onStop={stopAudition}
          onOpenFile={(path) => openRoute({ screen: "samples", asset: path })}
          onText={(code, text) => ref && writeText(s, key, code, text)}
          onNotes={(notes) => ref && editLineSetting(s, key, "Notes", (t) => setNotes(t, key, notes))}
          onTags={(tags) => ref && editLineSetting(s, key, "Tags", (t) => setTags(t, key, tags))}
          onCooldown={(v) => ref && editLineSetting(s, key, "Cooldown", (t) => setCooldown(t, key, v))}
          onOnce={(v) => ref && editLineSetting(s, key, v ? "Once" : "Not once", (t) => setOnce(t, key, v))}
          onSubtitled={(v) => ref && editLineSetting(s, key, v ? "Subtitled" : "Never subtitled", (t) => setSubtitled(t, key, v))}
        />
        {ref && subtitleKeyOf(ref.line) !== null && <p class="dl-note" style={{ padding: "0 8px" }}>Chain for {s.preview}: {fallbackChain(s.data.languages, s.preview).join(" → ")}</p>}
      </div>
    </Panel>
  );
}
