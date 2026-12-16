// The planar reflection probe gizmo as a viewport tool (ADR 0785 §1.1): the overlay (mirror, slab and normal; bright
// when selected), its Edit toggle, and handle drags written through the editor's undoable field writes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, PlanarReflectionProbe } from "../engine";
import type { EditorOverlay } from "../engine/editor";
import { AddComponent, SetField } from "./document";
import { componentHeaderActions, viewportTools } from "./contributions";
import { PLANAR_PROBE_TOOL_ID, PLANAR_PROBE_TYPE, planarProbeTool } from "./planarProbeGizmo";
import { openSceneFile } from "./project";
import { editor } from "./sdk";
import { DEMO_SCENE, demoAssets, demoSettings, insertNew, sceneViewTools, type SceneViewCanvas } from "./testing";
import type { FakeRenderSurface } from "../engine/render/fakeViewport";
import { registerCoreViewportTools } from "./viewportTools.builtin";

const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 5));
const select = (key: string | null) => editor.scene.selection.set(key ? [key] : []);
/** Edit a probe, as the Edit Mirror toggle does. */
const editProbe = (key: string) => editor.viewport.enter(PLANAR_PROBE_TOOL_ID, { key, type: PLANAR_PROBE_TYPE, index: 0 });

describe("the core viewport tools", () => {
  it("register the planar probe tool with its Edit Mirror toggle, and remove both again", () => {
    const undo = registerCoreViewportTools();
    expect(viewportTools.get(PLANAR_PROBE_TOOL_ID)).toBe(planarProbeTool);
    const toggles = componentHeaderActions.list().filter((a) => a.id === `${PLANAR_PROBE_TOOL_ID}:edit`);
    expect(toggles).toHaveLength(1);
    expect([...(toggles[0]!.types as ReadonlySet<string>)]).toEqual([PLANAR_PROBE_TYPE]);
    expect(planarProbeTool.editsComponents?.label).toBe("Edit Mirror");
    undo();
    expect(viewportTools.get(PLANAR_PROBE_TOOL_ID)).toBeUndefined();
    expect(componentHeaderActions.list().some((a) => a.id === `${PLANAR_PROBE_TOOL_ID}:edit`)).toBe(false);
  });
});

