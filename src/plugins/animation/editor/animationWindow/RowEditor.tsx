// The row editors (ADR 0373): one key of an event, marker, audio or activation track, edited under the dope sheet when
// it is the only key selected. Each change is one labelled undo step on the clip (`rowEditorsLogic.ts`'s refused-or-next
// edits, applied by the window); a refused change says why in the status bar and leaves the key as it was.
import type { AnimSource } from "../../../../engine/animation/animSource";
import { MARKER_KINDS, type Track } from "../../../../engine/animation/tracks";
import { type EditResult, takeChecked, takeValue } from "../../../../editor/sdk";
import { jsonText, removeRowKey, setActivationRange, setAudioKey, setEventKey, setMarkerKey } from "./rowEditorsLogic";
import { assetRefTarget } from "../../../../editor/sdk";

export interface RowEditorProps {
  readonly clip: AnimSource;
  readonly track: number;
  readonly index: number;
  /** Apply an edit as one undo step named `label`. */
  onApply(result: EditResult<AnimSource>, label: string): void;
}

/** The track kinds that have a row editor. */
export const ROW_EDITOR_KINDS: ReadonlySet<Track["kind"]> = new Set(["event", "marker", "audio", "activation"]);

/** A number field read through `takeValue` (ADR 0534; empty is 0, as the edits have always taken it). */
const num = (e: Event, shown: number) => Number(takeValue(e, String(shown)));

export function RowEditor(props: RowEditorProps) {
  const { clip, track: ti, index: ki, onApply } = props;
  const track = clip.tracks[ti];
  if (!track || !("keys" in track) || !track.keys[ki] || !ROW_EDITOR_KINDS.has(track.kind)) return null;
  const at = (track.keys[ki] as { time: number }).time;
  const remove = (
    <button type="button" class="aw-danger" onClick={() => onApply(removeRowKey(clip, ti, ki), `Delete ${track.kind} key`)}>
      Delete key
    </button>
  );
  const head = (what: string) => (
    <span class="aw-re-head">
      {what} at <b>{at.toFixed(2)} s</b>
    </span>
  );

  if (track.kind === "event") {
    const k = track.keys[ki]!;
    return (
      <div class="aw-row-editor" role="group" aria-label="Event key">
        {head("Notify")}
        <label>
          Method
          <input type="text" value={k.method} spellcheck={false} onChange={(e) => onApply(setEventKey(clip, ti, ki, { method: takeValue(e, k.method) }), "Set notify method")} />
        </label>
        <label>
          Args (JSON)
          <input type="text" value={jsonText(k.args)} spellcheck={false} placeholder="none" onChange={(e) => onApply(setEventKey(clip, ti, ki, { args: takeValue(e, jsonText(k.args)) }), "Set notify args")} />
        </label>
        <label title="The notify fires only while its clip's weight is at least this (0–1).">
          Weight threshold
          <input type="number" min={0} max={1} step={0.05} value={k.threshold} onChange={(e) => onApply(setEventKey(clip, ti, ki, { threshold: num(e, k.threshold) }), "Set notify threshold")} />
        </label>
        <label class="aw-check" title="Fire even when the clip's weight is under the threshold.">
          <input type="checkbox" checked={k.always} onChange={(e) => onApply(setEventKey(clip, ti, ki, { always: takeChecked(e) }), "Set notify always")} />
          Always
        </label>
        <label title="A notify state runs from its time to its end; empty: an instant notify.">
          End (s)
          <input type="text" inputMode="decimal" value={k.end === undefined ? "" : String(k.end)} placeholder="instant" onChange={(e) => { const t = takeValue(e, k.end === undefined ? "" : String(k.end)).trim(); onApply(setEventKey(clip, ti, ki, { end: t === "" ? null : Number(t) }), "Set notify end"); }} />
        </label>
        {remove}
      </div>
    );
  }
  if (track.kind === "marker") {
    const k = track.keys[ki]!;
    return (
      <div class="aw-row-editor" role="group" aria-label="Marker key">
        {head("Marker")}
        <label>
          Kind
          <select value={k.kind} onChange={(e) => onApply(setMarkerKey(clip, ti, ki, { kind: takeValue(e, k.kind) }), "Set marker kind")}>
            {MARKER_KINDS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input type="text" value={k.name ?? ""} placeholder="none" onChange={(e) => onApply(setMarkerKey(clip, ti, ki, { name: takeValue(e, k.name ?? "") }), "Rename marker")} />
        </label>
        {remove}
      </div>
    );
  }
  if (track.kind === "audio") {
    const k = track.keys[ki]!;
    return (
      <div class="aw-row-editor" role="group" aria-label="Audio key">
        {head("Audio")}
        <label>
          Audio
          <input type="text" value={assetRefTarget(k.audio)} spellcheck={false} onChange={(e) => onApply(setAudioKey(clip, ti, ki, { audio: takeValue(e, assetRefTarget(k.audio)) }), "Set audio")} />
        </label>
        <label>
          Params (JSON)
          <input type="text" value={jsonText(k.params)} spellcheck={false} placeholder="none" onChange={(e) => onApply(setAudioKey(clip, ti, ki, { params: takeValue(e, jsonText(k.params)) }), "Set audio params")} />
        </label>
        {remove}
      </div>
    );
  }
  const k = (track as Extract<Track, { kind: "activation" }>).keys[ki]!;
  return (
    <div class="aw-row-editor" role="group" aria-label="Activation key">
      {head("On")}
      <label>
        From (s)
        <input type="number" min={0} max={clip.duration} step={1 / clip.rate} value={k.time} onChange={(e) => onApply(setActivationRange(clip, ti, ki, { time: num(e, k.time) }), "Set activation start")} />
      </label>
      <label>
        To (s)
        <input type="number" min={0} max={clip.duration} step={1 / clip.rate} value={k.end} onChange={(e) => onApply(setActivationRange(clip, ti, ki, { end: num(e, k.end) }), "Set activation end")} />
      </label>
      {remove}
    </div>
  );
}
