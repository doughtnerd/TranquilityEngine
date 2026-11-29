/**
 * The line a playlist's line entry plays now (ADR 0354 §5, 0355 §3): its key (the entry's own, else the play's `line`
 * option, else its dialogue event's decision), the file the key has in the current audio language's chain, and the
 * sample entry that plays it with the line entry's use settings; or why nothing plays.
 */
import type { LineEntry, SampleEntry } from "../../../../engine/audio/playlist/types";
import { argumentNames } from "../../../../engine/audio/dialogue/format";
import type { AudioReason } from "../backend";
import { warnOnce } from "../core/handle";
import { audioLanguage, noteMissingLanguage } from "../localisation/languageState";
import { dialogueEvent } from "../localisation/lineRegistry";
import { resolveLine } from "../localisation/lineResolve";
import { decideEvent, dialogueMemory } from "../dialogue/decideLine";

/** ADR 0354 §5: the line a line entry played: its key, file and the language it is in. */
export interface HeardLine {
  readonly key: string;
  readonly path: string;
  readonly language: string;
}

/** What resolving a line entry needs of its instance. */
export interface LineHost {
  /** The playlist's path (named in warnings). */
  readonly path: string;
  /** The play's `EventOptions.line` (a programmer entry's key). */
  readonly lineOption: unknown;
  /** A parameter's value as the game sees it (a dialogue event's arguments are the labelled ones of the same name). */
  parameter(name: string): number | string | undefined;
  random(): number;
  /** The instance's clock now (when the dialogue memory notes the line was spoken). */
  clock(): number;
}

/** A line entry's outcome: the sample it plays and the line heard, or the reason it plays nothing. */
export type LineOutcome = { readonly sample: SampleEntry; readonly line: HeardLine } | { readonly refusal: AudioReason };

/**
 * The line `entry` plays now. Its key is the entry's own, else (a programmer entry, `line: null`) the play's `line`
 * option, else (`{ event }`) its dialogue event's decision with arguments from the instance's labelled parameters of the
 * same name (local, then global). The file is the key's in the current audio language's chain.
 */
export function resolveLineEntry(entry: LineEntry, host: LineHost): LineOutcome {
  let key: string | null;
  let event: string | null = null;
  if (entry.line === null) {
    const option = host.lineOption;
    key = typeof option === "string" && option !== "" ? option : null;
    if (key === null) warnOnce(`playlist:line-option:${host.path}`, `[myco] ${host.path}: a line entry takes its key from the play's "line" option, and none was given; it plays nothing.`);
  } else if (typeof entry.line === "string") key = entry.line;
  else {
    event = entry.line.event;
    const found = dialogueEvent(event);
    if (!found) {
      warnOnce(`playlist:line-event:${host.path}:${event}`, `[myco] ${host.path}: the line entry's dialogue event "${event}" doesn't exist; it plays nothing.`);
      return { refusal: "unknownEvent" };
    }
    const args: Record<string, string> = {};
    for (const name of argumentNames(found.event)) {
      const v = host.parameter(name);
      if (typeof v === "string") args[name] = v;
    }
    const d = decideEvent(found.event, args, () => host.random());
    if ("none" in d) return { refusal: d.none };
    key = d.key;
  }
  if (key === null) return { refusal: "unknownLine" };
  const r = resolveLine(key);
  if (!r) {
    warnOnce(`playlist:line-key:${host.path}:${key}`, `[myco] ${host.path}: no line table has the line "${key}"; it plays nothing.`);
    return { refusal: "unknownLine" };
  }
  if (!r.file) {
    noteMissingLanguage(key, audioLanguage());
    return { refusal: "missingLanguage" };
  }
  if (event !== null) dialogueMemory.spoke(event, key, host.clock(), r.loc.line.once);
  const { kind: _kind, line: _line, ...use } = entry;
  return { sample: { kind: "sample", sample: r.file.path, trim: null, loop: "inherit", ...use }, line: { key, path: r.file.path, language: r.file.language } };
}
