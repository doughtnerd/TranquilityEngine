// The editor's plugin set (ADR 0144): one set for the whole editor, driving both halves (the runtime
// activator and the editor activator, this host's two adapters). The editor applies it at boot with the
// first-party plugins and nothing disabled, when a project opens (first-party before its code loads,
// then first- and third-party once it has), when the project's `plugins` setting changes, on every
// script reload, before Play, and when the project closes (third-party plugins go). Applying again is
// cheap: unchanged halves stay. Editor code only.
import { errorStatus } from "../messages";
import { parseLayout } from "../layout/model";
import { registeredPanels } from "../layout/registeredPanels";
import { layout } from "../layout/store";
import type { EditorPlugin } from "../sdk/plugins";
import { status } from "../state";
import { EDITOR_PLUGINS } from "../../plugins/editor";
import { editorActivator } from "../../plugins/editorActivator";
import { pluginNotices } from "../../plugins/pluginNotices";
import { createPluginSet, type ApplyResult, type PluginSetProblem, type SetPlugin } from "../../plugins/pluginSet";
import { RUNTIME_PLUGINS } from "../../plugins/runtime";
import { runtimeActivator, type RuntimePlugin } from "../../plugins/runtimeContext";

/** A plugin as the editor's set takes it. */
export type EditorSetPlugin = SetPlugin<RuntimePlugin, EditorPlugin>;

const editorPlugins = createPluginSet<RuntimePlugin, EditorPlugin>({ runtime: runtimeActivator, editor: editorActivator });

/**
 * The first-party plugins: runtime halves in `RUNTIME_PLUGINS`' order (render features and systems
 * break ties by it), editor halves in `EDITOR_PLUGINS`' order (panels, settings sections).
 */
export const firstPartyPlugins = (): EditorSetPlugin[] => [...RUNTIME_PLUGINS.map((p) => ({ manifest: p.manifest, runtime: p })), ...EDITOR_PLUGINS.map((p) => ({ manifest: p.manifest, editor: p }))];

/** The open project's loaded third-party plugins (`thirdPartyEditor.ts` hands them over), kept for re-applying. */
let thirdParty: readonly EditorSetPlugin[] = [];

export interface EditorApplyOptions {
  /** The open project's third-party plugins, replacing the ones kept from the last apply (`[]` when it closes). */
  readonly thirdParty?: readonly EditorSetPlugin[];
  /** Leave runtime halves as they are (during Play: the game keeps its plugins until Stop). */
  readonly keepRuntime?: boolean;
  /**
   * "live": check the open layout against the panels now registered (a newly registered panel nobody has seen is added;
   * a panel whose plugin is off keeps its place). The saved layout is read from storage only at boot (`editorBoot.ts`).
   */
  readonly layout?: "live";
}

/**
 * Make the enabled plugins' halves (per `disabled`, `project.json`'s `plugins.disabled`) the active
 * ones: the first-party plugins and the open project's third-party ones. A plugin that fails is rolled
 * back and the rest still start; the result lists the problems for the caller to show.
 */
export function applyEditorPlugins(disabled: Iterable<string> | undefined, options: EditorApplyOptions = {}): ApplyResult {
  if (options.thirdParty) thirdParty = options.thirdParty;
  const result = editorPlugins.apply({ plugins: [...firstPartyPlugins(), ...thirdParty], disabled, host: { editor: true }, keepRuntime: options.keepRuntime });
  for (const p of result.problems) console.error(`[editor] ${p.message}`);
  pluginNotices.value = result.notices;
  if (options.layout === "live") layout.value = parseLayout(layout.value, registeredPanels()) ?? layout.value;
  return result;
}

/**
 * A project opens: the previous project's third-party plugins go and the first-party plugins follow its
 * `plugins.disabled` (its code then loads, with its third-party plugins). The panel layout stays as the
 * session left it, checked against the panels now registered; it is never read from storage again.
 */
export function applyProjectPlugins(disabled: Iterable<string> | undefined): ApplyResult {
  return applyEditorPlugins(disabled, { thirdParty: [], layout: "live" });
}

/** Show plugin problems in the status bar (when no script load reports them with the script problems). */
export function reportPluginProblems(problems: readonly PluginSetProblem[]): void {
  if (problems.length === 0) return;
  const text = problems.map((p) => p.message).join("; ");
  status.value = errorStatus(problems.length === 1 ? "A plugin failed to activate" : `${problems.length} plugins failed to activate`, new Error(text));
}

/** Whether the editor's set has the plugin's `half` (default: either) active. */
export const isEditorPluginActive = (name: string, half?: "runtime" | "editor"): boolean => editorPlugins.isActive(name, half);
