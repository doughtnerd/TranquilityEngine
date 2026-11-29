// One component in the Inspector (ADR 0022, 0026, 0033 §3, 0131, 0142, 0243): its header (reorder grip, enabled
// toggle, badges, script link, plugins' header controls, the Worlds menu, Remove) and its field rows and per-type
// sections, shared by every selected node that has it.
import { signal } from "@preact/signals";
import { useRef, useState } from "preact/hooks";
import type { GameObject } from "../../engine";
import type { ComponentInfo } from "../../engine/editor";
import type { NodePath } from "../document";
import { openScript } from "../code/codeBuffers";
import { scriptFor } from "../code/codeState";
import { moveComponent, removeComponentFrom, setComponentEnabled, whyNotRemovable, whyNotReorderable, whyNotToggleable } from "../componentEdits";
import { componentTitle, sameComponent } from "../componentNames";
import { componentHeaderActions, type ComponentHeaderActionContribution } from "../contributions";
import { documentFieldTarget } from "../fieldTarget";
import { inspectorFields } from "../fieldVisibility";
import { cleanTag, componentWorlds, effectiveWorlds, isEveryWorld, knownWorldTags, setComponentWorlds, withWorldTag, worldsBadge, type WorldsSetting } from "../inspectorEdits";
import { InspectorSections } from "../inspectorSections";
import { currentProject, scriptsVersion, type OpenScene } from "../state";
import { EmptyState } from "../widgets/EmptyState";
import { MIXED } from "../widgets/NumberInput";
import { usePopover } from "../widgets/popover";
import { FieldRows } from "./fieldRows";

/** The header controls plugins add for a Component type (ADR 0142), and the Edit toggles viewport tools bring (ADR 0266). */
function headerActionsFor(type: string): ComponentHeaderActionContribution[] {
  componentHeaderActions.version.value;
  return componentHeaderActions.list().filter((a) => (a.types instanceof Set ? a.types.has(type) : (a.types as readonly string[]).includes(type)));
}

/** Where a dragged component would land: next to the component `type`#`index`, before or after it. */
const componentDrop = signal<{ type: string; index: number; after: boolean } | null>(null);

/**
 * Drag a component by its grip to reorder it among the node's scripts and engine components
 * (data components and Transform stay put). A line shows where it will land.
 */
function startReorder(e: PointerEvent, scene: OpenScene, path: NodePath, info: ComponentInfo, siblings: readonly ComponentInfo[]): void {
  if (e.button !== 0) return;
  e.preventDefault();
  const grip = e.currentTarget as HTMLElement;
  grip.setPointerCapture(e.pointerId);
  const self = grip.closest(".component");
  const move = (m: PointerEvent) => {
    // This Inspector's cards (its own document, its own body: there may be more than one, ADR 0174).
    const cards = [...(grip.closest(".inspector-body") ?? grip.ownerDocument).querySelectorAll<HTMLElement>(".inspector-body .component[data-reorder]")];
    let best: { card: HTMLElement; after: boolean; distance: number } | null = null;
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      const distance = m.clientY < r.top ? r.top - m.clientY : m.clientY > r.bottom ? m.clientY - r.bottom : 0;
      if (!best || distance < best.distance) best = { card, after: m.clientY > r.top + r.height / 2, distance };
    }
    componentDrop.value = best && best.card !== self ? { type: best.card.dataset.type!, index: Number(best.card.dataset.index), after: best.after } : null;
  };
  const up = () => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    grip.removeEventListener("pointercancel", up);
    const drop = componentDrop.value;
    componentDrop.value = null;
    const anchor = drop && siblings.find((c) => sameComponent(c, drop));
    const node = scene.sync.nodeFor(path);
    if (anchor && node) moveComponent(scene, path, node, info, anchor, drop.after);
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
  grip.addEventListener("pointercancel", up);
}

/**
 * One component, shared by every node in `paths` (`infos` holds each node's copy, in the same
 * order). `siblings` (a single node's whole list) makes it reorderable.
 */
