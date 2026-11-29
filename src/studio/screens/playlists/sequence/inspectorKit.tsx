// The parts the Sequence Inspector's views share (ADR 0538): the header, a row label, a name field and a timecode
// field; a property's Automate (A) button, its slider locked to the live value while automated (Write armed writes its
// curve), the Enabled row, a loop's behaviour fields and an owner's automation list. Each takes the `InspectorKit` the
// Inspector builds once: the sequence, where edits go (the commands the timeline shares, the runner) and how values show.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import { isLabelled, parameterRange } from "../../../../engine/audio/parameters";
import type { Automation, LoopBehaviour, SequenceSettings } from "../../../../engine/audio/playlist/types";
import { SegmentedControl } from "../../../../editor/widgets/SegmentedControl";
import { SelectBox, Section } from "../../../../editor/ui/PanelFields";
import { accept, type EditResult } from "../../../../editor/editResult";
import { Icon } from "../../../components/Icon";
import { isNewParameter, NEW_PARAMETER, NEW_PARAMETER_LABEL } from "../../../components/newParameterModel";
import { SliderField } from "../../../components/SliderField";
import type { TimeFormat } from "../../../components/timeRulerModel";
import { AutomateButton } from "./AutomateButton";
import { isTimeInput, pasteCurves, QUANTIZE_CHOICES, quantizeChoice, removeAutomation, setAutomation, targetSpec, type AutomationOwner } from "./automationEdits";
import { liveAutomationValue, type LiveInputs } from "./automationLive";
import type { SequenceCommands } from "./sequenceCommands";
import type { SequenceTimeContext } from "./sequenceGrid";
import type { SeqEdit, SourceOf } from "./sequenceModel";
import type { SequenceRunner } from "./sequenceRunner";
import { SeqIcon } from "./sequenceIcons";
import { touchWrite } from "./sequenceState";
import { TimecodeField } from "./TimecodeField";

/** What every Inspector view works with, built once by the Inspector. */
export interface InspectorKit {
  readonly s: SequenceSettings;
  readonly writable: boolean;
  readonly sourceOf: SourceOf;
  readonly parameters: readonly ParameterDef[];
  /** "+ New parameter…" in its parameter selects (J6.5): make a game parameter. */
  readonly newParameter?: (kind?: "numeric" | "labelled") => Promise<ParameterDef | null>;
  readonly format: TimeFormat;
  readonly timeCtx: SequenceTimeContext;
  /** The playhead and the parameters' test values (an automated control's live value). */
  readonly live: LiveInputs;
  readonly cmd: SequenceCommands;
  readonly run: SequenceRunner["run"];
  runSeq(label: string, edit: SeqEdit): void;
  /** Open an owner's curves in the curve editor (at `lane`). */
  curves(owner: AutomationOwner, length: number, name: string, lane?: string): void;
  notify(text: string): void;
}

export function Header(props: { readonly color?: string; readonly kind: string; readonly title: string }) {
  return (
    <div class="sq-tb">
      {props.color && <span class="sq-tb-chip" style={{ background: props.color }} />}
      <span class="sq-tb-badge">{props.kind}</span>
      <strong class="sq-tb-title" title={props.title}>{props.title}</strong>
    </div>
  );
}

/** A name field: Enter or leaving it commits, Escape puts it back. */
export function NameField(props: { readonly value: string; readonly label: string; readonly disabled?: boolean; onValue(v: string): void }) {
  const [draft, setDraft] = useState<{ text: string; over: string } | null>(null);
  const text = draft && draft.over === props.value ? draft.text : props.value;
  const commit = (v: string) => {
    setDraft(null);
    if (v.trim() && v !== props.value) props.onValue(v.trim());
  };
  return (
    <input class="sq-text" aria-label={props.label} value={text} disabled={props.disabled}
      onInput={(e) => setDraft({ text: (e.currentTarget as HTMLInputElement).value, over: props.value })}
      onBlur={(e) => commit((e.currentTarget as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit((e.currentTarget as HTMLInputElement).value);
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(null);
          (e.currentTarget as HTMLInputElement).value = props.value;
        }
      }} />
  );
}

