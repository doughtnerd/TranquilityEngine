// The scene view's terrain tool (ADR 0689 §2, viewport tools ADR 0138, 0266): with Edit Terrain on in a Terrain's card,
// a press and drag on the terrain sculpts or paints with the card's brush (Shift turns Raise into Lower), a circle
// shows the brush on the surface, and Escape mid-stroke puts the stroke back. Each stroke is one step of the terrain
// history, which Undo and Redo use while the scene view has the focus and the tool is active.
import { effect } from "@preact/signals";
import type { GameObject } from "../../../engine";
import { componentAt, type EditorOverlay, viewport, viewportCanvas } from "../../../engine/editor";
import { Mat4 } from "../../../engine/core/math";
import { normalizeAssetPath } from "../../../engine/scene/Assets";
import type { World } from "../../../engine/core/World";
import { editor, providePanelHistory, theme, viewportColors, type ComponentEditMode, type ViewportToolContribution } from "../../../editor/sdk";
import { localHeightAt } from "../runtime/heightmap";
import { Terrain } from "../runtime/Terrain";
import type { TerrainData } from "../runtime/terrainData";
import { TerrainStroke } from "./terrainEditing";
import { rayHitTerrain } from "./terrainRay";
import { flush, terrainBrush, terrainHistory, TERRAIN_TOOL_ID, editingTerrain } from "./terrainSession";

/** The Terrain being edited in `world`, with its node's world matrix and loaded data, or null. */
function editedTerrain(world: World): { terrain: Terrain; node: GameObject; data: TerrainData; path: string } | null {
  const mode = editingTerrain.value;
  const node = editor.scene.selection.node();
  if (!mode || !node || node.world !== world || editor.scene.selection.active !== mode.key) return null;
  const terrain = componentAt(node, Terrain, mode.index);
  const data = terrain?._data ?? null;
  if (!terrain || !data || !terrain.terrain) return null;
  return { terrain, node, data, path: normalizeAssetPath(terrain.terrain) };
}

/** Where the canvas point (x, y) aims on the edited terrain, in its local metres, or null. */
function aim(world: World, edited: { node: GameObject; data: TerrainData }, x: number, y: number): [number, number, number] | null {
  const ray = viewport(world).rayAt(x, y);
  if (!ray) return null;
  const m = edited.node.transform ? world.worldMatrix(edited.node.entity) : null;
  const o = edited.node.entity * 16;
  let origin = [ray.origin[0], ray.origin[1], ray.origin[2]], dir = [ray.direction[0], ray.direction[1], ray.direction[2]];
  if (m) {
    const inv = new Float64Array(16);
    if (!Mat4.invert(inv, 0, m, o)) return null;
    origin = transform(inv, origin, 1);
    dir = transform(inv, dir, 0);
  }
  const s = edited.data.settings;
  return rayHitTerrain(edited.data.heights, s.size[0], s.size[1], s.height, origin, dir);
}

/** The brush circle on the surface, in world space. */
function brushOverlay(world: World, hover: [number, number, number] | null): EditorOverlay {
  const overlay: EditorOverlay = { lines: [], handles: [] };
  const edited = editedTerrain(world);
  if (!hover || !edited) return overlay;
  const { data, node } = edited;
  const s = data.settings;
  const m = node.transform ? world.worldMatrix(node.entity) : null, o = node.entity * 16;
  const scale = m ? Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!) || 1 : 1;
  const r = terrainBrush.value.radius / scale;
  const ring = (radius: number) => {
    const points: [number, number, number][] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const x = hover[0] + Math.cos(a) * radius, z = hover[2] + Math.sin(a) * radius;
      const p = [x, localHeightAt(data.heights, s.size[0], s.size[1], s.height, x, z) + 0.05, z];
      points.push((m ? transform(Array.from(m.subarray(o, o + 16)), p, 1) : p) as [number, number, number]);
    }
    return points;
  };
  const color = viewportColors(theme.value).handle;
  overlay.lines.push({ points: ring(r), closed: true, color });
  const inner = r * (1 - Math.min(Math.max(terrainBrush.value.falloff, 0), 1));
  if (inner > r * 0.05 && inner < r * 0.98) overlay.lines.push({ points: ring(inner), closed: true, color });
  return overlay;
}

export const terrainTool: ViewportToolContribution<ComponentEditMode> = {
  id: TERRAIN_TOOL_ID,
  editsComponents: {
    types: ["engine.Terrain"],
    label: "Edit Terrain",
    hint: "Sculpt and paint this terrain in the scene view with the brush below",
    stopHint: "Stop editing the terrain (the transform gizmo returns)",
  },
  install(view) {
    const { world } = view;
    let hover: [number, number, number] | null = null;
    view.overlay(() => brushOverlay(world, hover));
    view.onHover((p) => {
      const edited = p ? editedTerrain(world) : null;
      hover = edited && p ? aim(world, edited, p.x, p.y) : null;
    });
    view.onPress((p) => {
      if (p.button !== 0 || p.alt) return null;
      const edited = editedTerrain(world);
      if (!edited) return null;
      const at = aim(world, edited, p.x, p.y);
      if (!at) return null;
      const project = editor.project.current;
      if (!project?.canSave) {
        editor.messages.info("Terrain edits are saved to the project: open a project folder to sculpt.");
        return {};
      }
      const brush = terrainBrush.peek();
      const tool = brush.tool === "raise" && p.shift ? "lower" : brush.tool;
      const stroke = new TerrainStroke(edited.path, edited.data, brush, tool);
      stroke.moveTo(at[0], at[2]);
      hover = at;
      return {
        move(m) {
          const next = aim(world, edited, m.x, m.y);
          hover = next;
          if (next) stroke.moveTo(next[0], next[2]);
        },
        end() {
          const edit = stroke.finish();
          if (edit) terrainHistory.push(edit);
        },
        cancel(reason) {
          if (reason === "escape") stroke.revert();
          else {
            const edit = stroke.finish();
            if (edit) terrainHistory.push(edit);
          }
        },
      };
    });
    // While the tool is active, Undo and Redo in the scene view step through the terrain's strokes.
    const stop = effect(() => {
      if (!view.active.value) return;
      const canvas = viewportCanvas(world);
      if (!canvas) return;
      const unregister = providePanelHistory(canvas, terrainHistory);
      return () => {
        unregister();
        const edited = editedTerrain(world);
        if (edited) void flush(edited.path);
      };
    });
    view.setCursor(null);
    return stop;
  },
};

/** A point (w = 1) or a direction (w = 0) through the column-major matrix `m`. */
function transform(m: ArrayLike<number>, v: readonly number[], w: number): number[] {
  return [0, 1, 2].map((r) => m[r]! * v[0]! + m[4 + r]! * v[1]! + m[8 + r]! * v[2]! + m[12 + r]! * w);
}