export function ComponentCard(props: { scene: OpenScene; paths: NodePath[]; infos: ComponentInfo[]; siblings?: readonly ComponentInfo[] }) {
  const { paths, infos } = props;
  const info = infos[infos.length - 1];
  const title = componentTitle(info.type);
  const actions = headerActionsFor(info.type);
  // Remove: from every node that allows it; disabled (with the first reason) when none does.
  const { scene } = props;
  const checks = paths.map((path, i) => {
    const node = scene.sync.nodeFor(path);
    if (!node) return { reason: "that node is gone" };
    return { reason: whyNotRemovable(scene.doc, path, infos[i]), target: { path, node, info: infos[i] } };
  });
  const removable = checks.flatMap((c) => (c.reason === null && c.target ? [c.target] : []));
  const notRemovable = removable.length === 0 ? checks[0].reason : null;
  // The project script that defines this component, if any (ADR 0030).
  scriptsVersion.value;
  const script = currentProject.value ? scriptFor(currentProject.value.scripts, info.type) : null;
  // Enabled: a checkbox across every node; mixed shows as indeterminate.
  const toggleable = checks.flatMap((c) =>
    c.target && whyNotToggleable(scene.doc, c.target.path, c.target.info) === null ? [c.target] : [],
  );
  const allEnabled = infos.every((i) => i.enabled);
  // Reorder: a single node's components, among those that can move.
  const siblings = props.siblings?.filter((c) => whyNotReorderable(scene.doc, paths[0], c) === null) ?? [];
  const reorderable = paths.length === 1 && siblings.length > 1 && whyNotReorderable(scene.doc, paths[0], info) === null;
  const drop = componentDrop.value;
  const dropHere = drop && sameComponent(drop, info) ? (drop.after ? " drop-after" : " drop-before") : "";
  const step = (by: -1 | 1) => {
    const at = siblings.findIndex((c) => sameComponent(c, info));
    const anchor = siblings[at + by];
    const node = scene.sync.nodeFor(paths[0]);
    if (anchor && node) moveComponent(scene, paths[0], node, info, anchor, by > 0);
  };
  // Worlds (ADR 0033 §3): which World tags each node's copy is created in.
  const worlds = checks.flatMap((c) => {
    if (!c.target) return [];
    const setting = componentWorlds(scene.doc, c.target.path, c.target.info);
    return setting ? [{ target: c.target, setting }] : [];
  });
  const badges = new Set(worlds.map((w) => worldsBadge(effectiveWorlds(w.setting))));
  const badge = badges.size > 1 ? MIXED : [...badges][0] ?? null;
  return (
    <section class={`component${dropHere}${allEnabled ? "" : " off"}`} {...(reorderable ? { "data-reorder": "", "data-type": info.type, "data-index": String(info.index) } : {})}>
      <h3>
        {reorderable && (
          <button
            class="reorder-grip"
            aria-label={`Reorder ${title}`}
            title="Drag to reorder (or focus and press Alt+↑ / Alt+↓)"
            onPointerDown={(e) => startReorder(e, scene, paths[0], info, siblings)}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
              e.preventDefault();
              step(e.key === "ArrowUp" ? -1 : 1);
            }}
          >
            ⠿
          </button>
        )}
        <input
          type="checkbox"
          checked={allEnabled}
          indeterminate={!allEnabled && infos.some((i) => i.enabled)}
          disabled={toggleable.length === 0}
          aria-label={`${title} enabled`}
          title={toggleable.length === 0 ? (info.kind === "behavior" ? undefined : `${title} is always on`) : allEnabled ? `Disable ${title}` : `Enable ${title}`}
          onChange={(e) => setComponentEnabled(scene, toggleable, (e.currentTarget as HTMLInputElement).checked)}
        />
        {title}
        {info.kind === "data" && <span class="badge">data</span>}
        {badge && (
          <span class="badge worlds-badge" title={badge === MIXED ? "The selected nodes differ in which Worlds have this component" : `Created only in Worlds tagged ${badge}`}>
            {badge}
          </span>
        )}
        {script && (
          <button class="open-script" title={`Open ${script} in the Code panel`} aria-label={`Open ${title} script`} onClick={() => openScript(script)}>
            {"{ }"}
          </button>
        )}
        {actions.map((a) => (
          <a.view key={a.id} scene={scene} paths={paths} info={info} />
        ))}
        {worlds.length > 0 && <ComponentMenu scene={scene} title={title} worlds={worlds} />}
        {info.type !== "engine.Transform" && (
          <button
            class="remove-component"
            aria-label={`Remove ${title}`}
            title={notRemovable ? `Can't remove: ${notRemovable}` : paths.length > 1 ? `Remove ${title} from ${removable.length} nodes` : `Remove ${title}`}
            disabled={removable.length === 0}
            onClick={() => {
              for (const a of actions) a.onRemove?.({ scene, paths, info });
              removeComponentFrom(scene, removable);
            }}
          >
            ✕
          </button>
        )}
      </h3>
      {info.fields.length === 0 ? (
        <EmptyState compact title="No fields" />
      ) : (
        // One row per field over the document target (ADR 0243); fields another editor owns (a ParticleSystem's effect, a Tilemap's layers) are hidden (ADR 0131), and so are fields whose `shownWhen` fails.
        <FieldRows target={documentFieldTarget(scene, paths, infos)} fields={inspectorFields(infos)} />
      )}
      {/* Per-type extras under the fields: effect editor, bake buttons, nav notes… (ADR 0131). */}
      <InspectorSections scene={scene} paths={paths} info={info} />
    </section>
  );
}

