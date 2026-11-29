// The Sequence Inspector on a sequence loop or hold point (proto A9; ADR 0538): Start and End (Make hold point beside it)
// and its behaviour card, with the exit shape and the ringing tail of a loop.
import type { SequenceLoop } from "../../../../engine/audio/playlist/types";
import { Checkbox } from "../../../components/Checkbox";
import { FadeShapeSelect } from "../../../components/FadeShapeSelect";
import { Icon } from "../../../components/Icon";
import { BehaviourFields, Fld, Header, Timecode, type InspectorKit } from "./inspectorKit";
import { makeHoldPoint, moveLoop, setLoopBehaviour, setLoopEdge, setLoopMusic } from "./loopMarkerEdits";
import { SeqIcon } from "./sequenceIcons";
import { loopName } from "./timelineOverlays";

export function LoopInspector({ kit, loop: l }: { readonly kit: InspectorKit; readonly loop: SequenceLoop }) {
  const { s, writable, runSeq } = kit;
  const hold = l.start === l.end;
  return (
    <div class="sq-inspector">
      <Header kind={hold ? "Hold point" : "Sequence loop"} title={loopName(s, l.id)} />
      <div class="sq-isec">
        <Fld label="Start"><Timecode kit={kit} label="Loop start" value={l.start} onValue={(v) => runSeq(hold ? "Move loop" : "Loop start", (q) => (hold ? moveLoop(q, l.id, v - l.start) : setLoopEdge(q, l.id, "start", v)))} /></Fld>
        <Fld label="End">
          <Timecode kit={kit} label="Loop end" value={l.end} onValue={(v) => runSeq("Loop end", (q) => setLoopEdge(q, l.id, "end", v))} />
          <button type="button" class="sq-ib" aria-label="Make hold point" title={hold ? "Already a hold point (drag its right cap to stretch it into a loop)" : "Make hold point (end = start)"} disabled={!writable || hold} onClick={() => runSeq("Make hold point", (q) => makeHoldPoint(q, l.id))}><SeqIcon name="addHold" size={13} /></button>
        </Fld>
        <div class="sq-lpb">
          <BehaviourFields kit={kit} b={l} hold={hold} set={(label, patch) => runSeq(label, (q) => setLoopBehaviour(q, l.id, patch))} />
          {!hold && l.exit === "crossfade" && l.active !== "always" && (
            <Fld label="Exit shape" title="The shape of the exit crossfade (both sides)">
              <FadeShapeSelect label="Loop exit shape" out value={l.exitShape ?? "equalPower"} disabled={!writable} onValue={(v) => runSeq("Loop exit shape", (q) => setLoopMusic(q, l.id, { exitShape: v }))} />
            </Fld>
          )}
          {!hold && (
            <Fld label="Tail" title="At each wrap, the audio from the loop's end to the next Exit marker after it rings on over the next pass">
              <Checkbox checked={!!l.tail} label="Ring the tail" disabled={!writable} onChange={() => runSeq(l.tail ? "Loop tail off" : "Loop tail on", (q) => setLoopMusic(q, l.id, { tail: !l.tail }))} />
              {l.tail && !s.markers.some((m) => m.type === "exit" && m.at > l.end + 1e-9) && <span class="sq-warn-icon" title="No Exit marker after the loop's end: add one where the tail ends"><Icon name="warning" size={14} label="No Exit marker after the loop's end" /></span>}
            </Fld>
          )}
        </div>
      </div>
    </div>
  );
}
