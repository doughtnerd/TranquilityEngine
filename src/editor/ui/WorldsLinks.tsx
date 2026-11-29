// The Worlds panel's links list (ADR 0062, 0526): each link's ends and transport, its options, and its problems. Edits
// go through `worldsPanelEdit.tsx`.
import { useState } from "preact/hooks";
import type { LinkConfig } from "../../engine";
import { listTransports } from "../../engine/net/Transport";
import { addLink, extraOptionKeys, isSpawnableName, linkableNames, linkIds, linkOptionsFor, optionText, parseOptionText, removeLink, setLinkOption, transportChoices, updateLink, type GroupedProblems, type WorldsModel } from "../worldsConfig";
import { NumberField, TextField } from "../widgets/settingsControls";
import { edit, Problems, type PanelState } from "./worldsPanelEdit";

export function Links(props: { s: PanelState; model: WorldsModel; problems: GroupedProblems }) {
  const { s, model, problems } = props;
  const names = linkableNames(model);
  const transports = transportChoices(listTransports(), model.links.map((l) => l.transport));
  const describe = (l: LinkConfig) => `${l.from} → ${l.to}`;
  const ids = linkIds(model.links);
  const add = () => {
    const from = names[0] ?? "";
    const to = names.find((n) => n !== from) ?? from;
    edit(s, `Link ${from} to ${to}`, addLink(model, { from, to, transport: "loopback" }));
  };
  return (
    <section class="worlds-links-list" aria-label="Links">
      <h4>
        Links <span class="worlds-hint">client → server</span>
      </h4>
      {model.links.length === 0 && <p class="worlds-none">No links at start-up. Worlds can also connect while the game runs, from scripts (world.connect(…)).</p>}
      {model.links.map((l, i) => (
        // Keyed by the link, not its place, so a row's open Options and half-typed option follow it when a link before it goes.
        <div key={ids[i]} class="worlds-link-row" data-link={i}>
          <div class="worlds-link-edit">
            <Picker label={`Link ${i + 1} from`} value={l.from} options={names} onChange={(from) => edit(s, `Link ${from} to ${l.to}`, updateLink(model, i, { from }))} />
            <span>→</span>
            <Picker label={`Link ${i + 1} to`} value={l.to} options={names} onChange={(to) => edit(s, `Link ${l.from} to ${to}`, updateLink(model, i, { to }))} />
            <span>over</span>
            <Picker label={`Link ${i + 1} transport`} value={l.transport} options={transports} onChange={(transport) => edit(s, `Set ${describe(l)} transport`, updateLink(model, i, { transport }))} />
            <button class="worlds-chip-x" aria-label={`Remove link ${i + 1}`} title="Remove this link" onClick={() => edit(s, `Remove link ${describe(l)}`, removeLink(model, i))}>
              ×
            </button>
          </div>
          {(isSpawnableName(model, l.from) || isSpawnableName(model, l.to)) && (
            <p class="worlds-none">Applies when game code creates {[l.from, l.to].filter((n) => isSpawnableName(model, n)).join(" or ")}.</p>
          )}
          <LinkOptions s={s} model={model} index={i} />
          {problems.links.has(i) && <Problems list={problems.links.get(i)!} />}
        </div>
      ))}
      <button title="Link two Worlds: the first connects to the second as its server, once both exist" onClick={add}>
        + Link
      </button>
    </section>
  );
}

/** A link's `options`: one input per known option of its transport, plus any other keys it holds, collapsed by default. */
function LinkOptions(props: { s: PanelState; model: WorldsModel; index: number }) {
  const { s, model, index } = props;
  const l = model.links[index];
  const count = Object.keys(l.options ?? {}).length;
  const where = `${l.from} → ${l.to}`;
  const set = (key: string, value: unknown) => edit(s, `Set ${where} ${key}`, setLinkOption(model, index, key, value));
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const addOption = () => {
    const key = newKey.trim();
    const value = parseOptionText(newValue);
    if (key === "" || value === undefined) return;
    set(key, value);
    setNewKey("");
    setNewValue("");
  };
  return (
    <details class="worlds-link-options" data-link-options={index}>
      <summary>Options{count > 0 ? ` (${count})` : ""}</summary>
      <div class="worlds-option-grid">
        {linkOptionsFor(l.transport).map((o) => {
          const v = l.options?.[o.key];
          const id = `link-${index}-${o.key}`;
          return (
            <div key={o.key} class="worlds-option" title={o.hint}>
              <label for={id}>{o.label}</label>
              {o.kind === "number" && (v === undefined || typeof v === "number") ? (
                <NumberField id={id} value={v as number | undefined} placeholder={o.default !== undefined ? String(o.default) : "off"} label={`Link ${index + 1} ${o.key}`} onCommit={(n) => set(o.key, n)} />
              ) : (
                <TextField label={`Link ${index + 1} ${o.key}`} value={v === undefined ? "" : optionText(v)} placeholder={o.kind === "string" ? "" : "number"} onCommit={(t) => set(o.key, o.kind === "string" ? t : parseOptionText(t))} />
              )}
            </div>
          );
        })}
        {extraOptionKeys(l).map((k) => (
          <div key={k} class="worlds-option extra">
            <span class="worlds-option-key">{k}</span>
            <TextField label={`Link ${index + 1} option ${k}`} value={optionText(l.options![k])} onCommit={(t) => set(k, parseOptionText(t))} />
            <button class="worlds-chip-x" aria-label={`Remove option ${k}`} title="Remove this option" onClick={() => set(k, undefined)}>
              ×
            </button>
          </div>
        ))}
        <div class="worlds-option add">
          <input type="text" aria-label={`Link ${index + 1} new option name`} placeholder="option name" value={newKey} onInput={(e) => setNewKey((e.currentTarget as HTMLInputElement).value)} />
          <input
            type="text"
            aria-label={`Link ${index + 1} new option value`}
            placeholder="value (JSON or text)"
            value={newValue}
            onInput={(e) => setNewValue((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === "Enter" && addOption()}
          />
          <button title="Add an option this panel has no field for" disabled={newKey.trim() === "" || newValue.trim() === ""} onClick={addOption}>
            Add option
          </button>
        </div>
      </div>
    </details>
  );
}

function Picker(props: { label: string; value: string; options: readonly string[]; onChange: (v: string) => void }) {
  const options = props.options.includes(props.value) ? props.options : [props.value, ...props.options];
  return (
    <select aria-label={props.label} value={props.value} onChange={(e) => props.onChange((e.currentTarget as HTMLSelectElement).value)}>
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}