/**
 * The menu on a component's header: which Worlds it's created in (ADR 0033 §3). "Every World",
 * or only Worlds with the ticked tags; "Use default" goes back to the prefab's or the
 * component's own setting. On plain nodes this writes the component entry's `worlds`; on prefab
 * instances, an override. With several nodes selected, a change applies to each.
 */
function ComponentMenu(props: { scene: OpenScene; title: string; worlds: { target: { path: NodePath; node: GameObject; info: ComponentInfo }; setting: WorldsSetting }[] }) {
  const { scene, title, worlds } = props;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLSpanElement>(null);
  // The button and its menu, closing in the window they're in (a detached panel window, ADR 0174); CSS places the menu.
  usePopover(ref, open, { onDismiss: () => setOpen(false) });
  const active = worlds[worlds.length - 1].setting;
  const all = worlds.map((w) => effectiveWorlds(w.setting));
  const tags = knownWorldTags(currentProject.value?.settings, all.flatMap((w) => w ?? []));
  const targets = worlds.map((w) => w.target);
  const anyOwn = worlds.some((w) => w.setting.own !== undefined);
  const set = (next: readonly string[]) => setComponentWorlds(scene, targets, next, `Set Worlds of ${title}`);
  // Per node, like NodeTags: ticking a tag adds it to each node's own Worlds, unticking removes it from each.
  const toggle = (tag: string, on: boolean) => setComponentWorlds(scene, targets, (cur) => withWorldTag(cur, tag, on), `Set Worlds of ${title}`);
  const everyAll = all.every(isEveryWorld);
  const everySome = all.some(isEveryWorld);
  const describe = (w: readonly string[] | undefined) => (isEveryWorld(w) ? "every World" : w!.length === 0 ? "no Worlds" : w!.join(", "));
  return (
    <span class="component-menu-wrap" ref={ref}>
      <button
        class={`component-menu-button${open ? " active" : ""}`}
        aria-label={`${title} options`}
        aria-haspopup="true"
        aria-expanded={open}
        title="More: which Worlds have this component"
        onClick={() => setOpen(!open)}
      >
      </button>
      {open && (
        <div class="component-menu" role="dialog" aria-label={`Worlds for ${title}`}>
          <div class="menu-heading">Worlds</div>
          <p class="menu-note">Create {title} only in Worlds with these tags. Editor Worlds always have it.</p>
          <label class="menu-check">
            <input
              type="checkbox"
              checked={everyAll}
              indeterminate={!everyAll && everySome}
              onChange={(e) => set((e.currentTarget as HTMLInputElement).checked ? ["*"] : [])}
            />
            Every World
          </label>
          {tags.map((tag) => {
            const has = all.map((w) => !isEveryWorld(w) && w!.includes(tag));
            return (
              <label key={tag} class="menu-check tag">
                <input
                  type="checkbox"
                  aria-label={`World tag ${tag}`}
                  checked={has.every(Boolean)}
                  indeterminate={!has.every(Boolean) && has.some(Boolean)}
                  onChange={(e) => toggle(tag, (e.currentTarget as HTMLInputElement).checked)}
                />
                {tag}
              </label>
            );
          })}
          <input
            type="text"
            class="menu-add-tag"
            aria-label="Add a World tag"
            placeholder="Other tag…"
            value={draft}
            onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const tag = cleanTag(draft);
              if (tag && tag !== "*") toggle(tag, true);
              setDraft("");
            }}
          />
          <button
            class="menu-reset"
            disabled={!anyOwn}
            title={anyOwn ? "Remove the setting made here" : "Nothing is set here"}
            onClick={() => setComponentWorlds(scene, targets, undefined)}
          >
            Use default ({describe(active.inherited)})
          </button>
        </div>
      )}
    </span>
  );
}
