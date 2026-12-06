// The terrain editor's shared state (ADR 0689 §2): the brush (kept between sessions), the one terrain history, and
// writing a terrain's files a moment after its last change. The Terrain card and the scene view's terrain tool both
// use it.
import { editor, persisted, type ComponentEditMode } from "../../../editor/sdk";
import { DEFAULT_TERRAIN_BRUSH, saveTerrain, TerrainHistory, TERRAIN_TOOLS, type TerrainBrushSettings, type TerrainEdit } from "./terrainEditing";
import type { TerrainData } from "../runtime/terrainData";

/** The terrain tool's id: also its overlay id and its active-tool id. */
export const TERRAIN_TOOL_ID = "myco.terrain.edit";

/** The terrain being edited: the tool's mode while it is active (the card's Edit Terrain toggle enters it). */
export const editingTerrain = editor.viewport.mode<ComponentEditMode>(TERRAIN_TOOL_ID);

const validBrush = (v: unknown): boolean => {
  const b = v as Partial<TerrainBrushSettings> | null;
  return !!b && typeof b === "object" && TERRAIN_TOOLS.some((t) => t.id === b.tool) && [b.radius, b.strength, b.falloff, b.layer, b.target].every((n) => typeof n === "number" && Number.isFinite(n));
};

/** The brush, as the Terrain card sets it. */
export const terrainBrush = persisted<TerrainBrushSettings>("myco.terrain.brush", DEFAULT_TERRAIN_BRUSH, validBrush);

/** Change some of the brush's settings. */
export function setBrush(patch: Partial<TerrainBrushSettings>): void {
  terrainBrush.value = { ...terrainBrush.peek(), ...patch };
}

/** How long after a terrain's last change its files are written. */
const SAVE_DELAY_MS = 400;

interface Pending {
  data: TerrainData;
  heights: boolean;
  splat: boolean;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, Pending>();

/** Write `path`'s changed files soon (one write for a burst of strokes, undos and redos). */
function scheduleSave(edit: TerrainEdit): void {
  const was = pending.get(edit.path);
  if (was) clearTimeout(was.timer);
  const p: Pending = {
    data: edit.data,
    heights: (was?.heights ?? false) || !!edit.heights || !!edit.replaced,
    splat: (was?.splat ?? false) || !!edit.splat || !!edit.replaced,
    timer: setTimeout(() => void flush(edit.path), SAVE_DELAY_MS),
  };
  pending.set(edit.path, p);
}

/** Write `path`'s pending files now. */
export async function flush(path: string): Promise<void> {
  const p = pending.get(path);
  if (!p) return;
  pending.delete(path);
  clearTimeout(p.timer);
  const project = editor.project.current;
  if (!project) return;
  try {
    await saveTerrain(project, path, p.data, { heights: p.heights, splat: p.splat });
  } catch (err) {
    editor.messages.failed(`Couldn't save the terrain ${path}`, err);
  }
}

/** Every terrain stroke, undo and redo, written to the project a moment after the last. */
export const terrainHistory = new TerrainHistory(scheduleSave);
