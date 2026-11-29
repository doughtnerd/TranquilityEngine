// The Worlds panel (ADR 0032, 0062, 0382, 0526): the project's bootstrap as a node graph (`WorldsGraph.tsx`), the selected
// World's settings and systems (`WorldsDetails.tsx`) and the links list (`WorldsLinks.tsx`). The rules are the models
// under `src/editor/` (`worldsConfig.ts`, `worldsGraph.ts`, `worldsNodePositions.ts`); the parts edit through
// `worldsPanelEdit.tsx`.
import { usePanelHistory } from "../panelHistory";
import { useRef } from "preact/hooks";
import { listSystemCatalog } from "../../engine/core/systems";
import { currentProject, scriptsVersion } from "../state";
import { worlds } from "../worldsInstance";
import { addTemplate, addWorld, configOf, groupProblems, type WorldRef } from "../worldsConfig";
import { projectTickRate } from "../worldsGraph";
import { PROJECT_FILE } from "../projectPaths";
import "../graph/graph.css";
import "./worlds.css";
import { usePanelState } from "../widgets/panel/Panel";
import { ProjectSectionToolbar } from "./ProjectSectionToolbar";
import { EmptyState } from "../widgets/EmptyState";
import { edit, Problems, type PanelState, type Selection } from "./worldsPanelEdit";
import { GraphSection } from "./WorldsGraph";
import { Details } from "./WorldsDetails";
import { Links } from "./WorldsLinks";

/**
 * The project's start-up Worlds, Spawnable Worlds (`templates` in project.json) and links (ADR 0032,
 * 0062) as a graph, with the live connections drawn in during play, with each one's
 * settings and system checklist below it. Edits are saved to `project.json`'s `bootstrap`
 * section when they leave it valid; Ctrl/Cmd+Z undoes them while the panel has focus.
 */
export function WorldsPanel() {
  const root = useRef<HTMLDivElement>(null);
  usePanelHistory(root, worlds.history);
  const selection = usePanelState<Selection>("worlds.selection", { of: null, ref: null });
  worlds.version.value;
  scriptsVersion.value; // scripts define systems
  const project = currentProject.value;
  if (!project) return <EmptyState compact title="No project open" />;
  const session = worlds.open(project);
  const s: PanelState = { session, select: (ref) => (selection.value = { of: session, ref }) };
  const view = session.draft.view;
  if (view.kind === "code") {
    return (
      <EmptyState compact title={`This project starts its Worlds from a code bootstrap, ${view.path}. Edit that script to change them.`} />
    );
  }
  if (view.kind === "broken") {
    return (
      <div class="worlds-panel">
        <EmptyState compact title={`${PROJECT_FILE}'s bootstrap section can't be shown as a graph. Fix it in the Code panel:`} />
        <ul class="worlds-problems">{view.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      </div>
    );
  }

  const model = view.model;
  const catalog = listSystemCatalog();
  const problems = groupProblems(session.problems);
  const editable = project.canSave;
  let selected: WorldRef | null = selection.value.of === session ? selection.value.ref : { kind: "world" as const, index: 0 };
  if (selected && !configOf(model, selected)) selected = model.worlds.length ? { kind: "world", index: 0 } : null;

  return (
    <div class="worlds-panel" tabIndex={-1} ref={root}>
      <ProjectSectionToolbar
        session={session}
        noun="Worlds"
        class="worlds-toolbar"
        problemsNote="play mode won't start until they're fixed"
        saved={
          view.explicit
            ? { label: "Saved", title: "Matches project.json's bootstrap" }
            : { label: "Default bootstrap", title: "The project has no bootstrap, so it runs the default one: a single World. Your first edit writes it out." }
        }
      >
        <button disabled={!editable} title="Add a start-up World" onClick={() => edit(s, "Add World", addWorld(model), { kind: "world", index: model.worlds.length })}>
          + World
        </button>
        <button
          disabled={!editable}
          title="Add a Spawnable World: one that game code creates when it's needed, with Engine.createWorld"
          onClick={() => edit(s, "Add Spawnable World", addTemplate(model, "Spawnable"), { kind: "template", index: model.templates.length })}
        >
          + Spawnable World
        </button>
      </ProjectSectionToolbar>
      <div class="worlds-body">
        <GraphSection s={s} model={model} problems={problems} selected={selected} project={project} defaultRate={projectTickRate(project.settings.time?.fixedDeltaTime)} />
        {problems.general.length > 0 && <Problems list={problems.general} />}
        <fieldset class="worlds-fields" disabled={!editable}>
          {selected && <Details s={s} model={model} target={selected} problems={problems} catalog={catalog} project={project} />}
          <Links s={s} model={model} problems={problems} />
        </fieldset>
      </div>
    </div>
  );
}
