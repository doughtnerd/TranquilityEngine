// The Sample panel's Markers area (spec §4.1.5, ADR 0530): flag-shaped points and capped ranges packed into rows (more
// than three scroll), each dragged, keyed and right-clicked; the ghost "Marker N" on hover and a double-click to add one.
// A view over the lane context (`timelineLane.ts`); a drag's edit is `timelineGestures.ts`'s.
import { useState } from "preact/hooks";
import { addMarker, deleteMarker, hasFixedName, MARKER_TYPE_NAMES, moveMarker, nextMarkerName } from "./sampleEditing";
import { fileOrigin } from "./sampleFile";
import { markerColour } from "./sampleView";
import { drag, timeAt } from "./laneInput";
import type { LaneContext } from "./timelineLane";
import { markerDrag, type DragPart } from "./timelineGestures";

/** A marker row's height, px (the prototype's `.mrow`). */
export const ROW_PX = 20;

const point = (ev: MouseEvent) => ({ x: ev.clientX, y: ev.clientY });

export function MarkerArea(props: { lane: LaneContext; rows: ReadonlyMap<string, number>; rowCount: number; hiddenRows: number; height: number; onScroll(top: number): void }) {
  const { lane, rows, rowCount, hiddenRows } = props;
  const { edits: e, length, view, width, readOnly: ro, selection: sel, x, v, timeText } = lane;
  const [ghost, setGhost] = useState<{ x: number; row: number } | null>(null);
  const [ta, tb] = lane.trim;

  const markerEls = e.markers.map((m) => {
    const mx = x(m.at);
    if (mx < -200 || mx > width + 10) return null;
    const outside = m.at < ta || m.at > tb;
    const on = sel.kind === "marker" && sel.id === m.id;
    const range = m.end !== undefined;
    const label = `${m.type === "cue" ? "↯ " : ""}${hasFixedName(m.type) ? MARKER_TYPE_NAMES[m.type] : m.name}`;
    const startDrag = (ev: PointerEvent, part: DragPart) => {
      lane.select({ kind: "marker", id: m.id });
      if (ro) return;
      const offset = lane.laneTime(ev) - v(part === "end" ? m.end! : m.at);
      drag(ev, lane.lane(), view, (vt, done) => {
        if (done) return;
        const r = markerDrag(lane.now(), m.id, part, lane.toSrc(vt - offset), length);
        if (r) lane.commit(r, true);
      });
    };
    const keys = (ev: KeyboardEvent) =>
      lane.keys(ev, {
        at: m.at,
        end: m.end,
        move: (at, end) => lane.commit(moveMarker(lane.now(), m.id, at, length, end)),
        remove: () => (lane.commit(deleteMarker(e, m.id)), lane.select({ kind: "sample" })),
        menu: (at) => lane.markerMenu(m, at),
        rename: hasFixedName(m.type) ? undefined : (at) => lane.renameMarker(m, at),
      });
    const tip = `${MARKER_TYPE_NAMES[m.type]} · ${m.name} · ${timeText(m.at)}${range ? ` – ${timeText(m.end!)}` : ""}${m.note ? `\n${m.note}` : ""}${m.file ? `\nFrom file · ${fileOrigin(m)}` : ""}${outside ? "\nOutside the trim · won't play" : ""}\nDrag to move · right-click for more`;
    const common = {
      key: m.id,
      role: "button" as const,
      tabIndex: 0,
      "aria-pressed": on,
      "aria-label": `${MARKER_TYPE_NAMES[m.type]} marker ${m.name} at ${timeText(m.at)}`,
      "aria-keyshortcuts": "ArrowLeft ArrowRight Enter Delete F2 Shift+F10",
      title: tip,
      onKeyDown: keys,
      onFocus: () => !on && lane.select({ kind: "marker", id: m.id }),
      onContextMenu: (ev: MouseEvent) => (ev.preventDefault(), lane.markerMenu(m, point(ev))),
      onDblClick: (ev: MouseEvent) => ev.stopPropagation(),
    };
    const style = { top: `${(rows.get(m.id) ?? 0) * ROW_PX + 2}px`, "--mc": markerColour(m) };
    if (range) {
      return (
        <div {...common} class={`smp-mr${on ? " on" : ""}${outside ? " oot" : ""}`} style={{ ...style, left: `${mx}px`, width: `${Math.max(14, x(m.end!) - mx)}px` }} onPointerDown={(ev) => startDrag(ev, "body")}>
          <span class="smp-cp" aria-hidden="true" onPointerDown={(ev) => startDrag(ev, "start")} />
          <span class="smp-mt">{m.file ? "▪ " : ""}{label}</span>
          <span class="smp-cp" aria-hidden="true" onPointerDown={(ev) => startDrag(ev, "end")} />
        </div>
      );
    }
    return (
      <div {...common} class={`smp-mp${on ? " on" : ""}${outside ? " oot" : ""}${m.file ? " ff" : ""}${m.type === "entry" ? " entry" : ""}`} style={{ ...style, left: `${mx}px` }} onPointerDown={(ev) => startDrag(ev, "body")}>
        {label}
      </div>
    );
  });

  const ghostTop = ghost ? `${Math.max(0, Math.min(ghost.row, rowCount - 1)) * ROW_PX + 2}px` : "0";
  return (
    <div
      class="smp-mscroll"
      style={{ height: `${props.height}px` }}
      title={hiddenRows > 0 ? `${hiddenRows} more marker row${hiddenRows === 1 ? "" : "s"} · scroll to see them` : undefined}
      onScroll={(ev) => props.onScroll((ev.currentTarget as HTMLElement).scrollTop)}
      onDblClick={(ev) => {
        if (ro || (ev.target as HTMLElement).closest(".smp-mp, .smp-mr")) return;
        const res = addMarker(e, lane.toSrc(timeAt(ev, ev.currentTarget as HTMLElement, view)), length);
        if (lane.commit(res) && "next" in res) lane.select({ kind: "marker", id: res.next.markers.find((m) => !e.markers.some((y) => y.id === m.id))!.id });
      }}
      onPointerMove={(ev) => {
        if ((ev.target as HTMLElement).closest(".smp-mp, .smp-mr")) return setGhost(null);
        const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
        setGhost({ x: ev.clientX - r.left, row: Math.floor((ev.clientY - r.top - 4 + (ev.currentTarget as HTMLElement).scrollTop) / ROW_PX) });
      }}
      onPointerLeave={() => setGhost(null)}
    >
      <div class="smp-markers-inner" style={{ height: `${rowCount * ROW_PX + 4}px` }}>
        {markerEls}
        {ghost && !ro && (
          <>
            <div class="smp-mg" style={{ left: `${ghost.x}px`, top: ghostTop }} aria-hidden="true">{nextMarkerName(e)}</div>
            <div class={`smp-mgt${ghost.x > width * 0.7 ? " flip" : ""}`} style={{ left: `${ghost.x}px`, top: ghostTop }} aria-hidden="true">Double-click to add a marker</div>
          </>
        )}
      </div>
    </div>
  );
}

