// The Mixer Inspector's fields (ADR 0344, 0552): name, level (with the automated value it reaches and Automate), mute,
// voice limit, bed and colour. Each reads the session and commits one undo step of `audio.json`.
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { SegmentedControl } from "../../../editor/widgets/SegmentedControl";
import { BED_PRIORITY_LIMITS } from "../../../engine/audio/settings";
import { formatDb } from "../../../engine/audio/dbText";
import { ColourPicker } from "../../components/ColourPicker";
import { Fader } from "../../components/Fader";
import { Icon } from "../../components/Icon";
import { BRANCH_COLOURS, busColour, defaultBusColour, setBusColour } from "./busRows";
import { busOf, kindOf } from "./busTree";
import { levelDrive } from "./inspectorModel";
import { clearOffset, editedSnapshot, labelOn, levelGhosts, levelLabel, setLevel, setMute, shownLevel } from "./mixEdits";
import type { MixerSession } from "./mixerScreen";
import { automate, DbField } from "./mixerViewParts";
import { allocateBeds, bedModeOf, bedText, seedVoiceLimit, setBed, setVoiceLimit, voiceLimitOf, voiceLimitRange, type BedMode } from "./voicesAndBeds";

const Diamond = (props: { set: boolean; label: string; title?: string; onClick(): void; disabled?: boolean }) => (
  <button class={`studio-icon-button mx-auto${props.set ? " set" : ""}`} aria-label={props.label} title={props.title ?? props.label} disabled={props.disabled} onClick={props.onClick}>
    <Icon name="automate" size={14} />
  </button>
);

export function Field(props: { label: string; children: JSX.Element | JSX.Element[] | string | null; id?: string }) {
  return (
    <div class="mx-ifield">
      <span class="mx-ilabel" id={props.id}>{props.label}</span>
      <div class="mx-ivalue">{props.children}</div>
    </div>
  );
}

export function NameField(props: { session: MixerSession; name: string; locked: boolean }) {
  const [text, setText] = useState(props.name);
  useEffect(() => setText(props.name), [props.name]);
  const done = () => {
    if (text === props.name) return;
    void props.session.rename(props.name, text).then((ok) => { if (!ok) setText(props.name); });
  };
  return (
    <input
      class="mx-iname"
      value={text}
      aria-label="Name"
      disabled={props.locked || props.session.readOnly}
      title={props.locked ? "Master keeps its name" : "Names are unique across buses, returns and VCAs; renaming updates what routes here"}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={done}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") setText(props.name); }}
    />
  );
}

function LevelField(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const editing = session.editing.value;
  const value = shownLevel(p, name, editing);
  const drive = levelDrive(p, name, session.testValues.value, value);
  const commit = (db: number, drag?: boolean) => session.commit(setLevel(session.project.peek(), name, db, session.editing.peek()), levelLabel(session.project.peek(), name, session.editing.peek()), drag);
  return (
    <div class="mx-ilevel">
      <Fader value={value} label="Level" ghosts={levelGhosts(p, name, editing)} disabled={session.readOnly} selected onValue={(db, drag) => commit(db, drag || undefined)} />
      <DbField value={value} label="Level in dB" disabled={session.readOnly} title="Type a level in dB (−60 to +6)" onCommit={(db) => commit(db)} />
      <span class="mx-unit">dB</span>
      {drive.reaches !== null && <span class="mx-avalue" title={`Driven by ${drive.drivers}`}>→ {drive.reaches}</span>}
      {kindOf(p, name) !== "vca" && <Diamond set={drive.automated} label={`Automate ${name}'s level`} title={drive.reaches !== null ? `Driven by ${drive.drivers} · click to edit the curves` : "Curves for the level (driven by a game parameter)"} disabled={session.readOnly} onClick={() => automate(session, name, "volume")} />}
    </div>
  );
}

/** The Level row: the level, then (while a snapshot is edited and offsets `name`) the offset on a row of its own, to 0.1 dB. */
export function LevelRows(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const snap = editedSnapshot(session.project.value, session.editing.value);
  const offset = snap?.buses[name];
  return (
    <>
      <Field label="Level"><LevelField session={session} name={name} /></Field>
      {snap && offset !== undefined && (
        <p class="mx-inote">
          {snap.name}: {formatDb(offset)} on the base level.{" "}
          <button class="mx-link" disabled={session.readOnly} onClick={() => session.commit(clearOffset(session.project.peek(), snap.name, name), labelOn("Clear offset", name))}>Clear offset</button>
        </p>
      )}
    </>
  );
}

