// What a playlist names of the Dialogue screen's (ADR 0354 §1 "a key rename rewrites every reference in playlists'
// `line` entries", ADR 0355 §3): a line entry's fixed key (`{ "line": "grunt_03" }`) or its dialogue event
// (`{ "line": { "event": "spotted" } }`). `lineRenameEdit` and `eventRenameEdit` turn a rename into the project-wide
// edit the editor's project file module applies through each playlist's owner (`editProjectFiles`, open documents and
// their history included); the dialogue files are the Dialogue screen's own edits. In a playlist, `line` is only ever
// a line entry's field, raw or parsed, so the walk works on both.
// Pure: each rename returns the same value when nothing in it names `from`.
import type { ProjectFileEdit } from "../../../editor/projectFileEdits";
import { PLAYLIST_SUFFIX } from "../../../engine/audio/playlist/types";
import { isRecord, mapObjects } from "../../jsonObjects";

/** A playlist's JSON with every line entry playing key `from` playing `to`. */
function renameLineInPlaylist(json: unknown, from: string, to: string): unknown {
  return mapObjects(json, (o) => (o.line === from ? { ...o, line: to } : o));
}

/** A playlist's JSON with every line entry deciding by dialogue event `from` deciding by `to`. */
function renameEventInPlaylist(json: unknown, from: string, to: string): unknown {
  return mapObjects(json, (o) => (isRecord(o.line) && o.line.event === from ? { ...o, line: { ...o.line, event: to } } : o));
}

const playlistEdit = (from: string, rename: (json: unknown) => unknown): ProjectFileEdit => ({
  mentioned: (text) => text.includes(JSON.stringify(from)),
  scene: () => null,
  settings: () => null,
  json: (json, path) => {
    if (!path.toLowerCase().endsWith(PLAYLIST_SUFFIX)) return null;
    const next = rename(json);
    return next === json ? null : next;
  },
});

/** The project-wide edit renaming line key `from` to `to` in playlists' line entries. */
export const lineRenameEdit = (from: string, to: string): ProjectFileEdit => playlistEdit(from, (json) => renameLineInPlaylist(json, from, to));

/** The project-wide edit renaming dialogue event `from` to `to` in playlists' line entries. */
export const eventRenameEdit = (from: string, to: string): ProjectFileEdit => playlistEdit(from, (json) => renameEventInPlaylist(json, from, to));
