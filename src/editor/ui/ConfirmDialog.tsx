// The confirm dialog (ADR 0349 kit): a question in `KitDialog` (header band with × close, footer with Cancel then the
// confirm button), an optional list and checkbox.
import { useEffect, useRef, useState } from "preact/hooks";
import { confirmRequest } from "../confirm";
import { confirmsDialog } from "../widgets/dialogKeys";
import { KitDialog } from "../widgets/KitDialog";

/** The confirm dialog: shows `confirmInEditor`'s question (`confirm.ts`). */
export function ConfirmDialog() {
  const p = confirmRequest.current.value;
  const [option, setOption] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setOption(false);
    confirm.current?.focus();
  }, [p]);
  if (!p) return null;
  const close = (ok: boolean) => confirmRequest.answer({ ok, option: ok && option });
  return (
    <KitDialog
      role="alertdialog"
      title={p.title}
      onClose={() => close(false)}
      onKeyDown={(e) => {
        // Enter from the checkbox confirms, as in the other form dialogs; on a button it presses that button.
        if (!confirmsDialog(e)) return;
        e.preventDefault();
        close(true);
      }}
      buttons={
        <>
          <button onClick={() => close(false)}>{p.cancelLabel ?? "Cancel"}</button>
          <button ref={confirm} class={p.danger === false ? "primary" : "danger"} onClick={() => close(true)}>
            {p.confirmLabel}
          </button>
        </>
      }
    >
      <p class="kit-dialog-message">{p.message}</p>
      {p.items && p.items.length > 0 && (
        <ul class="dialog-items">
          {p.items.map((item, i) => (
            <li key={item}>
              {p.onItem ? (
                <button
                  class="dialog-item-link"
                  onClick={() => {
                    confirmRequest.answer({ ok: false, option });
                    p.onItem!(i);
                  }}
                >
                  {item}
                </button>
              ) : (
                item
              )}
            </li>
          ))}
        </ul>
      )}
      {p.optionLabel && (
        <label class="dialog-option">
          <input type="checkbox" checked={option} onChange={(e) => setOption((e.currentTarget as HTMLInputElement).checked)} />
          {p.optionLabel}
        </label>
      )}
    </KitDialog>
  );
}
