// The Worlds panel's details (ADR 0032, 0062, 0526): the selected World's or Spawnable World's settings, how game code
// creates a Spawnable World, and its system checklist. Edits go through `worldsPanelEdit.tsx`.
import { useState } from "preact/hooks";
import type { WorldTag } from "../../engine";
import type { SystemCatalogEntry } from "../../engine/core/systems";
import { isScenePath } from "../../engine/scene/scenePath";
import type { EditorProject } from "../projects";
import { PRESET_TAGS, configOf, mentions, nameOf, remove, rename, setSystem, spawnableName, systemStatus, tagsOf, updateConfig, withReplicationSetting, type GroupedProblems, type TemplateConfig, type TemplateEntry, type WorldRef, type WorldsModel } from "../worldsConfig";
import { projectTickRate, rendersDefaultText } from "../worldsGraph";
import { renameNodePosition } from "../worldsNodePositions";
import { NumberField, TextField } from "../widgets/settingsControls";
import { edit, Problems, type PanelState } from "./worldsPanelEdit";

/** The selected World's or template's settings and system checklist. */
export function Details(props: { s: PanelState; model: WorldsModel; target: WorldRef; problems: GroupedProblems; catalog: readonly SystemCatalogEntry[]; project: EditorProject }) {
  const { s, model, target, problems, catalog, project } = props;
  const config = configOf(model, target)!;
  const name = nameOf(model, target);
  const kind = target.kind === "world" ? "World" : "Spawnable World";
  const own = target.kind === "world" ? problems.worlds.get(target.index) : problems.templates.get(name);
  const set = (label: string, patch: Partial<Omit<TemplateConfig, "name">>) => edit(s, `${label} (${name})`, updateConfig(model, target, patch));
  const tags = tagsOf(config);
  const setTags = (next: readonly WorldTag[], label: string) => set(label, { tags: next });
  const scenes = config.scenes ?? [];
  const sceneFiles = project.files.filter((f) => isScenePath(f) && !scenes.includes(f));

  return (
    <section class="worlds-details" aria-label={`${kind} ${name}`}>
      <div class="worlds-details-head">
        <span class="worlds-kind">{target.kind === "world" ? "World" : "Spawnable World"}</span>
        <TextField value={name} label={`${kind} name`} class="worlds-name" onCommit={(v) => {
          if (!project.canSave) return;
          renameNodePosition(project, target.kind, name, v);
          edit(s, `Rename ${name} to ${v}`, rename(model, target, v));
        }} />
        <button
          title={`Remove this ${kind}${target.kind === "world" ? " and its links" : ""}`}
          disabled={target.kind === "world" && model.worlds.length === 1}
          onClick={() => edit(s, `Remove ${name}`, remove(model, target), model.worlds.length > 0 ? { kind: "world", index: 0 } : null)}
        >
          Remove
        </button>
      </div>
      {own && <Problems list={own} />}
      {target.kind === "template" && <SpawnInfo template={model.templates[target.index]} project={project} />}
      <div class="worlds-form">
        <label>Tags</label>
        <div class="worlds-tags">
          {tags.map((t) => (
            <span key={t} class="worlds-chip">
              {t}
              <button class="worlds-chip-x" title={`Remove the tag ${t}`} aria-label={`Remove tag ${t}`} onClick={() => setTags(tags.filter((x) => x !== t), `Remove tag ${t}`)}>
                ×
              </button>
            </span>
          ))}
          {PRESET_TAGS.filter((t) => !tags.includes(t)).map((t) => (
            <button key={t} class="worlds-chip add" title={`Add the tag ${t}`} aria-label={`Add tag ${t}`} onClick={() => setTags([...tags, t], `Add tag ${t}`)}>
              + {t}
            </button>
          ))}
          <TextField
            value=""
            label="New tag"
            placeholder="tag…"
            class="worlds-tag-input"
            onCommit={(v) => {
              const tag = v.trim();
              if (tag && !tags.includes(tag)) setTags([...tags, tag], `Add tag ${tag}`);
            }}
          />
        </div>

        <label for="worlds-tick">Tick rate</label>
        <NumberField
          id="worlds-tick"
          value={config.tickRate}
          placeholder={`${projectTickRate(project.settings.time?.fixedDeltaTime)} (project)`}
          suffix="Hz"
          label="Tick rate"
          onCommit={(v) => set("Set tick rate", { tickRate: v })}
        />

        {tags.includes("server") && (
          <>
            <label for="worlds-send-rate">Snapshot rate</label>
            <NumberField
              id="worlds-send-rate"
              value={config.replication?.sendRate}
              placeholder="tick rate"
              suffix="/s"
              label="Snapshot rate"
              onCommit={(v) => set("Set snapshot rate", { replication: withReplicationSetting(config.replication, "sendRate", v) })}
            />
            <label for="worlds-snapshot-bytes">Snapshot budget</label>
            <NumberField
              id="worlds-snapshot-bytes"
              value={config.replication?.maxSnapshotBytes}
              placeholder="65536"
              suffix="bytes"
              label="Snapshot budget"
              onCommit={(v) => set("Set snapshot budget", { replication: withReplicationSetting(config.replication, "maxSnapshotBytes", v) })}
            />
          </>
        )}

        <label for="worlds-scale">Time scale</label>
        <NumberField id="worlds-scale" value={config.timeScale} placeholder="1" label="Time scale" onCommit={(v) => set("Set time scale", { timeScale: v })} />

        <label for="worlds-renders">Renders</label>
        <TriState
          id="worlds-renders"
          value={config.renders}
          defaultLabel={rendersDefaultText(config)}
          onChange={(v) => set("Set renders", { renders: v })}
        />

        <label for="worlds-input">Input</label>
        <TriState id="worlds-input" value={config.input} defaultLabel="default (same as renders)" onChange={(v) => set("Set input", { input: v })} />

        <label>Scenes</label>
        <div class="worlds-scenes">
          {scenes.length === 0 && <span class="worlds-none">none at start</span>}
          {scenes.map((path, i) => (
            <div key={path} class="worlds-scene">
              <span title={i === 0 ? "Loaded first, replacing" : "Loaded additively"}>{path}</span>
              <button class="worlds-chip-x" aria-label={`Remove scene ${path}`} onClick={() => set(`Remove scene ${path}`, { scenes: scenes.length > 1 ? scenes.filter((p) => p !== path) : undefined })}>
                ×
              </button>
            </div>
          ))}
          {sceneFiles.length > 0 && (
            <select
              aria-label="Add a scene"
              value=""
              onChange={(e) => {
                const path = (e.currentTarget as HTMLSelectElement).value;
                if (path) set(`Add scene ${path}`, { scenes: [...scenes, path] });
              }}
            >
              <option value="">Add a scene…</option>
              {sceneFiles.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <Systems s={s} model={model} target={target} catalog={catalog} name={name} />
    </section>
  );
}

/**
 * A Spawnable World's "how to use it": the line of code that creates it (with a copy button) and
 * the project scripts that mention it by name.
 */
function SpawnInfo(props: { template: TemplateEntry; project: EditorProject }) {
  const { template, project } = props;
  // createWorld takes the template's key; scripts may use the key or the World name it gives.
  const code = `Engine.createWorld(${JSON.stringify(template.key)})`;
  const scripts = [...project.scripts].map(([path, text]) => ({ path, text }));
  const found = mentions(scripts, [template.key, spawnableName(template)]);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => {},
    );
  };
  return (
    <div class="worlds-spawn" aria-label="How to create it">
      <p class="worlds-spawn-hint">Created by game code when it's needed, not at start-up:</p>
      <div class="worlds-spawn-code">
        <code>{code}</code>
        <button title="Copy this line" aria-label="Copy the code" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p class="worlds-spawn-hint">
        Mentioned in:{" "}
        {found.length === 0 ? (
          <span class="worlds-none">no project script yet</span>
        ) : (
          found.map((path, i) => (
            <span key={path}>
              {i > 0 && ", "}
              <code>{path}</code>
            </span>
          ))
        )}
      </p>
    </div>
  );
}

/** Every catalog system, checked if the World runs it, with the reason. */
function Systems(props: { s: PanelState; model: WorldsModel; target: WorldRef; catalog: readonly SystemCatalogEntry[]; name: string }) {
  const { s, model, target, catalog, name } = props;
  const config = configOf(model, target)!;
  const groups: [string, SystemCatalogEntry[]][] = [
    ["Engine", catalog.filter((e) => e.builtin)],
    ["Scripts", catalog.filter((e) => !e.builtin)],
  ];
  return (
    <div class="worlds-systems" role="group" aria-label="Systems">
      {groups.map(([title, entries]) => (
        <div key={title} class="worlds-system-group">
          <h4>{title}</h4>
          {entries.length === 0 && <p class="worlds-none">{title === "Scripts" ? "No systems defined by the project's scripts" : "None"}</p>}
          {entries.map((entry) => {
            const st = systemStatus(config, entry);
            return (
              <label key={entry.name} class={`worlds-system${st.runs ? " on" : ""}`} data-system={entry.name} title={`${entry.name} (${entry.kind === "group" ? "group, " : ""}${entry.group ? `in ${entry.group}` : "root group"}); for Worlds tagged ${entry.worlds.join(", ")}`}>
                <input
                  type="checkbox"
                  checked={st.runs}
                  onChange={(e) => {
                    const on = (e.currentTarget as HTMLInputElement).checked;
                    edit(s, `${on ? "Run" : "Stop"} ${entry.name} in ${name}`, setSystem(model, target, entry, on));
                  }}
                />
                <span class="worlds-system-name">{entry.name}</span>
                <span class="worlds-system-reason">{st.reason}</span>
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function TriState(props: { id: string; value: boolean | undefined; defaultLabel: string; onChange: (v: boolean | undefined) => void }) {
  const value = props.value === undefined ? "" : props.value ? "yes" : "no";
  return (
    <select id={props.id} value={value} onChange={(e) => {
      const v = (e.currentTarget as HTMLSelectElement).value;
      props.onChange(v === "" ? undefined : v === "yes");
    }}>
      <option value="">{props.defaultLabel}</option>
      <option value="yes">yes</option>
      <option value="no">no</option>
    </select>
  );
}


