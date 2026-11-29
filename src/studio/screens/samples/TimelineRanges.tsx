// The Sample panel's reserved rows (spec §4.1.5, ADR 0350, ADR 0530): the loop row (Pickup / Loop N / Link / Tail; a
// loop's ends dragged, its body slid) and the trim row. Views over the lane context (`timelineLane.ts`); a drag's edit is
// `timelineGestures.ts`'s.
import type { SampleLoop } from "../../../engine/audio/sample/types";
import { drag, edgePx, timeAt } from "./laneInput";
import * as act from "./sampleActions";
import { isHold, loopName, moveLoop, removeLoop, resetTrim, setTrim } from "./sampleEditing";
import { SampleIcon, type SampleIconName } from "./sampleIcons";
import { loopLabel, loopRegions, noteLine, rangeLook, type SampleSelection } from "./sampleView";
import type { LaneContext } from "./timelineLane";
import { loopDrag, partAt, trimDrag, type DragPart } from "./timelineGestures";

const ACTIVE_ICON: Record<SampleLoop["active"], SampleIconName> = { always: "endless", held: "held", parameter: "parameter" };
const point = (ev: MouseEvent) => ({ x: ev.clientX, y: ev.clientY });
const TIPS: Record<string, string> = {
  pickup: "Pickup · plays once before the first loop · starts at trim start, ends at the first loop start · double-click to add a loop here",
  link: "Link · plays once between two loops · double-click to add a loop here",
  tail: "Tail · plays once after the last loop · ends at trim end · double-click to add a loop here",
};

/** A loop's tip: how it is active, its direction, its repeats, where it came from, and how to drag it. */
const loopTip = (name: string, l: SampleLoop): string =>
  `${name} · ${{ always: "always", held: "while held", parameter: "by a parameter" }[l.active]} · ${{ forward: "forward", pingPong: "ping-pong", backward: "backward" }[l.direction]} · ${l.count ? `${l.count}×` : "repeats while active"}${l.file ? " · from the WAV file" : ""} · drag the ends or slide the body`;

export function LoopRow(props: { lane: LaneContext }) {
  const { lane } = props;
  const { edits: e, length, view, readOnly: ro, x, v, timeText } = lane;
  const isSel = (s: SampleSelection) => JSON.stringify(s) === JSON.stringify(lane.selection);
  return (
    <div class="smp-mrow" aria-label="Loops" onDblClick={(ev) => {
      if (e.loops.length || ro || (ev.target as HTMLElement).closest(".smp-mr")) return;
      act.addLoopHere(lane.toSrc(timeAt(ev, ev.currentTarget as HTMLElement, view)));
    }}>
      {loopRegions(e, length).map((r) => {
        const rx = x(r.start);
        const hold = r.kind === "loop" && r.loop && isHold(r.loop);
        const rw = hold ? 2 : Math.max(6, x(r.end) - rx);
        const on = isSel(r.selection);
        const fixed = r.kind !== "loop";
        const name = r.kind === "loop" && r.loop ? loopName(e, r.loop.id) : r.label;
        const label = r.kind === "loop" && r.loop ? loopLabel(e, r.loop) : r.label;
        const tip = r.loop ? loopTip(name, r.loop) : (TIPS[r.kind] ?? "");
        const grab = (ev: PointerEvent, part: DragPart) => {
          lane.select(r.selection);
          if (r.kind !== "loop" || !r.loop || ro) return;
          const l = r.loop;
          const g = lane.laneTime(ev) - v(l.start);
          drag(ev, lane.lane(), view, (vt) => {
            const res = loopDrag(lane.now(), l.id, part, part === "body" ? lane.toSrc(vt - g) : lane.toSrc(vt, true), length);
            if (res) lane.commit(res, true);
          });
        };
        const colour = r.kind === "pickup" || r.kind === "tail" ? rangeLook(e, r.kind) : null;
        const mc = colour ? colour.css : `var(${r.kind === "link" ? "--range-pickup" : r.token})`;
        return (
          <div
            key={`${r.kind}${r.start}`}
            class={`smp-mr smp-rg ${r.kind}${fixed ? " ro" : ""}${on ? " on" : ""}${hold ? " z" : ""}`}
            style={{ left: `${rx}px`, width: `${rw}px`, top: "2px", "--mc": mc }}
            role="button"
            tabIndex={0}
            aria-pressed={on}
            aria-label={`${name} ${timeText(r.start)} to ${timeText(r.end)}`}
            title={`${tip}\n${timeText(r.start)} – ${timeText(r.end)}${noteLine(colour?.note)}`}
            onPointerDown={(ev) => grab(ev, "body")}
            onFocus={() => !on && lane.select(r.selection)}
            onKeyDown={(ev) => {
              if (r.kind === "loop" && r.loop) {
                const l = r.loop;
                lane.keys(ev, {
                  at: l.start,
                  end: l.end,
                  move: (a, b) => lane.commit(moveLoop(lane.now(), l.id, a, b ?? l.end, length)),
                  remove: () => (lane.commit(removeLoop(e, l.id)), lane.select({ kind: "sample" })),
                  menu: (at) => lane.loopMenu(l, at),
                });
              } else if (ev.key === "Enter") {
                act.movePlayhead(r.start);
                ev.preventDefault();
              } else if ((ev.key === "F10" && ev.shiftKey) || ev.key === "ContextMenu") {
                const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                lane.reservedMenu(r.selection, { x: b.left, y: b.bottom + 2 });
                ev.preventDefault();
              }
            }}
            onDblClick={(ev) => {
              if (r.kind === "loop") return;
              act.addLoopHere(lane.toSrc(lane.laneTime(ev)));
            }}
            onContextMenu={(ev) => {
              ev.preventDefault();
              if (r.loop) lane.loopMenu(r.loop, point(ev));
              else lane.reservedMenu(r.selection, point(ev));
            }}
          >
            {!fixed && !hold && <span class="smp-cp live" aria-hidden="true" onPointerDown={(ev) => grab(ev, "start")} />}
            {hold && r.loop ? (
              <span class="smp-hold-icon" aria-hidden="true"><SampleIcon name={ACTIVE_ICON[r.loop.active]} size={11} /></span>
            ) : (
              <span class="smp-mt">
                {r.loop && <SampleIcon name={ACTIVE_ICON[r.loop.active]} size={11} />}
                {label}
              </span>
            )}
            {!fixed && !hold && <span class="smp-cp live" aria-hidden="true" onPointerDown={(ev) => grab(ev, "end")} />}
          </div>
        );
      })}
      {e.loops.length === 0 && <span class="smp-row-hint">No loops (optional) · double-click to add one</span>}
    </div>
  );
}

