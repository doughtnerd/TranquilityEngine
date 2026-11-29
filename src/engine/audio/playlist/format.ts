/**
 * Playlists (ADR 0343): parse and write `*.playlist.json` (`myco.playlist@1`). The shapes are the contract in `types.ts`.
 *
 * The parse is lenient (bad values fall back to defaults with one problem line; it never throws) and canonical: every
 * field the contract has is filled, ids are unique, and the rules the runtime relies on hold:
 *
 * - a sample entry appears only in a Clip playlist: elsewhere it is wrapped in an embedded Clip (the editor's rule),
 *   with the per-use settings (volume, pitch, weight, x/y, at-zero-weight, curves) on the wrapper;
 * - a Clip playlist's entries are samples (others are dropped); a Clip plays its first sample (more are kept, as in the
 *   prototype, with a problem; none is a problem);
 * - a Switch map points at entries that exist, or null;
 * - a sequence clip names exactly one of `sample` / `playlist` / `generator`;
 * - a generator entry (ADR 0360) follows the sample rule: only in a Clip, wrapped in an embedded Clip elsewhere; its
 *   embedded generator is parsed by `generators/format.ts`; `gen:<param>` curve and automation targets are kept (the
 *   lint says when one does nothing);
 * - the type's own block (`queue` for a Queue…) is always there (defaults when missing); another type's block is kept
 *   when the file has one (switching type back and forth keeps its settings) and is null otherwise;
 * - limits, declared once in `PLAYLIST_LIMITS` (ADR 0306): over a limit, the rest is dropped with a problem.
 *
 * `playlistToJson` writes the canonical form in a stable key order, leaving out values equal to their defaults, so that
 * `parsePlaylist(playlistToJson(x)).playlist` deep-equals `x` for any parsed `x`.
 *
 * Pure; no plugin, no DOM.
 */
// ADR 0536: this module is the format's one interface; its parts are the limits and names (`limits.ts`), the defaults
// (`defaults.ts`), the parse (`parse.ts`) and the writer (`write.ts`). Importers keep these names from here.
export { CHANGE_WHEN, GEN_TARGET, isGenTarget, isPlaylistPath, PLAYLIST_LIMITS, TIME_INPUTS, VOICE_CURVE_TARGETS } from "./limits";
export {
  defaultAdsr, defaultBlend, defaultChange, defaultEntryUse, defaultPlayback, defaultQueue, defaultSequence, defaultSwitch, emptyPlaylist,
  emptyPlaylistBody,
} from "./defaults";
export { parsePlaylist, parsePlaylistBody } from "./parse";
export { entryToJson, formatPlaylist, playlistBodyToJson, playlistToJson } from "./write";
