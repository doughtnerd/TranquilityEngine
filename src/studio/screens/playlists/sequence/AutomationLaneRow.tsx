// One automation lane under a track in the Sequence view (ADR 0343, 0517; proto §2.7.3): its header (name, value now,
// edit and delete buttons, Driven by) and its lane, the curve over the timeline or over its parameter's range (the
// range's ends named, a marker at the parameter's test value). A view over props.
import type { Automation, CurveInput, Track } from "../../../../engine/audio/playlist/types";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import { Icon } from "../../../components/Icon";
import { isTimeInput, parameterLaneRange, targetSpec } from "./automationEdits";
import { laneInput, liveAutomationValue, type LiveInputs } from "./automationLive";
import { CurveOverlay } from "./CurveOverlay";

export interface AutomationLaneRowProps {
  readonly track: Track;
  readonly automation: Automation;
  readonly height: number;
  /** The lanes' width in px, and the timeline's mapping between time and px. */
  readonly width: number;
  toX(t: number): number;
  fromX(px: number): number;
  /** The playhead and the game parameters with their test values (the value now, the parameter's marker). */
  readonly inputs: LiveInputs;
  /** The sequence's length (a lane driven by time again spans it). */
  readonly length: number;
  readonly writable: boolean;
  /** The selected keys on this lane. */
  readonly selected: readonly number[];
  onEditCurve(): void;
  onDelete(): void;
  /** Driven by changed: the new input, the x range its curve spans, the step's label. */
  onDrivenBy(label: string, input: CurveInput, min: number, max: number): void;
  /** A double-click on the lane (adds a point there). */
  onAddPoint(e: MouseEvent): void;
  /** A key pressed; `xScale` maps a drag's px to the lane's x for a parameter lane. */
  onPointPress(index: number, e: PointerEvent, xScale?: (dx: number) => number): void;
  onPointDoubleClick(index: number): void;
  onPointMenu(index: number, e: MouseEvent): void;
}

/** A value with its unit, as a lane header reads it ("-24.0 dB", "5.6 kHz", "On"). */
function valueText(v: number, unit: string, bool?: boolean): string {
  if (bool) return v >= 0.5 ? "On" : "Off";
  if (unit === "Hz" && v >= 1000) return `${(v / 1000).toFixed(1)} kHz`;
  return `${v.toFixed(Math.abs(v) >= 100 ? 0 : 1)}${unit ? ` ${unit}` : ""}`;
}

const parameterOf = (a: Automation): string | null => (isTimeInput(a.input) ? null : (a.input as { parameter: string }).parameter);

export function AutomationLaneRow(props: AutomationLaneRowProps) {
  const { track: t, automation: a, height, width, inputs } = props;
  const parameters: readonly ParameterDef[] = inputs.parameters;
  const spec = targetSpec(a.target, t.effects);
  const time = isTimeInput(a.input);
  const range = parameterLaneRange(a.input, a.curve, parameters);
  const param = parameterOf(a);
  const now = laneInput(a, inputs);
  const nm = spec?.name ?? a.target;
  const toRange = (v: number) => (range ? ((v - range.min) / (range.max - range.min)) * width : 0);
  return (
    <div class="sq-row sq-auto-row" style={{ height: `${height}px` }}>
      <div class="sq-auto-head" style={{ height: `${height}px` }}>
        <div class="sq-auto-line">
          <span class={`sq-auto-name${a.bypass ? " off" : ""}`} title={a.target}>{nm}</span>
          <span class="sq-auto-value">{spec ? valueText(liveAutomationValue(a, inputs), spec.unit, spec.bool) : ""}</span>
          <button type="button" class="sq-ib" aria-label={`Edit ${nm} curve`} title="Open in the curve editor" onClick={props.onEditCurve}><Icon name="edit" size={12} /></button>
          <button type="button" class="sq-ib del" aria-label={`Delete ${nm} automation`} title="Delete this automation (Ctrl/⌘+Z to undo)" disabled={!props.writable} onClick={props.onDelete}><Icon name="trash" size={12} /></button>
        </div>
        <select class="kit-select sq-driven-by" aria-label={`${nm} driven by`} title="What drives this curve: the timeline or a game parameter" disabled={!props.writable} value={param ?? ""}
          onChange={(e) => {
            const v = (e.currentTarget as HTMLSelectElement).value;
            const r = parameters.some((p) => p.name === v) ? parameterLaneRange({ parameter: v }, [], parameters)! : null;
            props.onDrivenBy(`${nm} driven by ${v || "time"}`, v ? { parameter: v } : "sequenceTime", r ? r.min : 0, r ? r.max : props.length);
          }}>
          <option value="">Time</option>
          {parameters.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          {param && !parameters.some((p) => p.name === param) && <option value={param}>{param}</option>}
        </select>
      </div>
      <div class="sq-lane sq-auto-lane" title={time ? `${nm} over the timeline · double-click to add a point` : `${nm} over ${param} (left to right: ${range?.min} – ${range?.max}) · double-click to add a point`} onDblClick={props.onAddPoint}>
        {spec && time && (
          <CurveOverlay curve={a.curve} spec={spec} width={width} height={height} toX={props.toX} fromX={props.fromX} selected={props.selected} muted={a.bypass} interactive
            label={`${t.name} ${spec.name} automation`}
            onPointPress={(i, e) => props.onPointPress(i, e)}
            onPointDoubleClick={props.onPointDoubleClick}
            onPointMenu={props.onPointMenu} />
        )}
        {spec && !time && range && (
          <>
            <CurveOverlay curve={a.curve} spec={spec} width={width} height={height} toX={toRange} fromX={(px) => range.min + (px / Math.max(1, width)) * (range.max - range.min)} selected={props.selected} muted={a.bypass} interactive
              label={`${t.name} ${spec.name} by ${range.name}, from ${range.min} to ${range.max}`}
              onPointPress={(i, e) => props.onPointPress(i, e, (dx) => (dx / Math.max(1, width)) * (range.max - range.min))}
              onPointDoubleClick={props.onPointDoubleClick}
              onPointMenu={props.onPointMenu} />
            <span class="sq-param-end min">{range.name} {range.min}</span>
            <span class="sq-param-end max">{range.max}</span>
            <div class="sq-pmark" style={{ left: `${Math.max(0, Math.min(width, toRange(now)))}px` }} title={`${range.name} now: ${now}`} aria-hidden="true" />
          </>
        )}
      </div>
    </div>
  );
}