/** A row label in the 86 px column, then its control. */
export function Fld(props: { readonly label: string; readonly title?: string; readonly children: ComponentChildren }) {
  return (
    <div class="sq-fld" title={props.title}>
      <span class="sq-fld-label">{props.label}</span>
      <span class="sq-fld-control">{props.children}</span>
    </div>
  );
}

/** A timecode field in the sequence's time display (a bad timecode is a toast). */
export function Timecode(props: { readonly kit: InspectorKit; readonly label: string; readonly value: number; readonly title?: string; onValue(v: number): void }) {
  const { kit } = props;
  return <TimecodeField label={props.label} value={props.value} format={kit.format} context={kit.timeCtx} disabled={!kit.writable} title={props.title} onValue={props.onValue} onInvalid={() => kit.notify("Not a valid timecode")} />;
}

/** The lanes of a property (a base target, or every lane of an effect `fx:<id>:`). */
const lanesFor = (list: readonly Automation[], target: string) => list.filter((a) => (target.endsWith(":") ? a.target.startsWith(target) : a.target === target));

interface AutomatedProps {
  readonly kit: InspectorKit;
  readonly owner: AutomationOwner;
  readonly list: readonly Automation[];
  readonly ownerName: string;
  /** The owner's curve length (a clip's, or the sequence's). */
  readonly length: number;
}

/** A property's Automate (A) button: the curve editor on a click, its lanes' bypass, paste and clear. */
export function AutomateFor(props: AutomatedProps & { readonly target: string; readonly name: string }) {
  const { kit, owner, name, target } = props;
  const lanes = lanesFor(props.list, target);
  const each = (label: string, edit: (q: SequenceSettings, a: Automation) => EditResult<SequenceSettings>) =>
    kit.runSeq(label, (q) => lanes.reduce<EditResult<SequenceSettings>>((r, a) => ("refused" in r ? r : edit(r.next, a)), accept(q)));
  return (
    <AutomateButton name={name} lanes={lanes} owner={props.ownerName} writable={kit.writable}
      onEdit={() => kit.curves(owner, props.length, props.ownerName, target.endsWith(":") ? `${target}on` : target)}
      onPaste={(copied) => kit.runSeq("Paste curves", (q) => pasteCurves(q, owner, copied))}
      onBypass={(bypass) => each(`${name} automation ${bypass ? "off" : "on"}`, (q, a) => setAutomation(q, owner, a.id, { bypass }))}
      onClear={() => each(`Clear ${name} automation`, (q, a) => removeAutomation(q, owner, a.id))} />
  );
}

/** A slider row with its A button: locked showing the live value while automated; Write armed writes its curve. */
export function AutoSlider(props: AutomatedProps & {
  readonly target: "volume" | "pan" | "pitch"; readonly label: string; readonly origin?: number;
  readonly value: number; readonly min: number; readonly max: number; readonly step: number; readonly unit: string; readonly scale?: number; set(v: number): void;
}) {
  const { kit, owner, target, label, unit } = props;
  const lane = props.list.find((a) => a.target === target && !a.bypass);
  const k = props.scale ?? 1;
  const live = lane ? liveAutomationValue(lane, kit.live, props.origin ?? 0) * k : null;
  const key = `${JSON.stringify(owner)}:${target}`;
  return (
    <div class="sq-arow">
      <SliderField label={label} value={live ?? props.value} min={Math.min(props.min, props.value)} max={Math.max(props.max, props.value)} step={props.step} unit={unit}
        disabled={!kit.writable || !!lane} note={lane ? `auto · ${(live ?? 0).toFixed(1)}${unit ? ` ${unit}` : ""}` : undefined}
        title={lane ? `${label} is automated by ${isTimeInput(lane.input) ? "the timeline" : (lane.input as { parameter: string }).parameter}` : undefined}
        onValue={(v, drag) => {
          const w = touchWrite(key, v / k, drag);
          if (w === null) return;
          if (w !== "plain") return void kit.cmd.writeCurve(owner, target, label, w);
          if (!drag) props.set(v);
        }} />
      <AutomateFor kit={kit} owner={owner} list={props.list} target={target} name={label} ownerName={props.ownerName} length={props.length} />
    </div>
  );
}

