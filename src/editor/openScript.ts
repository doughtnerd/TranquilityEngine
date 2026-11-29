// Opening a file in the Code panel (ADR 0030, 0534): the buffers' tab (code/codeBuffers.ts) plus the panel layout
// bringing the Code panel forward. It sits over both, so the buffers depend on no panel layout.
import { openScriptTab } from "./code/codeBuffers";
import { showPanel } from "./layout/store";

/** Open a file in the Code panel (as a new tab, or its existing one) and bring the panel forward; with `at`, put the cursor there. */
export function openScript(path: string, at?: { line: number; column: number }): void {
  openScriptTab(path, at);
  showPanel("code");
}
