// An inline Rename / Note editor at a point (the prototype's menu input; the Sample panel's markers and loops, ADR 0530).
import { useRef, useState } from "preact/hooks";
import { FloatingPortal } from "../../../editor/widgets/FloatingPortal";
import { usePopover } from "../../../editor/widgets/popover";

/** Enter keeps (Ctrl+Enter for a note), Escape drops, a press outside keeps. */
export function InlineEdit(props: { at: { x: number; y: number }; label: string; value: string; multiline?: boolean; onKeep(text: string): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(props.value);
  usePopover(ref, true, { anchor: props.at, focusFirst: true, onDismiss: (why) => (why === "outside" ? props.onKeep(text) : props.onClose()) });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (!props.multiline || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      props.onKeep(text);
    }
    e.stopPropagation();
  };
  return (
    <FloatingPortal>
      <div ref={ref} class="smp-popover smp-snm smp-inline-edit" role="dialog" aria-label={props.label}>
        <div class="smp-cap">{props.label}</div>
        {props.multiline ? (
          <textarea rows={4} value={text} aria-label={props.label} placeholder="Shown on hover" onInput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)} onKeyDown={keys} />
        ) : (
          <input value={text} aria-label={props.label} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} onKeyDown={keys} />
        )}
        <div class="smp-tci-line smp-muted">{props.multiline ? "Ctrl+Enter keeps · Esc drops" : "Enter keeps · Esc drops"}</div>
      </div>
    </FloatingPortal>
  );
}
