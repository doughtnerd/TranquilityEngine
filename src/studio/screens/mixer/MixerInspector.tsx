// The Mixer's Inspector (ADR 0344; the prototype's Inspector): its kind badge and name; for the selected bus its name,
// parent, level (with the automated value it reaches now and Automate), voice limit, bed, colour and VCAs, then its
// effects (the catalogue's bus level; a sidechain's key), its sends to returns, its ducking rules, and the playlists
// that play through it (Used by, linking to Playlists); for a return its output, level and effects; for a VCA its level
// and members. While a snapshot is edited, the level and effect parameters write that snapshot (its overrides are
// listed with Clear). Explanations live in ⓘ tips (spec §1.3). Every change is one undo step of `audio.json`,
// labelled "<what> · <bus>".
// The fields are `InspectorFields.tsx`, the sections `InspectorSections.tsx`, their readouts `inspectorModel.ts` (ADR 0545).
import { InfoTip } from "../../../editor/widgets/InfoTip";
import { Checkbox } from "../../components/Checkbox";
import { Icon } from "../../components/Icon";
import { kindBadge } from "./busRows";
import { busOf, busPath, kindOf, masterOf, returnOf, setReturnOutput, setVcaMembers } from "./busTree";
import { BedField, ColourField, Field, LevelRows, MuteField, NameField, VoiceField } from "./InspectorFields";
import { fedBy, vcasOf } from "./inspectorModel";
import { Ducking, Effects, SectionHead, Sends, UsedBySection } from "./InspectorSections";
import { labelOn } from "./mixEdits";
import type { MixerSession } from "./mixerScreen";
import { MixDropdown } from "./MixDropdown";
import { MixFrame } from "./mixerViewParts";

function BusInspector(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const bus = busOf(p, name)!;
  const vcas = vcasOf(p, name);
  return (
    <>
      <Field label="Name"><NameField session={session} name={name} locked={bus.parent === null} /></Field>
      <Field label="Parent">{bus.parent === null ? <span class="mx-faint">— (the output)</span> : <span title="Drag the bus in Routing to change its parent">{busPath(p, bus.parent)}</span>}</Field>
      <LevelRows session={session} name={name} />
      <Field label="Mute"><MuteField session={session} name={name} muted={bus.mute} /></Field>
      <Field label="Voice limit"><VoiceField session={session} name={name} /></Field>
      <Field label="Bed"><BedField session={session} name={name} /></Field>
      <Field label="Colour"><ColourField session={session} name={name} /></Field>
      <Field label="VCAs">{vcas.length > 0 ? vcas.join(", ") : <span class="mx-faint">None</span>}</Field>
      <Effects session={session} name={name} />
      <Sends session={session} name={name} />
      <Ducking session={session} name={name} />
      <UsedBySection session={session} name={name} />
    </>
  );
}

function ReturnInspector(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const ret = returnOf(p, name)!;
  const feeders = fedBy(p, name);
  return (
    <>
      <Field label="Name"><NameField session={session} name={name} locked={false} /></Field>
      <Field label="Fed by">{feeders ?? <span class="mx-faint">No sends yet</span>}</Field>
      <Field label="Output">
        <MixDropdown label="Output" value={ret.output} disabled={session.readOnly} options={p.buses.map((b) => ({ value: b.name, label: busPath(p, b.name) }))} onChange={(v) => session.commit(setReturnOutput(session.project.peek(), name, v), labelOn("Return output", name))} />
      </Field>
      <LevelRows session={session} name={name} />
      <Field label="Mute"><MuteField session={session} name={name} muted={ret.mute} /></Field>
      <Effects session={session} name={name} />
      <Ducking session={session} name={name} />
    </>
  );
}

function VcaInspector(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const vca = p.vcas.find((v) => v.name === name)!;
  const toggle = (bus: string, on: boolean) => session.commit(setVcaMembers(session.project.peek(), name, on ? [...vca.members, bus] : vca.members.filter((m) => m !== bus)), labelOn("VCA members", name));
  return (
    <>
      <Field label="Name"><NameField session={session} name={name} locked={false} /></Field>
      <LevelRows session={session} name={name} />
      <section class="mx-isection" aria-label="Members">
        <SectionHead title="Members" tip="Adds its level to these buses and every bus inside them. Their faders stay where you set them; a violet tick on each shows where the VCA lands it, and meters follow. No audio passes through, so routing is unchanged." />
        <div class="mx-members-list" role="group" aria-label="Members">
          {p.buses.filter((b) => b.parent !== null).map((b) => (
            <Checkbox key={b.name} checked={vca.members.includes(b.name)} disabled={session.readOnly} label={busPath(p, b.name)} onChange={(on) => toggle(b.name, on)} />
          ))}
        </div>
      </section>
    </>
  );
}

export function MixerInspector(props: { session: MixerSession }) {
  const { session } = props;
  const p = session.project.value;
  const name = session.selected.value;
  const kind = kindOf(p, name);
  return (
    <MixFrame session={session} class="mx-inspector" label={`Inspector: ${name}`}>
      <h2 class="mx-ititle">
        <span class={`mx-kind${kind === "vca" ? " vca" : ""}`}>{kindBadge(p, name)}</span>
        <span class="mx-ititle-name">{name}</span>
        {kind === "return" && <InfoTip text="A return is fed by sends from buses and outputs to its bus. It isn't a child of the buses that feed it: they keep their own routing." label="About returns" />}
        {kind === "vca" && <InfoTip text="A VCA offsets its member buses and everything under them. No audio passes through it; the members' faders stay where they are." label="About VCAs" />}
      </h2>
      {kind === "bus" && <BusInspector session={session} name={name} />}
      {kind === "return" && <ReturnInspector session={session} name={name} />}
      {kind === "vca" && <VcaInspector session={session} name={name} />}
      {name !== masterOf(p) && (
        <div class="mx-delete">
          <button class="mx-danger-quiet" disabled={session.readOnly} title={kind === "bus" ? "Its children move up to its parent" : undefined} onClick={() => void session.remove(name)}><Icon name="trash" /> Delete {kind === "vca" ? "VCA" : kind}…</button>
        </div>
      )}
    </MixFrame>
  );
}
