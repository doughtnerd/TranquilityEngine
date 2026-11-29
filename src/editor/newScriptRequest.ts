// The New Script question (ADR 0030, 0513): asked by `newScript.ts`, shown by `ui/NewScriptDialog.tsx`.
import { dialogRequest } from "./dialogRequest";
import type { ScriptKind } from "./scriptTemplates";

export interface NewScriptQuestion {
  /** The kinds to offer (the first is chosen to start with). */
  kinds: readonly ScriptKind[];
  /** Folder the script goes in, under `scripts/`. */
  folder: string;
  /** The project's scripts, to check the name against. */
  scripts: ReadonlyMap<string, string>;
}

/** The New Script dialog's question, for its view; null answers a cancel. */
export const newScriptRequest = dialogRequest<NewScriptQuestion, { kind: ScriptKind; name: string } | null>(null);

/** Ask for a new script's kind and name (ADR 0030). Resolves null if cancelled. */
export function askNewScript(question: NewScriptQuestion): Promise<{ kind: ScriptKind; name: string } | null> {
  return newScriptRequest.ask(question);
}
