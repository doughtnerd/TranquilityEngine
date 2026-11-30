// The Profiler's Timeline panel (ADR 0348, 0557): the toolbar (the capture's title, the voice filter and grouping, the
// heatmap, the take link, the problem counts) over the timeline or the state it is in. Showing it starts what the screen
// does while it shows (`profilerShown.tsx`).
import { useEffect } from "preact/hooks";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { SegmentedControl } from "../../../editor/widgets/SegmentedControl";
import { HeatmapToggle, heatmapOn } from "../../components/heatmapToggle";
import { Icon } from "../../components/Icon";
import { durationText, NO_CAPTURES } from "./captureTree";
import { OpenInTake, ReplayOrigin } from "./ProfilerDetails";
import { busChains, captureTake, countsText } from "./profilerReaders";
import { openInTake, profilerStore } from "./profilerScreen";
import { showProfilerScreen } from "./profilerShown";
import { ProfilerTimeline } from "./ProfilerTimeline";
import type { GroupBy } from "./voiceModel";

const FILTERS = [
  { value: "all" as const, label: "All voices" },
  { value: "problems" as const, label: "Problems only", title: "Show only voice lanes with a stolen, blocked, missing or refused voice" },
];

const GROUPS = [
  { value: "bus" as const, label: "By bus" },
  { value: "clip" as const, label: "By sound" },
];

export function TimelinePanel() {
  useEffect(showProfilerScreen, []);
  const store = profilerStore();
  const s = store.state.value;
  const data = store.data.value;
  const take = captureTake(store);
  const toolbar = (
    <div class="pf-toolbar">
      {s.kind === "open" && (
        <span class="pf-title">
          <strong title={s.path ?? s.title}>{s.title}</strong>
          {data && <span class="pf-title-meta">{durationText(data.duration)}</span>}
        </span>
      )}
      <span class="pf-toolbar-gap" />
      <SegmentedControl<"all" | "problems"> size="small" look="fill" label="Voices shown" options={FILTERS} value={store.problemsOnly.value ? "problems" : "all"} onChange={(v) => (store.problemsOnly.value = v === "problems")} />
      <SegmentedControl<GroupBy> size="small" label="Group voices" options={GROUPS} value={store.groupBy.value} onChange={(v) => (store.groupBy.value = v)} />
      <HeatmapToggle class="pf-icon-btn" />
      {s.kind === "open" && s.replayOf ? <ReplayOrigin take={s.replayOf} onOpenTake={take ? openInTake : undefined} /> : take && <OpenInTake take={take} onOpen={openInTake} />}
      {data && <span class="pf-counts" role="status">{countsText(data.messages)}</span>}
    </div>
  );
  let body;
  if (s.kind === "none") body = <EmptyState title="No capture open" icon={<Icon name="profiler" size={28} />} body={<p>Open one from the Captures panel, or {NO_CAPTURES.charAt(0).toLowerCase() + NO_CAPTURES.slice(1)}</p>} />;
  else if (s.kind === "opening") body = <p class="pf-note" role="status">Opening {s.path}…</p>;
  else if (s.kind === "failed") body = <p class="pf-error" role="alert">Can't open {s.path}: {s.message}</p>;
  else if (!data || data.tracks.length === 0) body = <EmptyState compact title="Nothing to draw" body="This capture holds no voices, buses, loudness or STATUS samples." />;
  else
    body = (
      <ProfilerTimeline
        data={data}
        cursor={store.cursor.value}
        readouts={store.readouts.value}
        selected={store.selected.value}
        problemsOnly={store.problemsOnly.value}
        groupBy={store.groupBy.value}
        heatmap={heatmapOn.value}
        busChains={busChains()}
        viewKey={s.kind === "open" && s.origin === "file" ? s.path : null}
        onSeek={(t) => store.seekTo(t)}
        onSelect={(key) => store.select(key, true)}
      />
    );
  return (
    <Panel toolbar={toolbar} bodyClass="pf-panel-body">
      {body}
    </Panel>
  );
}