describe("the planar probe tool", () => {
  let engine: Engine;
  let dispose: () => void;
  let surface: FakeRenderSurface;
  let canvas: SceneViewCanvas;
  let drawn: () => EditorOverlay;

  beforeEach(async () => {
    engine = await Engine.create({ headless: true, kind: "editor", project: demoSettings(), assets: demoAssets() });
    openSceneFile(engine, DEMO_SCENE);
    // The fake surface's fixed camera looks along +z: the canvas point (400 + 100x, 300 - 100y) is the world point (x, y).
    const unregister = registerCoreViewportTools();
    const view = sceneViewTools(engine);
    surface = view.surface;
    canvas = view.canvas;
    drawn = view.overlay;
    dispose = () => (view.stop(), unregister());
  });

  afterEach(() => {
    dispose();
    editor.viewport.leave(PLANAR_PROBE_TOOL_ID);
    select(null);
    engine.dispose();
  });

  type Pointer = { x: number; y: number };
  const pointer = (type: string, p: Pointer) => canvas.dispatchEvent(Object.assign(new Event(type), { clientX: p.x, clientY: p.y, button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 }));
  const drag = (press: Pointer, moves: Pointer[]) => {
    pointer("pointerdown", press);
    for (const m of moves) pointer("pointermove", m);
    pointer("pointerup", moves.at(-1) ?? press);
  };
  const handleAt = (id: string): Pointer => {
    const [x, y] = surface.adapter.worldToCanvas(drawn().handles.find((h) => h.id === id)!.position);
    return { x, y };
  };
  const world = (x: number, y: number): Pointer => ({ x: 400 + 100 * x, y: 300 - 100 * y });
  /** The probe as the live scene has it now: undo and redo rebuild the node, so a held reference goes stale. */
  const live = (scene: ReturnType<typeof probeNode>["scene"], id: string) => scene.sync.nodeFor(id)!.getComponent(PlanarReflectionProbe)!;

  /** A node at the origin with a probe: a 4 x 2 mirror, depth 1. */
  function probeNode(data: Record<string, unknown> = {}) {
    const scene = editor.scene.peekOpen()!;
    const id = insertNew(scene, "empty", { position: [0, 0, 0] });
    scene.stack.execute(new AddComponent(id, { type: PLANAR_PROBE_TYPE, data: { size: [4, 2], influenceDepth: 1, ...data } }));
    return { scene, id, probe: scene.sync.nodeFor(id)!.getComponent(PlanarReflectionProbe)! };
  }

  it("draws every probe: the mirror loop, twelve slab edges and the normal's five strokes, bright when selected", () => {
    const { id } = probeNode();
    const dim = drawn();
    expect(dim.lines.length).toBe(1 + 12 + 5);
    select(id);
    const bright = drawn();
    expect(bright.lines.length).toBe(18);
    expect(bright.lines[0]!.color).not.toBe(dim.lines[0]!.color);
    expect(bright.handles).toEqual([]); // handles only while editing
  });

  it("draws no slab at depth 0, and follows the fields", () => {
    const { scene, id } = probeNode({ influenceDepth: 0 });
    expect(drawn().lines.length).toBe(1 + 5);
    scene.stack.execute(new SetField(id, PLANAR_PROBE_TYPE, "influenceDepth", 2));
    expect(drawn().lines.length).toBe(18);
  });

  it("shows the six face handles while editing, on the mirror's sides and the slab's faces", () => {
    const { scene, id } = probeNode();
    select(id);
    editProbe(id);
    const handles = drawn().handles;
    expect(handles.map((h) => h.id).sort()).toEqual(["x+", "x-", "y+", "y-", "z+", "z-"]);
    close(handles.find((h) => h.id === "x+")!.position, [2, 0, 0]);
    close(handles.find((h) => h.id === "y-")!.position, [0, -1, 0]);
    close(handles.find((h) => h.id === "z+")!.position, [0, 0, 1]);
    scene.stack.execute(new SetField(id, PLANAR_PROBE_TYPE, "size", [8, 2]));
    close(drawn().handles.find((h) => h.id === "x+")!.position, [4, 0, 0]);
  });

  it("drags a side: the size follows about the centre, and one undo restores it", () => {
    const { scene, id } = probeNode();
    select(id);
    editProbe(id);
    pointer("pointerdown", handleAt("x+"));
    pointer("pointermove", world(3, 0));
    expect(live(scene, id).size.x).toBeCloseTo(6, 6);
    expect(live(scene, id).size.y).toBe(2);
    pointer("pointerup", world(3, 0));
    expect(scene.stack.undoLabel).toBe("Resize planar reflection probe");
    scene.stack.undo();
    expect(live(scene, id).size.x).toBeCloseTo(4, 6);
    scene.stack.redo();
    expect(live(scene, id).size.x).toBeCloseTo(6, 6);
  });

  it("drags the top side for the height, and the left side for the width, both about the centre", () => {
    const { scene, id } = probeNode();
    select(id);
    editProbe(id);
    drag(handleAt("y+"), [world(0, 2.5)]);
    expect(live(scene, id).size.y).toBeCloseTo(5, 6);
    drag(handleAt("x-"), [world(-4, 0)]);
    expect(live(scene, id).size.x).toBeCloseTo(8, 6);
  });

  it("sets the influence depth from a slab face turned to show along the canvas, never below 0", () => {
    const { scene, id } = probeNode();
    scene.stack.execute(new SetField(id, "engine.Transform", "rotation", [90, 0, 0]));
    select(id);
    editProbe(id);
    const from = handleAt("z+");
    const d = Math.hypot(from.x - 400, from.y - 300);
    expect(d).toBeCloseTo(100, 4); // depth 1 is a metre from the centre
    drag(from, [{ x: 400 + ((from.x - 400) / d) * 250, y: 300 + ((from.y - 300) / d) * 250 }]);
    expect(live(scene, id).influenceDepth).toBeCloseTo(2.5, 4);
    drag(handleAt("z+"), [{ x: 400, y: 300 }]);
    expect(live(scene, id).influenceDepth).toBe(0);
  });

  it("does nothing on a press outside a handle, and takes none when the probe isn't being edited", () => {
    const { scene, id } = probeNode();
    select(id);
    const undo = scene.stack.undoLabel;
    drag(world(2, 0), [world(3, 0)]); // not editing: the press goes to selection and the gizmo
    expect(live(scene, id).size.x).toBe(4);
    editProbe(id);
    drag(world(1.2, 0.3), [world(5, 0)]);
    expect(live(scene, id).size.x).toBe(4);
    expect(scene.stack.undoLabel).toBe(undo);
  });
});
