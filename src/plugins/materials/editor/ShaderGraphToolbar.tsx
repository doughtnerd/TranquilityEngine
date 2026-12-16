// The Shader Graph panel's toolbar (ADR 0046, 0117, 0526): the graph's target, surface and sides, the preview shapes, and
// the panel's buttons. It renders its props and calls the graph edits it's given.
import type { GraphNode, NodePreviewShape, ShaderGraph } from "../../../engine/scene/shaderGraph";
import { NODE_PREVIEW_SHAPES } from "../../../engine/scene/shaderGraph";
import { RENDER_PRIORITY_MAX, RENDER_PRIORITY_MIN, type SurfaceBlendMode } from "../../../engine/scene/surfaceSettings";
import { editor } from "../../../editor/sdk";
import { setGraphOptions, setGraphPreviewShape, setNodePreviewShape } from "./shaderGraph/graphEdit";
import { createMaterialForGraph } from "./shaderGraphAssets";
import { GRAPH_TARGET_LABELS } from "./graphTargets";
import { REACTIVE_HINT } from "./surfaceHints";

export interface ShaderGraphToolbarProps {
  path: string;
  graph: ShaderGraph;
  readOnly: boolean;
  commit(g: ShaderGraph): void;
  /** The one selected node, if one is. */
  selectedNode: GraphNode | undefined;
  findOpen: boolean;
  toggleFind(): void;
  canUndo: boolean;
  canRedo: boolean;
  undo(): void;
  redo(): void;
  addNode(): void;
  canGroup: boolean;
  group(): void;
  addNote(): void;
  frameAll(): void;
  showPreview: boolean;
  setShowPreview(on: boolean): void;
  showCode: boolean;
  setShowCode(on: boolean): void;
  maximized: boolean;
  setMaximized(on: boolean): void;
}

