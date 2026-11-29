// What a Worlds panel copy edits through (ADR 0151, 0174, 0526), shared by its parts: the shell's Worlds section session
// and this copy's selection, the one edit path (an undo step, saved when valid), and the problems list.
import type { ProjectSectionSession } from "../projectSection";
import type { WorldRef, WorldsModel } from "../worldsConfig";
import { editedWorlds, type WorldsDraft } from "../worldsSection";

/**
 * What a Worlds panel copy edits through: the shell's Worlds section session (ADR 0151, shared by every copy) and this
 * copy's own selection (ADR 0174 view state).
 */
export interface PanelState {
  readonly session: ProjectSectionSession<WorldsDraft, string>;
  select(ref: WorldRef | null): void;
}

/**
 * This copy's selected World or template. It belongs to one session: a new session (after an outside edit, or
 * another project) selects the first World again.
 */
export interface Selection {
  readonly of: ProjectSectionSession<WorldsDraft, string> | null;
  readonly ref: WorldRef | null;
}

/** Make an edit: record it for undo and save it (if valid), selecting `selectRef` when given. */
export function edit(s: PanelState, label: string, model: WorldsModel, selectRef?: WorldRef | null): void {
  const session = s.session;
  if (session.draft.view.kind !== "graph" || !session.project.canSave) return;
  if (selectRef !== undefined) s.select(selectRef);
  void session.edit(label, editedWorlds(model));
}

export function Problems(props: { list: readonly string[] }) {
  return (
    <ul class="worlds-problems" role="list" aria-label="Problems">
      {props.list.map((p, i) => (
        <li key={i}>{p}</li>
      ))}
    </ul>
  );
}