/** The Enabled row: On/Off (the curve editor while it's automated) and its A button. */
export function EnabledRow(props: AutomatedProps & { readonly on: boolean; toggle(): void }) {
  const { kit, on } = props;
  const lane = props.list.find((a) => a.target === "enabled" && !a.bypass);
  return (
    <Fld label="Enabled">
      <button type="button" class={`sq-sbtn solo sq-onoff${on ? " on" : ""}`} aria-pressed={on} disabled={!kit.writable}
        title={lane ? "Enabled is automated: click to edit its curve" : on ? "On · click to disable" : "Off · click to enable"}
        onClick={() => (lane ? kit.curves(props.owner, props.length, props.ownerName, "enabled") : props.toggle())}>
        <SeqIcon name="power" size={11} /> {on ? "On" : "Off"}
      </button>
      <span class="sq-push" />
      <AutomateFor kit={kit} owner={props.owner} list={props.list} target="enabled" name="Enabled" ownerName={props.ownerName} length={props.length} />
    </Fld>
  );
}

const ACTIVE = [
  { value: "always" as const, label: "Always", title: "Repeats for as long as the voice plays" },
  { value: "held" as const, label: "While held", title: "Repeats while the sequence is held; on release it leaves by its Exit setting" },
  { value: "parameter" as const, label: "Parameter", title: "Active while the bound parameter meets its condition" },
];
const EXIT = [
  { value: "jump" as const, label: "Jump now", title: "Leave the loop at once, from wherever the playhead is" },
  { value: "finish" as const, label: "Finish pass", title: "Play on to the loop end, then carry on" },
  { value: "crossfade" as const, label: "Crossfade", title: "Crossfade out of the loop into what follows" },
];
const REENTRY = [
  { value: "ignore" as const, label: "Ignore", title: "Once the playhead has left the loop, turning it active again does nothing" },
  { value: "reenter" as const, label: "Re-enter", title: "Turning it active again after the playhead left jumps back into the loop" },
];
const ACTIVE_NAME: Record<LoopBehaviour["active"], string> = { always: "Always", held: "While held", parameter: "Parameter" };

/** A loop's behaviour: Active (and its parameter condition), Exit, Exit fade and Re-entry; `set` applies a patch. */
export function BehaviourFields(props: { readonly kit: InspectorKit; readonly b: LoopBehaviour; readonly hold: boolean; set(label: string, patch: Partial<LoopBehaviour>): void }) {
  const { kit, b, set, hold } = props;
  const { writable, parameters } = kit;
  const scalars = parameters.filter((p) => !isLabelled(p));
  const def = b.binding ? parameters.find((p) => p.name === b.binding!.parameter) : undefined;
  const [lo, hi] = def ? parameterRange(def) : [0, 1];
  return (
    <>
      <Fld label="Active">
        <SegmentedControl<LoopBehaviour["active"]> size="small" label="Loop active" value={b.active} options={ACTIVE}
          onChange={(v) => writable && set(`Loop active: ${ACTIVE_NAME[v]}`, v === "parameter" && !b.binding && scalars[0] ? { active: v, binding: { parameter: scalars[0].name, op: ">", value: 0.1 } } : { active: v })} />
      </Fld>
      {b.active === "parameter" && (
        <>
          <Fld label="Parameter" title="The loop is active while this holds">
            <SelectBox label="Bind parameter" value={b.binding?.parameter ?? ""} disabled={!writable}
              options={[{ value: "", label: "⚠ none" }, ...parameters.map((p) => ({ value: p.name, label: p.name })), ...(kit.newParameter ? [{ value: NEW_PARAMETER, label: NEW_PARAMETER_LABEL }] : [])]}
              onValue={(v) => {
                const bind = (name: string) => set("Bind parameter", { binding: name ? { parameter: name, op: b.binding?.op ?? ">", value: b.binding?.value ?? 0 } : undefined });
                if (!isNewParameter(v)) return bind(v);
                void kit.newParameter?.("numeric").then((d) => d && bind(d.name));
              }} />
            <select class="kit-select sq-op" aria-label="Parameter condition" disabled={!writable || !b.binding} value={b.binding?.op ?? ">"}
              onChange={(e) => b.binding && set("Parameter condition", { binding: { ...b.binding, op: (e.currentTarget as HTMLSelectElement).value as ">" | "<" } })}>
              <option value=">">&gt;</option>
              <option value="<">&lt;</option>
            </select>
          </Fld>
          <SliderField label="Threshold" value={b.binding?.value ?? 0} min={Math.min(lo, b.binding?.value ?? 0)} max={Math.max(hi, b.binding?.value ?? 0)} step={(hi - lo) / 100 || 0.01} disabled={!writable || !b.binding}
            onValue={(v, drag) => !drag && b.binding && set("Threshold", { binding: { ...b.binding, value: Math.round(v * 1000) / 1000 } })} />
        </>
      )}
      {!hold && b.active !== "always" && (
        <Fld label="Exit">
          <SegmentedControl<LoopBehaviour["exit"]> size="small" label="Loop exit" value={b.exit} options={EXIT} onChange={(v) => writable && set("Loop exit", { exit: v })} />
        </Fld>
      )}
      {!hold && b.active !== "always" && b.exit === "crossfade" && (
        <SliderField label="Exit fade" value={b.exitFadeMs} min={0} max={2000} step={10} unit="ms" disabled={!writable} onValue={(v, drag) => !drag && set("Exit fade", { exitFadeMs: Math.round(v) })} />
      )}
      <Fld label="Re-entry">
        <SegmentedControl<LoopBehaviour["reentry"]> size="small" label="Loop re-entry" value={b.reentry} options={REENTRY} onChange={(v) => writable && set("Loop re-entry", { reentry: v })} />
      </Fld>
    </>
  );
}