export function TrimRow(props: { lane: LaneContext }) {
  const { lane } = props;
  const { edits: e, length, view, readOnly: ro, x, v, timeText } = lane;
  const [ta, tb] = lane.trim;
  const on = lane.selection.kind === "trim";
  const look = rangeLook(e, "trim");
  return (
    <div class="smp-mrow" aria-label="Trim">
      <div
        class={`smp-mr smp-rg trim${on ? " on" : ""}`}
        style={{ left: `${x(ta)}px`, width: `${Math.max(14, x(tb) - x(ta))}px`, top: "2px", "--mc": look.css }}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        aria-label={`Trim ${timeText(ta)} to ${timeText(tb)}`}
        title={`Trim: audio outside never plays · drag the ends to trim, the body to slide · double-click to reset to the full file\n${timeText(ta)} – ${timeText(tb)}${noteLine(look.note)}`}
        onDblClick={() => lane.commit(resetTrim(e))}
        onFocus={() => !on && lane.select({ kind: "trim" })}
        onContextMenu={(ev) => (ev.preventDefault(), lane.reservedMenu({ kind: "trim" }, point(ev)))}
        onKeyDown={(ev) =>
          lane.keys(ev, {
            at: ta,
            end: tb,
            move: (a, b) => lane.commit(setTrim(lane.now(), a, b ?? tb, length)),
            remove: () => lane.commit(resetTrim(e)),
            menu: (at) => lane.reservedMenu({ kind: "trim" }, at),
          })
        }
        onPointerDown={(ev) => {
          lane.select({ kind: "trim" });
          if (ro) return;
          const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          const part = partAt(ev.clientX - box.left, box.width, edgePx(ev, 8));
          const g = lane.laneTime(ev) - v(ta);
          drag(ev, lane.lane(), view, (vt) => lane.commit(trimDrag(lane.now(), part, part === "body" ? lane.toSrc(vt - g) : lane.toSrc(vt, true), length), true));
        }}
      >
        <span class="smp-cp live" aria-hidden="true" />
        <span class="smp-mt">{e.loops.length === 0 ? `Plays · ${lane.lengthText(v(tb) - v(ta))}` : "Trim"}</span>
        <span class="smp-cp live" aria-hidden="true" />
      </div>
    </div>
  );
}