export function VoiceField(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const bus = busOf(p, name)!;
  const v = voiceLimitOf(p, name);
  const master = bus.parent === null;
  const [lo, hi] = voiceLimitRange(p);
  const label = labelOn("Voice limit", name);
  return (
    <div class="mx-ivoices">
      <SegmentedControl
        label="Voice limit"
        size="small"
        value={bus.voiceLimit === null ? "inherit" : "limit"}
        options={[{ value: "inherit", label: master ? "None" : "Inherit", title: master ? `No bus voice cap: only the project's ${p.settings.voices.mixed} mixed voices limit how many play at once` : "Use the limit of the nearest bus above" }, { value: "limit", label: "Limit", title: "Cap this bus and everything under it" }]}
        onChange={(m) => session.commit(setVoiceLimit(session.project.peek(), name, m === "inherit" ? null : seedVoiceLimit(session.project.peek(), name)), label)}
      />
      {bus.voiceLimit !== null ? (
        <span class="mx-inline" title={`Caps this bus and the buses under it`}>
          <input type="number" class="mx-nf" min={lo} max={hi} step={1} value={bus.voiceLimit} aria-label="Voices" disabled={session.readOnly} onChange={(e) => session.commit(setVoiceLimit(session.project.peek(), name, Number((e.target as HTMLInputElement).value)), label)} />
          <span class="mx-unit">voices</span>
        </span>
      ) : v.from ? (
        <span class="mx-ichip" title={`Uses the limit of the nearest bus above: ${v.from}`}>{`${v.limit} · ${v.from}`}</span>
      ) : null}
    </div>
  );
}

export function BedField(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const bus = busOf(p, name)!;
  const state = allocateBeds(p).state.get(name);
  const mode = bedModeOf(bus);
  const label = labelOn("Ambisonic bed", name);
  return (
    <div class="mx-ibed">
      {bus.parent !== null && (
        <SegmentedControl<BedMode>
          label="Bed"
          size="small"
          value={mode}
          options={[{ value: "share", label: "Share", title: "Mix distant sounds into the nearest bed above this bus" }, { value: "own", label: "Own", title: "Ask for a bed of its own (wins by priority)" }, { value: "off", label: "Off", title: "Its sounds never go to a bed" }]}
          onChange={(m) => session.commit(setBed(session.project.peek(), name, m), label)}
        />
      )}
      {mode === "own" && (
        <label class="mx-inline" title="When more buses ask for a bed than Max beds allows, the highest priorities win">
          Priority
          <input type="number" class="mx-nf" aria-label="Bed priority" min={BED_PRIORITY_LIMITS[0]} max={BED_PRIORITY_LIMITS[1]} value={bus.bed!.priority} disabled={session.readOnly} onChange={(e) => session.commit(setBed(session.project.peek(), name, "own", Number((e.target as HTMLInputElement).value)), label)} />
        </label>
      )}
      <span class={`mx-ichip${state?.kind === "lost" ? " warn" : ""}`}>{bedText(state, bus.parent === null)}</span>
    </div>
  );
}

/** The bus's colour (spec §2.9): the branch colours as swatches; Reset goes back to its branch's. */
export function ColourField(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const bus = busOf(p, name)!;
  const label = labelOn("Bus colour", name);
  return (
    <div class="mx-icolour">
      <ColourPicker
        value={busColour(p, name)}
        label={`${name} colour`}
        presets={BRANCH_COLOURS.map((c, i) => ({ name: ["Cyan", "Green", "Amber", "Badge", "Link", "Red"][i] ?? c, color: c }))}
        disabled={session.readOnly}
        onChange={(c) => session.commit(setBusColour(session.project.peek(), name, c === defaultBusColour(session.project.peek(), name) ? null : c), label)}
      />
      {bus.colour !== undefined && <button class="mx-link" disabled={session.readOnly} title="Back to its branch's colour" onClick={() => session.commit(setBusColour(session.project.peek(), name, null), label)}>Reset</button>}
    </div>
  );
}

/** Mute, saved in the mix, for a bus or a return. */
export function MuteField(props: { session: MixerSession; name: string; muted: boolean }) {
  const { session, name, muted } = props;
  return (
    <button class={`mx-toggle mute${muted ? " on" : ""}`} aria-pressed={muted} aria-label="Mute" title={muted ? "Muted (saved): click to unmute" : "Mute (saved in the mix)"} disabled={session.readOnly} onClick={() => session.commit(setMute(session.project.peek(), name, !muted), labelOn(muted ? "Unmute" : "Mute", name))}>M</button>
  );
}
