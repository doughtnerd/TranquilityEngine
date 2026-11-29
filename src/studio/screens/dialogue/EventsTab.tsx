// The Dialogue screen's Events tab (ADR 0355 §7, 0530): the events list, the selected event's path table and test bench,
// and coverage. A view: it renders the screen and calls `eventActions.ts`.
import { keyIndex, findLine, textThrough } from "./dialogueData";
import { dialogueDocs } from "./dialogueProject";
import type { DialogueScreen } from "./dialogueScreen";
import { benchMemory, benchSeed, benchValues, eventSearch, rollBars } from "./dialogueState";
import {
  addEventTo, benchContext, benchView, coverageOf, deleteEventOf, duplicateEventOf, editEvents, eventContext, exportCoverage, recordedIn, renameEventEverywhere, rollBench, say,
  selectedEventRef, selectEvent, setBenchValue,
} from "./eventActions";
import { CoverageView } from "./events/CoverageView";
import {
  addPath, applyArgumentChange, changeArgument, eventList, pathLints, removePath, setEventSettings, setPathEntry, setPathLines, setPathNumbers,
} from "./events/eventsModel";
import { EventsView } from "./events/EventsView";
import { PathTableView } from "./events/PathTableView";
import { EMPTY_MEMORY } from "./events/testBench";
import { TestBenchView } from "./events/TestBenchView";

export function EventsTab(s: DialogueScreen) {
  const docs = dialogueDocs(s.project);
  const ctx = eventContext(s.audio);
  const sel = selectedEventRef(docs);
  const lineKeys = [...keyIndex(s.data).keys.keys()];
  const now = performance.now() / 1000;
  const benchCtx = sel ? benchContext(s, sel, now) : null;
  const view = sel && benchCtx ? benchView(sel, benchCtx) : null;
  const picked = view && "key" in view.result ? findLine(s.data, view.result.key) : null;
  const coverage = coverageOf(s, docs);
  const edit = sel ? (label: string, change: Parameters<typeof editEvents>[3]) => editEvents(s, sel.path, label, change) : null;
  const name = sel?.event.name ?? "";
  return (
    <div data-asset-document={sel?.path ?? docs[0]?.path}>
      <EventsView
        events={eventList(docs, eventSearch.value)}
        files={docs.map((d) => d.path)}
        selected={sel}
        search={eventSearch.value}
        readOnly={s.readOnly}
        onSearch={(q) => (eventSearch.value = q)}
        onSelect={selectEvent}
        onAdd={(file) => addEventTo(s, file)}
        onDuplicate={(r) => duplicateEventOf(s, r)}
        onRename={(r, to) => renameEventEverywhere(s, r, to)}
        onDelete={(r) => deleteEventOf(s, r)}
        onSettings={(r, patch, label) => editEvents(s, r.path, `${label} · ${r.event.name}`, (a) => setEventSettings(a, r.event.name, patch))}
      >
        {sel && view && benchCtx && edit && (
          <>
            <PathTableView
              event={sel.event}
              ctx={ctx}
              parameters={s.audio.parameters.filter((p) => "labels" in p).map((p) => p.name)}
              lints={pathLints(sel.event, ctx, new Set(lineKeys))}
              bench={view.rows}
              lineKeys={lineKeys}
              recorded={(k) => recordedIn(s.data, k, s.preview)}
              preview={s.preview}
              readOnly={s.readOnly}
              impactOf={(change) => { const r = changeArgument(sel.event, change, ctx); return "refused" in r ? r : { next: { impact: r.next.impact } }; }}
              onArgument={(change, label) => edit(`${label} · ${name}`, (a) => applyArgumentChange(a, name, change, ctx))}
              onEntry={(i, arg, v) => edit("Edit path", (a) => setPathEntry(a, name, i, arg, v))}
              onLines={(i, lines) => edit("Path lines", (a) => setPathLines(a, name, i, lines))}
              onNumbers={(i, patch) => edit(patch.probability !== undefined ? "Path probability" : "Path weight", (a) => setPathNumbers(a, name, i, patch))}
              onAddPath={() => edit("Add path", (a) => addPath(a, name))}
              onRemovePath={(i) => edit("Remove path", (a) => removePath(a, name, i))}
            />
            <TestBenchView
              event={sel.event}
              ctx={ctx}
              values={benchValues.value}
              seed={benchSeed.value}
              view={view}
              subtitle={picked ? textThrough(s.data, picked, s.preview)?.text ?? null : null}
              preview={s.preview}
              bars={rollBars.value}
              memory={Object.values(benchMemory.value.history).flat()}
              onValue={setBenchValue}
              onSeed={(seed) => (benchSeed.value = seed)}
              onSay={() => say(s, sel, view, now)}
              onRoll={() => rollBench(sel, benchCtx)}
              onResetMemory={() => (benchMemory.value = EMPTY_MEMORY)}
            />
          </>
        )}
      </EventsView>
      <CoverageView events={coverage.coverage} unusedLines={coverage.unused} unnamedEvents={coverage.unnamed} onExport={() => exportCoverage(s, coverage)} />
    </div>
  );
}