/** Every curve on a clip or track: its input, quantize, show on the clip (a clip's time curves), edit and delete. */
export function AutomationList(props: AutomatedProps & { readonly effects: Parameters<typeof targetSpec>[1]; readonly clipId?: string }) {
  const { kit, owner, list, clipId } = props;
  const { writable } = kit;
  if (!list.length) return null;
  return (
    <Section title="Automation" hint={"clip" in owner ? "Every curve on this clip: time curves read clip time; a curve may be driven by a parameter instead. The eye shows a curve on the clip." : "Every curve on this track: time curves read the sequence's time."}>
      <ul class="sq-auto-list">
        {list.map((a) => {
          const spec = targetSpec(a.target, props.effects);
          const nm = spec?.name ?? a.target;
          return (
            <li key={a.id}>
              <span class={a.bypass ? "off" : undefined} title={a.target}>{nm} <span class="sq-faint">{isTimeInput(a.input) ? "· time" : `· by ${(a.input as { parameter: string }).parameter}`}</span></span>
              {clipId && isTimeInput(a.input) && <button type="button" class="sq-ib" title="Show this curve on the clip" aria-label={`Show ${nm} on the clip`} onClick={() => kit.cmd.showCurve(clipId, a.id)}><Icon name="eye" size={13} /></button>}
              {!isTimeInput(a.input) && (
                <select class="kit-select sq-quantize" aria-label={`${nm} quantize`} disabled={!writable} value={quantizeChoice(a.quantize)}
                  title="When a change of the parameter takes effect: continuously, or on the next beat or bar of the music (rhythm games)"
                  onChange={(e) => {
                    const v = (e.currentTarget as HTMLSelectElement).value;
                    const c = QUANTIZE_CHOICES.find((x) => x.value === v);
                    if (c) kit.runSeq(`${nm} quantize: ${c.label}`, (q) => setAutomation(q, owner, a.id, { quantize: c.quantize }));
                  }}>
                  {[...QUANTIZE_CHOICES, ...(QUANTIZE_CHOICES.some((c) => c.value === quantizeChoice(a.quantize)) ? [] : [{ value: quantizeChoice(a.quantize), label: `Every ${quantizeChoice(a.quantize)} beats` }])].map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              )}
              <button type="button" class="sq-ib" aria-label={`Edit ${nm} curve`} title="Open in the curve editor" onClick={() => kit.curves(owner, props.length, props.ownerName, a.target)}><Icon name="edit" size={13} /></button>
              <button type="button" class="sq-ib del" aria-label={`Remove ${nm} automation`} title="Delete this automation (Ctrl/⌘+Z to undo)" disabled={!writable} onClick={() => kit.cmd.removeLane(owner, a.id)}><Icon name="trash" size={13} /></button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
