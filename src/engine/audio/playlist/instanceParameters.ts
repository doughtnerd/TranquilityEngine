/**
 * The local parameters an instance of a playlist has (ADR 0343): the root's, then those of its embedded playlists (depth
 * first) that the root and earlier ones don't name; the first definition of a name wins. One rule for the runtime
 * (which keeps the first `MAX_LOCAL_PARAMETERS` of them as slots) and the lint (which checks second inputs against them).
 */
import type { ParameterDef } from "../parameters";
import type { PlaylistBody } from "./types";

/** Nesting deeper than this isn't walked (a guard; the format nests far less). */
const MAX_DEPTH = 16;

/** The parameter definitions an instance of `root` reads as its own, by name, in slot order. */
export function instanceParameters(root: PlaylistBody): Map<string, ParameterDef> {
  const out = new Map<string, ParameterDef>();
  const walk = (b: PlaylistBody, depth: number): void => {
    for (const def of b.parameters) if (!out.has(def.name)) out.set(def.name, def);
    if (depth > MAX_DEPTH) return;
    for (const e of b.entries) if (e.kind === "embedded") walk(e.embedded, depth + 1);
  };
  walk(root, 0);
  return out;
}
