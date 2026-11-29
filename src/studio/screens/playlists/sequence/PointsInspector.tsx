// The Sequence Inspector on selected automation points (proto A9; ADR 0538): one point's time and value, the segment
// shape after them, the curve editor and delete. Shown on its own for a track's points and above a clip's fields for a
// clip's.
import { FieldRow, SelectBox, Section } from "../../../../editor/ui/PanelFields";
import type { CurveInterp } from "../../../../engine/core/curve";
import { ownerOf, SHAPES, targetSpec } from "./automationEdits";
import type { InspectorKit } from "./inspectorKit";
import { clipLength, clipName, findClip, sequenceLength } from "./sequenceModel";
import type { SeqSelection } from "./sequenceSelection";

/** Selected automation points: their shape and values, delete, and the curve editor. Null when their lane is gone. */
export function PointsSection({ kit, points: p }: { readonly kit: InspectorKit; readonly points: NonNullable<SeqSelection["points"]> }) {
  const { s, writable, cmd } = kit;
  const v = ownerOf(s, p.owner);
  const lane = v?.automation.find((a) => a.id === p.automation);
  if (!v || !lane) return null;
  const spec = targetSpec(lane.target, v.effects);
  const keys = p.keys.filter((k) => k < lane.curve.length);
  const owner = p.owner;
  const clip = "clip" in owner ? findClip(s, owner.clip)?.clip : undefined;
  const name = clip ? clipName(clip) : s.tracks.find((t) => "track" in owner && t.id === owner.track)?.name ?? "";
  const length = clip ? clipLength(clip, kit.sourceOf(clip)) : sequenceLength(s, kit.sourceOf);
  const one = keys.length === 1 ? lane.curve[keys[0]!]! : null;
  return (
    <Section title={`${keys.length === 1 ? "Point" : `${keys.length} points`} · ${spec?.name ?? lane.target}`} hint={`On ${name}. Drag points on the timeline; double-click deletes one; Delete removes the selection.`}>
      {one && (
        <>
          <FieldRow label="Time" unit="s"><span class="pl-num-text">{one[0].toFixed(3)}</span></FieldRow>
          <FieldRow label="Value" unit={spec?.unit}><span class="pl-num-text">{one[1].toFixed(2)}</span></FieldRow>
        </>
      )}
      <FieldRow label="Shape">
        <SelectBox label="Curve shape" value={one && one.length >= 3 && one[2] !== "bezier" ? (one[2] as string) : "linear"} disabled={!writable}
          options={SHAPES.map((x) => ({ value: x.shape, label: x.label }))} onValue={(sh) => cmd.shapePoints(owner, lane.id, keys, sh as CurveInterp)} />
      </FieldRow>
      <div class="sq-actions">
        <button type="button" class="sq-btn" onClick={() => kit.curves(owner, length, name, lane.target)}>Open in curve editor…</button>
        <button type="button" class="sq-btn del" disabled={!writable} onClick={() => cmd.removePoints(owner, lane.id, keys)}>Delete</button>
      </div>
    </Section>
  );
}
