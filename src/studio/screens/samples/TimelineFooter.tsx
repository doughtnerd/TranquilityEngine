// Under the Sample panel's lanes (spec §4.1.6, ADR 0530): the zoom group with the range scrollbar, the readout strip
// (Play, the region and next marker at the playhead, the level) and the warnings with their fixes. A view.
import type { ComponentChildren } from "preact";
import type { SampleEdits } from "../../../engine/audio/sample/types";
import { Icon } from "../../components/Icon";
import { RangeBar } from "./RangeBar";
import * as act from "./sampleActions";
import { updateLoop, type SampleEdit } from "./sampleEditing";
import { SampleIcon, type SampleIconName } from "./sampleIcons";
import { select, viewSpan } from "./samplesState";
import { fitToSource, nextMarker, regionAt, trimHoldingMarkers, type sampleWarnings, type SampleSelection } from "./sampleView";

type Span = { readonly start: number; readonly end: number };

/** The zoom buttons, the zoom percentage and the range scrollbar. */
export function ZoomBar(props: { view: Span; length: number; selection: SampleSelection; rangeLabel: string }) {
  const { view, length: len, selection: sel } = props;
  const whole = view.start <= 0 && view.end >= len;
  return (
    <div class="smp-zoombar">
      <div class="smp-zoomgroup" role="group" aria-label="Zoom">
        <button type="button" class="smp-ibtn" aria-label="Zoom out" title="Zoom out (−) · Shift + wheel or a sideways swipe scrolls" disabled={whole} onClick={() => act.zoom(1 / 1.5)}><Icon name="zoomOut" size={14} /></button>
        <button type="button" class="smp-ibtn" aria-label="Zoom in" title="Zoom in at the playhead (=) · Ctrl/⌘ + wheel or pinch zooms at the pointer" onClick={() => act.zoom(1.5)}><Icon name="zoomIn" size={14} /></button>
        <button type="button" class="smp-ibtn" aria-label="Zoom to selection" title={`Zoom to ${sel.kind === "sample" ? "the trim" : `the ${sel.kind}`} (Z)`} onClick={act.zoomToSelection}><SampleIcon name="zoomSelection" size={13} /></button>
        <button type="button" class="smp-ibtn" aria-label="Fit the whole sample" title="Fit the whole sample (0) · or double-click the scrollbar" disabled={whole} onClick={act.zoomFit}><Icon name="fit" size={14} /></button>
        <span class="smp-muted smp-zoom-pct" title="Zoom">{Math.round((len / (view.end - view.start)) * 100)}%</span>
      </div>
      <RangeBar view={view} length={len} label={props.rangeLabel} onView={(nv) => (viewSpan.value = nv)} />
    </div>
  );
}

const readItem = (icon: SampleIconName, name: string, value: ComponentChildren) => (
  <span class="smp-rdi" title={name}>
    <SampleIcon name={icon} size={14} />
    <span class="smp-vh">{name}</span>
    {value}
  </span>
);

/** The readout strip: what plays, the region and next marker at the playhead (whatever is selected: they say so, V4), the level. */
export function Readout(props: { edits: SampleEdits; length: number; playhead: number; play: string; level: string }) {
  const { edits: e, length, playhead } = props;
  return (
    <div class="smp-readout" aria-live="off">
      {readItem("play", "Play", props.play)}
      {readItem("region", "Region at the playhead", `Playhead ${regionAt(e, length, playhead)}`)}
      {readItem("level", "Level", props.level)}
      {e.markers.length > 0 && readItem("nextMarker", "Next marker after the playhead", `Next: ${nextMarker(e, playhead)?.name ?? "none"}`)}
    </div>
  );
}

/** The warnings, each with its fixes. */
export function Warnings(props: { edits: SampleEdits; length: number; warnings: ReturnType<typeof sampleWarnings>; commit(r: SampleEdit): void }) {
  const { edits: e, length, warnings, commit } = props;
  if (warnings.length === 0) return null;
  return (
    <div class="smp-warnings" role="region" aria-label="Warnings">
      {warnings.map((w) => {
        const [title, ...rest] = w.text.split(" · ");
        return (
          <div key={w.id} class="smp-warnb" role="status">
            <div class="smp-warnb-text">
              <span class="smp-warning" aria-hidden="true">⚠</span>
              <b>{title}</b>
              <span class="smp-muted smp-ellipsis">{rest.join(" · ")}</span>
            </div>
            <div class="smp-warnb-acts">
              {w.actions.includes("select") && w.select && <button type="button" class="smp-sm2" title="Select it" onClick={() => select(w.select!)}>Select</button>}
              {w.actions.includes("extendTrim") && <button type="button" class="smp-sm2" title="Move the trim so these play" onClick={() => commit({ next: { ...e, trim: trimHoldingMarkers(e, length) }, label: "Trim" })}>Extend trim</button>}
              {w.actions.includes("deleteOutside") && <button type="button" class="smp-sm2" title="Delete the markers outside the trim" onClick={() => commit({ next: { ...e, markers: e.markers.filter((m) => !w.ids?.includes(m.id)) }, label: `Delete ${w.ids?.length} markers` })}>Delete</button>}
              {w.actions.includes("crossfade50") && w.select?.kind === "loop" && <button type="button" class="smp-sm2" title="Lengthen this loop's crossfade" onClick={() => commit(updateLoop(e, (w.select as { id: string }).id, { crossfadeMs: 50 }))}>Crossfade 50 ms</button>}
              {w.actions.includes("fit") && <button type="button" class="smp-sm2" title="Pull the edits inside the source" onClick={() => commit({ next: fitToSource(e, length), label: "Fit edits to the source" })}>Fit to source</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
