// The Mixer Inspector's sections (ADR 0344, 0552): a bus's or return's effects (with a snapshot's overrides), sends,
// ducking rules and the playlists routed through it, each with its header and add button.
import { useRef, useState } from "preact/hooks";
import { ContextMenu, type MenuEntry } from "../../../editor/widgets/ContextMenu";
import { InfoTip } from "../../../editor/widgets/InfoTip";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { MIX_LIMITS } from "../../../engine/audio/project/format";
import { DuckRow } from "../../components/DuckRow";
import { EffectChain } from "../../components/EffectChain";
import { Icon } from "../../components/Icon";
import { SendRow } from "../../components/SendRow";
import { keyBusOptions } from "../../components/effectChainModel";
import { duckTriggerOptions, sendTargets } from "../../components/mixRowsModel";
import { automatedParams, automatedSend } from "./boardModel";
import { playlistName, usedBy } from "./busRows";
import { busOf, kindOf, masterOf } from "./busTree";
import { addSendTitle, overrideLines } from "./inspectorModel";
import { addDucking, addSend, clearOverride, doubleDucks, editDucking, editEffects, editedSnapshot, editSend, labelOn, removeDucking, removeSend, shownEffects } from "./mixEdits";
import type { MixerSession } from "./mixerScreen";
import { automate } from "./mixerViewParts";

