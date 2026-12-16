// The planar reflection probe gizmo (ADR 0785 §1.1), a core viewport tool `myco.render.planar-probe` like the decal
// projector's (ADR 0395): every `PlanarReflectionProbe` in the edited scene is drawn as its mirror rectangle with the
// normal (+Z) as an arrow and the influence slab (`influenceDepth` either side) as a box, selected ones bright and the
// others dim. With "Edit Mirror" on (the Inspector card's header toggle, ADR 0266), the slab gets face handles: dragging
// ±X or ±Y resizes the mirror about its centre (`size`), ±Z sets `influenceDepth`, in one undo step through the component
// field write (ADR 0257), snapped like the transform gizmo. Editing is the tool's mode (ADR 0231), which the host ends
// on a transform tool, Escape, play, another tool, or another selection.
import type { ReadonlySignal } from "@preact/signals";
import { GameObject, PlanarReflectionProbe, type Engine } from "../engine";
import { type EditorOverlay, viewport } from "../engine/editor";
import type { ComponentEditMode, ViewportDrag, ViewportToolContext, ViewportToolContribution } from "./contributions";
import { PLANAR_PROBE, planarProbeFields, type PlanarProbeFields } from "./planarProbeShape";
import { writeComponentField } from "./componentField";
import * as shapeKit3d from "./shapeKit3d";
import { openScene, selectedNodes, selectedWorldNode, selection, type OpenScene } from "./state";
import { theme, viewportColors } from "./theme";
import { viewport as viewportSurface } from "./viewportSurface";

/** The tool's id: also its overlay id and its active-tool id. */
export const PLANAR_PROBE_TOOL_ID = "myco.render.planar-probe";
/** The component type the tool and its Edit Mirror toggle work on. */
export const PLANAR_PROBE_TYPE = "engine.PlanarReflectionProbe";

/** The tool's mode: which probe's handles show, non-null exactly while the tool is active. */
export const editingPlanarProbe: ReadonlySignal<ComponentEditMode | null> = viewportSurface.mode<ComponentEditMode>(PLANAR_PROBE_TOOL_ID);

// Mirrors in the colour of water and glass: bright when the node is selected, dim otherwise.
const MIRROR = 0x5ec8e5;
const MIRROR_DIM = 0x2f6272;

/** A probe's fields as the gizmo reads them. */
export const readPlanarProbe = (p: PlanarReflectionProbe): PlanarProbeFields => planarProbeFields(p.size.x, p.size.y, p.influenceDepth);

/** The probe being edited, if it's still there. */
function editedProbe(): { node: GameObject; probe: PlanarReflectionProbe; editing: ComponentEditMode } | null {
  const editing = editingPlanarProbe.value;
  const node = selectedWorldNode();
  if (!editing || !node?.transform || selection.value !== editing.key) return null;
  const probe = node.getComponents(PlanarReflectionProbe)[editing.index];
  return probe ? { node, probe, editing } : null;
}

/** What to draw this frame: every probe's mirror, slab and normal in the edited scene, handles for the one being edited. */
function probeOverlay(engine: Engine): EditorOverlay {
  const overlay: EditorOverlay = { lines: [], handles: [] };
  const selected = new Set(selectedNodes().map((s) => s.node));
  for (const probe of GameObject.findObjectsOfType(PlanarReflectionProbe)) {
    const node = probe.node;
    if (!node.transform || !engine.world.inEditMode(node.entity)) continue;
    const on = selected.has(node);
    for (const points of PLANAR_PROBE.wire(readPlanarProbe(probe), shapeKit3d.pose3DOf(node))) overlay.lines.push({ points, closed: false, color: on ? MIRROR : MIRROR_DIM });
  }
  const edited = editedProbe();
  if (edited) {
    const handle = viewportColors(theme.peek()).handle; // the theme's accent
    for (const [id, position] of Object.entries(PLANAR_PROBE.handles(readPlanarProbe(edited.probe), shapeKit3d.pose3DOf(edited.node)))) overlay.handles.push({ id, position, color: handle });
  }
  return overlay;
}

/** The scene view's planar probe tool: mirrors, slabs and normals, and face handles on the one being edited. */
export const planarProbeTool: ViewportToolContribution<ComponentEditMode> = {
  id: PLANAR_PROBE_TOOL_ID,
  editsComponents: {
    types: [PLANAR_PROBE_TYPE],
    label: "Edit Mirror",
    hint: "Show handles in the viewport: drag a side of the mirror to resize it about its centre, or a face of the slab to set how far off the mirror it reaches",
    stopHint: "Stop editing the mirror (handles hide, the transform gizmo returns)",
  },
  install(view) {
    const { engine, world } = view;
    view.overlay(() => probeOverlay(engine), { kind: "other" });
    view.onPress((p) => {
      if (p.button !== 0) return null;
      const edited = editedProbe();
      const open = openScene.peek();
      if (!edited || !open) return null;
      const handle = viewport(world).pickOverlayHandle(p.x, p.y);
      if (!handle) return null;
      return startProbeDrag(view, open, p, handle, edited.node, edited.probe, edited.editing) ?? {};
    });
  },
};

/** Press on a face handle: the kit's axis drag, its `size` / `influenceDepth` patch written, snapped and tidied. */
function startProbeDrag(view: ViewportToolContext<ComponentEditMode>, scene: OpenScene, press: { x: number; y: number }, handle: string, node: GameObject, probe: PlanarReflectionProbe, editing: ComponentEditMode): ViewportDrag | null {
  const ray0 = viewport(view.world).rayAt(press.x, press.y);
  if (!ray0) return null;
  const drag = shapeKit3d.axisDrag(PLANAR_PROBE, readPlanarProbe(probe), shapeKit3d.pose3DOf(node), handle, ray0);
  if (!drag) return null;
  const place = { scene, path: editing.key.split("/"), type: PLANAR_PROBE_TYPE, index: editing.index };
  const tidied = (v: unknown): unknown => (typeof v === "number" ? shapeKit3d.tidy(view.snap(v)) : Array.isArray(v) ? v.map(tidied) : v);
  return view.gesture("Resize planar reflection probe", {
    move: (p) => {
      const patch = drag(viewport(view.world).rayAt(p.x, p.y), p.alt);
      if (!patch) return;
      for (const [field, value] of Object.entries(patch)) void writeComponentField(place, field, tidied(value));
    },
  });
}
