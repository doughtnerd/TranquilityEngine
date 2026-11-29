// The Sequence view's Markers and Loops rows above the ruler (ADR 0343, 0517; proto A2): marker flags (with the tails
// after the last Exit marker and of looping clips, and a marker's rename field) and the sequence's loops and hold
// points with their caps. Views over props; the gestures are the view's.
import type { SequenceSettings } from "../../../../engine/audio/playlist/types";
import { markerFlagStyle, markerTitle } from "./markerLook";
import { activeIcon, SeqIcon } from "./sequenceIcons";
import { sequenceTails } from "./sequenceModel";
import type { SeqSelection } from "./sequenceSelection";
import { keyboardMenu } from "./TimelineClip";
import { activeText, loopName } from "./timelineOverlays";

interface RowProps {
  readonly s: SequenceSettings;
  readonly sel: SeqSelection;
  readonly writable: boolean;
  toPx(t: number): number;
  /** Whether the span from `a` to `b` is in view. */
  visible(a: number, b: number): boolean;
  fmt(t: number): string;
}

export interface MarkersRowProps extends RowProps {
  readonly length: number;
  /** The marker whose name is being edited. */
  readonly renaming: string | null;
  onAdd(e: MouseEvent): void;
  onPress(e: PointerEvent, id: string): void;
  onMenu(e: MouseEvent, id: string): void;
  onSelect(id: string): void;
  /** The rename field closed: the new name, or null when cancelled or unchanged. */
  onRenamed(id: string, name: string | null): void;
}

/** Enter or Space on a focused flag or loop selects it (Shift+F10 or the menu key opens its menu). */
const keySelect = (e: KeyboardEvent, menu: (e: MouseEvent) => void, select: () => void) =>
  e.target === e.currentTarget && !keyboardMenu(e, menu) && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), select());

export function MarkersRow(props: MarkersRowProps) {
  const { s, sel, toPx, visible } = props;
  return (
    <div class="sq-markers-row" title="Double-click to add a marker" onDblClick={(e) => props.writable && props.onAdd(e)}>
      {sequenceTails(s, props.length).map((t) => visible(t.from, t.to) && (
        <div key={`${t.kind}${t.loop ?? ""}`} class={`sq-tail ${t.kind}`} style={{ left: `${toPx(t.from)}px`, width: `${Math.max(2, toPx(t.to) - toPx(t.from))}px` }} aria-hidden="true"
          title={t.kind === "postExit" ? "Tail: after the last Exit marker, this rings on under the next section when a Switch hands over there" : "Loop tail: rings over the next pass at each wrap"} />
      ))}
      {s.markers.map((m) => {
        if (!visible(m.at, m.at)) return null;
        const kind = m.type ?? "note";
        return (
          <div key={m.id} class={`sq-marker ${kind}${m.note ? " has-note" : ""}${sel.marker === m.id ? " selected" : ""}`} style={{ left: `${toPx(m.at)}px`, ...markerFlagStyle(m) }} role="button" aria-label={`Marker ${m.name}`}
            title={markerTitle(m, props.fmt(m.at))}
            tabIndex={0} aria-pressed={sel.marker === m.id} onKeyDown={(e) => keySelect(e, (ev) => props.onMenu(ev, m.id), () => props.onSelect(m.id))}
            onPointerDown={(e) => props.onPress(e, m.id)} onDblClick={(e) => { e.stopPropagation(); props.onSelect(m.id); }} onContextMenu={(e) => { e.preventDefault(); props.onMenu(e, m.id); }}>
            {props.renaming === m.id ? (
              <input class="sq-marker-rename" aria-label="Marker name" value={m.name} ref={(el) => el?.focus()}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur(); if (e.key === "Escape") props.onRenamed(m.id, null); }}
                onBlur={(e) => { const v = (e.currentTarget as HTMLInputElement).value; props.onRenamed(m.id, v.trim() && v !== m.name ? v : null); }} />
            ) : (
              m.name
            )}
          </div>
        );
      })}
    </div>
  );
}

export interface LoopsRowProps extends RowProps {
  /** A press on the row itself (a drag there adds a loop). */
  onPressRow(e: PointerEvent): void;
  /** A double-click on the row (adds a hold point). */
  onAddHold(e: MouseEvent): void;
  onPress(e: PointerEvent, id: string, part: "body" | "start" | "end"): void;
  onMenu(e: MouseEvent, id: string): void;
  onSelect(id: string): void;
}

export function LoopsRow(props: LoopsRowProps) {
  const { s, sel, toPx, visible, fmt } = props;
  return (
    <div class="sq-loops-row" title="Drag to add a loop · double-click to add a hold point" onPointerDown={props.onPressRow} onDblClick={(e) => props.writable && props.onAddHold(e)}>
      {s.loops.map((l) => {
        if (!visible(l.start, l.end)) return null;
        const x = toPx(l.start), w = toPx(l.end) - x;
        const hold = l.start === l.end;
        const name = loopName(s, l.id);
        return (
          <div key={l.id} class={`sq-seq-loop${hold ? " hold" : ""}${sel.loop === l.id ? " selected" : ""} ${l.active}`} style={{ left: `${x}px`, width: `${hold ? 12 : Math.max(14, w)}px` }}
            role="button" aria-label={hold ? `${name} at ${l.start.toFixed(2)} s` : `${name} ${l.start.toFixed(2)}–${l.end.toFixed(2)} s`}
            title={hold ? `${name} · ${activeText(l)} · the playhead parks here while active` : `${name} · ${activeText(l)} · ${fmt(l.start)} – ${fmt(l.end)}`}
            tabIndex={0} aria-pressed={sel.loop === l.id} onKeyDown={(e) => keySelect(e, (m) => props.onMenu(m, l.id), () => props.onSelect(l.id))}
            onPointerDown={(e) => props.onPress(e, l.id, "body")} onDblClick={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); props.onMenu(e, l.id); }}>
            {!hold && <span class="sq-cap start" title="Drag to move the loop start" onPointerDown={(e) => props.onPress(e, l.id, "start")} />}
            <SeqIcon name={activeIcon(l.active)} size={12} class={`sq-lic${l.active === "parameter" && !l.binding ? " warn" : ""}`} />
            {!hold && <span class="sq-loop-text">{name}</span>}
            <span class="sq-cap end" title={hold ? "Drag to stretch into a loop" : "Drag to move the loop end"} onPointerDown={(e) => props.onPress(e, l.id, "end")} />
          </div>
        );
      })}
    </div>
  );
}