export function Effects(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const editing = session.editing.value;
  const snap = editedSnapshot(p, editing);
  const effects = shownEffects(p, name, editing);
  const overrides = snap ? overrideLines(p, snap.name, name) : [];
  const label = labelOn("Edit effects", name);
  return (
    <section class="mx-isection" aria-label="Bus effects">
      {snap && (
        <p class="mx-snapnote" role="note">
          Parameters save in <strong>{snap.name}</strong>
          <InfoTip text={`Editing ${snap.name}: parameter changes are saved in the snapshot. Adding, removing, reordering or switching effects changes the base mix.`} label="About editing a snapshot's effects" />
        </p>
      )}
      <EffectChain
        effects={effects}
        level="bus"
        limit={MIX_LIMITS.effectsPerOwner}
        ownBus={name}
        keyBuses={keyBusOptions(p.buses.map((b) => b.name), name, masterOf(p))}
        automated={automatedParams(p, name, session.testValues.value)}
        readOnly={session.readOnly}
        title={kindOf(p, name) === "return" ? "Return effects" : "Bus effects"}
        note="Runs on everything routed here, all the time: one instance, always running. Use it for mix categories and shared treatment (reverb, ducking, limiting); for one sound or one group, put the effect on its clip or playlist. Inserts run top to bottom, before the fader."
        onEdit={(result, _what, drag) => session.commit(editEffects(session.project.peek(), name, result, session.editing.peek()), label, drag)}
        onAutomate={(id) => automate(session, name, `fx:${id}`)}
      />
      {overrides.length > 0 && snap && (
        <div class="mx-overrides" role="group" aria-label={`Overrides in ${snap.name}`}>
          <span class="mx-ilabel">Overridden in {snap.name}</span>
          {overrides.map((o) => (
            <div key={`${o.id}.${o.param}`} class="mx-override">
              <span class="mx-override-mark" aria-hidden="true">●</span>
              <span>{o.text}</span>
              <span class="mx-faint">base {o.base}</span>
              <button class="mx-link" disabled={session.readOnly} onClick={() => session.commit(clearOverride(session.project.peek(), snap.name, name, o.id, o.param), labelOn("Clear override", name))}>Clear override</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** An add button with a "+▾" look that opens a menu under it (the prototype's `.sbtn` + `.pop`). */
function AddMenu(props: { label: string; title: string; disabled?: boolean; entries: () => MenuEntry[]; menuLabel: string; chevron?: boolean; onDirect?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} class="mx-sbtn" aria-label={props.label} title={props.title} disabled={props.disabled} aria-haspopup={props.onDirect ? undefined : "menu"} aria-expanded={props.onDirect ? undefined : open} onClick={() => (props.onDirect ? props.onDirect() : setOpen(!open))}>
        <Icon name="plus" size={13} />
        {props.chevron !== false && !props.onDirect && <Icon name="chevronDown" size={11} />}
      </button>
      {open && ref.current && <ContextMenu entries={props.entries()} at={ref.current} label={props.menuLabel} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A section's header: its caps caption with an ⓘ tip, and its add button at the right. */
export function SectionHead(props: { title: string; tip: string; children?: preact.ComponentChildren }) {
  return (
    <div class="mx-lph">
      <h3 class="mx-cap">{props.title}</h3>
      <InfoTip text={props.tip} label={`About ${props.title.toLowerCase()}`} />
      <span class="mx-spacer" />
      {props.children}
    </div>
  );
}

export function Sends(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const bus = busOf(p, name)!;
  const [open, setOpen] = useState<string | null>(null);
  const master = name === masterOf(p);
  // A return the send would loop back from (ADR 0594) is offered disabled, with addSend's refusal as its note.
  const targets = sendTargets(p.returns.map((r) => r.name), name, bus.sends, masterOf(p)).map((t) => {
    if (t.disabled) return t;
    const r = addSend(p, name, t.name);
    return "refused" in r ? { ...t, disabled: r.refused } : t;
  });
  const free = targets.filter((t) => !t.disabled);
  const label = labelOn("Edit send", name);
  const add = (to: string) => { if (session.commit(addSend(session.project.peek(), name, to), label)) setOpen(to); };
  const addTitle = addSendTitle(master, targets);
  return (
    <section class="mx-isection" aria-label="Sends">
      <SectionHead title="Sends" tip="Copies of this bus's signal sent to a return (like Reverb), after the fader. The return mixes them and outputs to its bus.">
        <AddMenu
          label="Add send"
          title={addTitle}
          disabled={session.readOnly || master || free.length === 0}
          menuLabel="Send to"
          onDirect={free.length === 1 ? () => add(free[0]!.name) : undefined}
          entries={() => [{ kind: "group", label: "Send to" }, ...targets.map((t) => ({ id: t.name, label: `→ ${t.name}`, disabled: !!t.disabled, note: t.disabled ?? undefined, run: () => add(t.name) }))]}
        />
      </SectionHead>
      {bus.sends.map((s) => (
        <SendRow
          key={s.to}
          send={s}
          open={open === s.to}
          automated={automatedSend(p, name, s.to, session.testValues.value)}
          readOnly={session.readOnly}
          onOpen={(o) => setOpen(o ? s.to : null)}
          onEdit={(result, _what, drag) => session.commit(editSend(session.project.peek(), name, result), label, drag)}
          onRemove={() => session.commit(removeSend(session.project.peek(), name, s.to), label)}
          onAutomate={() => automate(session, name, `send:${s.to}`)}
        />
      ))}
      {bus.sends.length === 0 && <p class="mx-note">{master ? "Master can't send." : "No sends. Add one with +."}</p>}
    </section>
  );
}

export function Ducking(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const [open, setOpen] = useState<number | null>(null);
  const rules = p.ducking.map((r, i) => ({ r, i })).filter(({ r }) => r.target === name);
  const names = [...p.buses.map((b) => b.name), ...p.returns.map((r) => r.name)];
  const parentOf = (n: string) => busOf(p, n)?.parent ?? null;
  const options = duckTriggerOptions(names, name, p.ducking, parentOf, undefined, masterOf(p));
  const lint = doubleDucks(p).filter((d) => d.target === name);
  const label = labelOn("Edit ducking", name);
  if (name === masterOf(p)) return null;
  return (
    <section class="mx-isection" aria-label="Ducking">
      <SectionHead title="Ducking" tip={`Turn ${name} down while another bus plays`}>
        <AddMenu
          label="Add ducking"
          title="Duck when another bus plays"
          disabled={session.readOnly}
          menuLabel="Duck when this plays"
          entries={() => [{ kind: "group", label: "Duck when this plays" }, ...options.map((o) => ({ id: o.name, label: o.name, disabled: !!o.disabled, note: o.disabled ?? undefined, run: () => { if (session.commit(addDucking(session.project.peek(), name, o.name), label)) setOpen(session.project.peek().ducking.length - 1); } }))]}
        />
      </SectionHead>
      {lint.map((d) => (
        <p key={d.trigger} class="mx-warn" role="note">{d.trigger} ducks {name} twice: by a rule here and by a sidechain compressor keyed on it. Keep one.</p>
      ))}
      {rules.map(({ r, i }) => (
        <DuckRow
          key={`${r.trigger}-${i}`}
          rule={r}
          open={open === i}
          triggers={duckTriggerOptions(names, name, p.ducking, parentOf, r.trigger, masterOf(p))}
          readOnly={session.readOnly}
          onOpen={(o) => setOpen(o ? i : null)}
          onEdit={(result, _what, drag) => session.commit(editDucking(session.project.peek(), i, result), label, drag)}
          onRemove={() => session.commit(removeDucking(session.project.peek(), i), label)}
        />
      ))}
      {rules.length === 0 && <p class="mx-note">No ducking. Add a bus with +.</p>}
    </section>
  );
}

/** The playlists that play through `name` (spec §4.3.4 "Used by"): up to 4 links to Playlists, then how many more. */
export function UsedBySection(props: { session: MixerSession; name: string }) {
  const { session, name } = props;
  const p = session.project.value;
  const usersOf = session.deps.usersOf;
  if (!usersOf) return null;
  const u = usedBy(p, name, usersOf, isPlaylistPath);
  const shown = u.direct.slice(0, 4);
  const more = u.direct.length - shown.length;
  return (
    <section class="mx-isection" aria-label="Used by">
      <SectionHead title="Used by" tip="Playlists and sequences routed here. Open one in Playlists to change where it routes." />
      {shown.length === 0 && u.inside === 0 && <p class="mx-note">No playlists route here directly.</p>}
      {shown.length > 0 && (
        <ul class="mx-usedby">
          {shown.map((f) => (
            <li key={f}>
              <button class="mx-link" title={`Open ${f} in Playlists`} disabled={!session.deps.openFile} onClick={() => session.deps.openFile?.(f)}>{playlistName(f)}</button>
            </li>
          ))}
        </ul>
      )}
      {(more > 0 || u.inside > 0) && (
        <p class="mx-note">{[more > 0 ? `+${more} more` : "", u.inside > 0 ? `${u.inside} more via buses inside` : ""].filter(Boolean).join(" · ")}</p>
      )}
    </section>
  );
}
