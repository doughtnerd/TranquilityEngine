// The editor's confirm question (ADR 0513): asked by app code, shown by `ui/ConfirmDialog.tsx` (the ADR 0349 kit
// dialog, which can hold a checkbox where native dialogs can't).
import { dialogRequest } from "./dialogRequest";

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Listed under the message (e.g. what will change). */
  items?: string[];
  confirmLabel: string;
  /** Default "Cancel". */
  cancelLabel?: string;
  /** Show the confirm button as destructive (default true). */
  danger?: boolean;
  /** A checkbox under the list, e.g. "Don't ask again"; its state comes back as `option`. */
  optionLabel?: string;
  /** Makes the items links: clicking one cancels the dialog (keeping the checkbox's state) and calls this with its index. */
  onItem?: (index: number) => void;
}

export interface ConfirmResult {
  ok: boolean;
  option: boolean;
}

/** The confirm dialog's question, for its view. */
export const confirmRequest = dialogRequest<ConfirmOptions, ConfirmResult>({ ok: false, option: false });

/**
 * Ask in an in-editor dialog. Resolves when the user confirms (Enter or the button) or cancels (Escape, Cancel, or
 * clicking outside).
 */
export function confirmInEditor(options: ConfirmOptions): Promise<ConfirmResult> {
  return confirmRequest.ask(options);
}
