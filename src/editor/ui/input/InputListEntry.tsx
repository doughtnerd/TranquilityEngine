// One entry of the Input dialog's left list (ADR 0433): its name (an edit box while renaming), a count or note, and its menu.
import { useRef } from "preact/hooks";
import { useDraftText } from "../../widgets/draftText";

/** One entry of the left list: its name (an edit box while renaming), a count or note, and its menu. */
export function ListEntry(props: {
  label: string;
  meta: string;
  clash?: boolean;
  readOnlyEntry?: boolean;
  selected: boolean;
  editing: boolean;
  canRename: boolean;
  onSelect(): void;
  onMenu(at: { x: number; y: number } | Element): void;
  onEdit(): void;
  onCommit(name: string): void;
}) {
  const draft = useDraftText(props.label, (v) => props.onCommit(v.trim() === props.label ? "" : v.trim()));
  const input = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  if (!props.editing) focused.current = false;
  return (
    <li class={`input-entry${props.selected ? " selected" : ""}${props.clash ? " clash" : ""}`}>
      {props.editing ? (
        <input
          ref={(el) => {
            (input as { current: HTMLInputElement | null }).current = el;
            if (el && !focused.current) {
              focused.current = true;
              queueMicrotask(() => {
                el.focus();
                el.select();
              });
            }
          }}
          type="text"
          aria-label={`Rename ${props.label}`}
          spellcheck={false}
          {...draft.input}
        />
      ) : (
        <button
          class="input-entry-button"
          aria-current={props.selected ? "true" : undefined}
          onClick={props.onSelect}
          onContextMenu={(e) => {
            e.preventDefault();
            props.onSelect();
            props.onMenu({ x: e.clientX, y: e.clientY });
          }}
          onKeyDown={(e) => {
            if (e.key === "F2") {
              e.preventDefault();
              props.onEdit();
            } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              props.onMenu(e.currentTarget);
            }
          }}
        >
          <span class="input-entry-label">{props.label}</span>
          {props.clash && (
            <span class="input-entry-clash" title="A script and an asset both define this id; the asset's set is used">
              clash
            </span>
          )}
          <span class="input-entry-meta">{props.meta}</span>
        </button>
      )}
    </li>
  );
}
