// What outside `audio.json` names a bus or return (ADR 0344 "Names are identities"; ADR 0262, 0302): playlists'
// `output` (the playlist itself, embedded entries, Sequence tracks), line tables' `output` (ADR 0354 §5), legacy audio events' bus references (the engine's
// event reference module) and scenes' and prefabs' `AudioSource.output` and `AudioReverbZone.output` (component data
// and prefab overrides). `busRenameEdit` turns a rename into the project-wide edit the editor's project file module
// applies through each file's owner (`editProjectFiles`); `audio.json` itself is left to the Mixer's own edit.
// Pure: each rename returns the same value when nothing in it names `from`.
import { AUDIO_EVENT_SUFFIX } from "../../../engine/audio/retiredAudioEvent";
import { renameEventName } from "../../../engine/audio/migrate/legacy/eventReferences";
import { PLAYLIST_SUFFIX } from "../../../engine/audio/playlist/types";
import { LINES_SUFFIX } from "../../../engine/audio/localisation/types";
import { AUDIO_PROJECT_FILE } from "../../../engine/audio/project/types";
import type { ProjectFileEdit } from "../../../editor/projectFileEdits";
import { isRecord, mapObjects } from "../../jsonObjects";

/**
 * A playlist file's JSON with every `output` naming `from` renamed `to`: the playlist's own, embedded entries' and
 * Sequence tracks' (in a playlist, `output` only ever names a bus).
 */
export function renameBusInPlaylist(json: unknown, from: string, to: string): unknown {
  return mapObjects(json, (o) => (o.output === from ? { ...o, output: to } : o));
}

/** The components whose `output` field names a bus. */
export const BUS_OUTPUT_COMPONENTS: readonly string[] = ["engine.AudioSource", "engine.AudioReverbZone"];

/** A scene or prefab file's JSON with those components' `output` (and prefab overrides of it) renamed. */
export function renameBusInScene(json: unknown, from: string, to: string): unknown {
  return mapObjects(json, (o) => {
    // A component entry: { type, data }.
    if (typeof o.type === "string" && BUS_OUTPUT_COMPONENTS.includes(o.type) && isRecord(o.data) && o.data.output === from) return { ...o, data: { ...o.data, output: to } };
    // A prefab override: { target, component, field, value }.
    if (typeof o.component === "string" && BUS_OUTPUT_COMPONENTS.includes(o.component) && o.field === "output" && o.value === from) return { ...o, value: to };
    return o;
  });
}

/** An audio event file's JSON with its bus references renamed (the engine's event reference module). */
export const renameBusInEvent = (json: unknown, from: string, to: string): unknown => renameEventName(json, "bus", "global", from, to);

/** A line table's JSON (raw or parsed) with its `output` renamed (ADR 0354 §5: the bus its implicit Clips play on). */
const renameBusInLineTable = (json: unknown, from: string, to: string): unknown => (isRecord(json) && json.output === from ? { ...json, output: to } : json);

/**
 * The project-wide edit renaming bus or return `from` to `to` outside `audio.json`. The Mixer's delete confirm lists
 * the files it would change (`projectFileUsers`), so its users are the files routing to a bus.
 */
export function busRenameEdit(from: string, to: string): ProjectFileEdit {
  return {
    mentioned: (text) => text.includes(JSON.stringify(from)),
    scene: (file) => {
      const next = renameBusInScene(file, from, to);
      return next === file ? null : (next as typeof file);
    },
    settings: () => null,
    json: (json, path) => {
      const lower = path.toLowerCase();
      if (lower === AUDIO_PROJECT_FILE) return null;
      const next = lower.endsWith(PLAYLIST_SUFFIX) ? renameBusInPlaylist(json, from, to)
        : lower.endsWith(LINES_SUFFIX) ? renameBusInLineTable(json, from, to)
        : lower.endsWith(AUDIO_EVENT_SUFFIX) ? renameBusInEvent(json, from, to) : json;
      return next === json ? null : next;
    },
  };
}