export function ShaderGraphToolbar(props: ShaderGraphToolbarProps) {
  const { path, graph, readOnly, commit, selectedNode, showPreview, showCode, maximized } = props;
  const sub = !!graph.subgraph;
  /** A fog graph (ADR 0676) has no surface or sides, and compiles to KSL. */
  const fog = !sub && graph.target === "fog";
  return (
  <div class="sg-toolbar">
    <span class="sg-name" title={path}>
      {editor.assets.fileName(path)}
    </span>
    {sub && <span class="sg-kind">Sub Graph</span>}
    {!sub && (
      <>
    <label>
      Target{" "}
      <select aria-label="Target" disabled={readOnly} value={graph.target} onChange={(e) => commit(setGraphOptions(graph, { target: (e.currentTarget as HTMLSelectElement).value as ShaderGraph["target"] }))}>
        {Object.entries(GRAPH_TARGET_LABELS).map(([t, label]) => (
          <option key={t} value={t}>
            {label}
          </option>
        ))}
      </select>
    </label>
    {!fog && (
      <>
    <label>
      Surface{" "}
      <select aria-label="Surface" disabled={readOnly} value={graph.surface} onChange={(e) => commit(setGraphOptions(graph, { surface: (e.currentTarget as HTMLSelectElement).value as ShaderGraph["surface"] }))}>
        <option value="opaque">Opaque</option>
        <option value="cutout">Cutout</option>
        <option value="transparent">Transparent</option>
      </select>
    </label>
    {graph.surface === "transparent" && (
      <>
    <label title="How the surface combines with what is behind it">
      Blend{" "}
      <select aria-label="Blend Mode" disabled={readOnly} value={graph.blendMode} onChange={(e) => commit(setGraphOptions(graph, { blendMode: (e.currentTarget as HTMLSelectElement).value as SurfaceBlendMode }))}>
        <option value="alpha">Alpha</option>
        <option value="premultiplied">Premultiplied</option>
        <option value="additive">Additive</option>
        <option value="multiply">Multiply</option>
      </select>
    </label>
    <label title="Pixels at or above the Alpha Clip also write depth and cast shadows">
      <input type="checkbox" aria-label="Depth Prepass" disabled={readOnly} checked={graph.depthPrepass} onChange={(e) => commit(setGraphOptions(graph, { depthPrepass: (e.currentTarget as HTMLInputElement).checked }))} /> Depth Prepass
    </label>
    {!graph.depthPrepass && (
      <label title="Draws the back faces first, then the front faces, so glass and water show their far side behind their near side. Not with a depth prepass">
        <input type="checkbox" aria-label="Back Then Front" disabled={readOnly} checked={graph.backThenFront} onChange={(e) => commit(setGraphOptions(graph, { backThenFront: (e.currentTarget as HTMLInputElement).checked }))} /> Back Then Front
      </label>
    )}
      </>
    )}
    <label title="Sorts the surface within its render queue before distance: higher draws later (-128 to 127)">
      Priority{" "}
      <input
        type="number"
        style={{ width: "4.5em" }}
        step={1}
        min={RENDER_PRIORITY_MIN}
        max={RENDER_PRIORITY_MAX}
        aria-label="Render Priority"
        disabled={readOnly}
        value={graph.renderPriority}
        onChange={(e) => {
          const v = Number((e.currentTarget as HTMLInputElement).value);
          if (Number.isFinite(v)) commit(setGraphOptions(graph, { renderPriority: v }));
        }}
      />
    </label>
    <label title={REACTIVE_HINT}>
      Reactive{" "}
      <input
        type="number"
        style={{ width: "4.5em" }}
        step={0.05}
        min={0}
        max={1}
        aria-label="Reactive"
        disabled={readOnly}
        value={graph.reactive}
        onChange={(e) => {
          const v = Number((e.currentTarget as HTMLInputElement).value);
          if (Number.isFinite(v)) commit(setGraphOptions(graph, { reactive: v }));
        }}
      />
    </label>
    <label>
      <input type="checkbox" aria-label="Double Sided" disabled={readOnly} checked={graph.doubleSided} onChange={(e) => commit(setGraphOptions(graph, { doubleSided: (e.currentTarget as HTMLInputElement).checked }))} /> Double Sided
    </label>
      </>
    )}
      </>
    )}
    {/* A fog graph's nodes have no previews (they read what only the fog's media pass has). */}
    {!fog && (
    <label>
      Previews{" "}
      <select aria-label="Node preview shape" title="The shape node previews are drawn on" disabled={readOnly} value={graph.previewShape ?? "quad"} onChange={(e) => commit(setGraphPreviewShape(graph, (e.currentTarget as HTMLSelectElement).value as NodePreviewShape))}>
        {NODE_PREVIEW_SHAPES.map((m) => (
          <option key={m} value={m}>
            {m[0]!.toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>
    </label>
    )}
    {!fog && selectedNode && selectedNode.type !== "output" && selectedNode.type !== "property" && (
      <label>
        Selected{" "}
        <select aria-label="Selected node preview shape" title="The shape this node's preview is drawn on" disabled={readOnly} value={selectedNode.previewShape ?? ""} onChange={(e) => commit(setNodePreviewShape(graph, selectedNode.id, ((e.currentTarget as HTMLSelectElement).value || null) as NodePreviewShape | null))}>
          <option value="">Graph default</option>
          {NODE_PREVIEW_SHAPES.map((m) => (
            <option key={m} value={m}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </option>
          ))}
        </select>
      </label>
    )}
    <span class="sg-spacer" />
    <button title="Find in this graph (Ctrl+F)" aria-pressed={props.findOpen} onClick={props.toggleFind}>
      Find
    </button>
    <button title="Undo (Ctrl+Z)" disabled={readOnly || !props.canUndo} onClick={props.undo}>
      Undo
    </button>
    <button title="Redo (Ctrl+Shift+Z)" disabled={readOnly || !props.canRedo} onClick={props.redo}>
      Redo
    </button>
    <button title="Add a node (Space, or right-click the canvas)" disabled={readOnly} onClick={props.addNode}>
      Add Node
    </button>
    <button title="Put the selected nodes in a group (Ctrl+G)" disabled={readOnly || !props.canGroup} onClick={props.group}>
      Group
    </button>
    <button title="Add a sticky note" disabled={readOnly} onClick={props.addNote}>
      Note
    </button>
    <button title="Show every node (F)" onClick={props.frameAll}>
      Frame
    </button>
    <button class={showPreview ? "active" : ""} aria-pressed={showPreview} title="Show the preview" onClick={() => props.setShowPreview(!showPreview)}>
      Preview
    </button>
    <button class={showCode ? "active" : ""} aria-pressed={showCode} title={`Show the ${fog ? "KSL" : "WGSL"} this graph compiles to`} onClick={() => props.setShowCode(!showCode)}>
      {fog ? "KSL" : "WGSL"}
    </button>
    {!sub && (
      <button title="Create a material that draws with this graph" disabled={readOnly} onClick={() => void createMaterialForGraph(path)}>
        New Material
      </button>
    )}
    <button aria-pressed={maximized} title={maximized ? "Back into the layout" : "Fill the window"} onClick={() => props.setMaximized(!maximized)}>
      {maximized ? "Restore" : "Maximize"}
    </button>
  </div>
  );
}
