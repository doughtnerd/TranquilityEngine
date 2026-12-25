// The Shader Graph panel (ADR 0046, 0526): the graph's canvas, its previews and its side cards. The edits are
// `shaderGraph/graphEdit.ts`; the parts are views: `ShaderGraphToolbar.tsx`, `ShaderNodeView.tsx`, `ShaderNodeSearch.tsx`
// and `ShaderGraphSide.tsx` (Blackboard, keywords, sub-graph outputs, Custom Function).
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { MaterialPreview, NodePreviewRenderer, surfaceOf } from "../../../engine/editor";
import { compileShaderGraph, nodePreviewGraph, shaderGraphListing, type CompiledShaderGraph } from "../../../engine/render/shaderGraph/compile";
import type { PortDef } from "../../../engine/render/shaderGraph/nodes";
import { GRAPH_PREVIEW_MESHES, nodePreviewShape, portRef, splitPortRef, type GraphGroup, type GraphNode, type GraphPreviewMesh, type ShaderGraph } from "../../../engine/scene/shaderGraph";
import { addNode, addSearchedNode, disconnect, moveNodes, setGraphPreviewMesh, shaderGraphEdits, shaderWiring, type PendingWire } from "./shaderGraph/graphEdit";
import { HEADER, PREVIEW, nodeBox, portOffset, type NodeBox } from "./shaderGraph/nodeLayout";
import { SHADER_GRAPH_PANEL, shaderGraphDocument } from "./shaderGraphAssets";
import { shaderFindItems } from "./shaderGraph/graphSearch";
import { followGraphRename, type GraphRename } from "./graphRenames";
import { editor, type EditorProject, NO_DRAG, NO_PAN, NoteView, Minimap, SelectionBox, GraphFindBox, WireRefusal, groupFrame, px, toGraph, useGraphCanvas, useGraphFind, useGraphSearch, useGraphSelection, useGraphWiring, usePreviewCardShown, usePreviewCardSize, GraphPreviewCard, wirePath, type CanvasNode, type Point, Panel, EmptyState } from "../../../editor/sdk";
import { cssType, NodeView } from "./ShaderNodeView";
import { NodeSearch } from "./ShaderNodeSearch";
import { Blackboard, FunctionEditor, KeywordList, SubGraphOutputs } from "./ShaderGraphSide";
import { ShaderGraphToolbar } from "./ShaderGraphToolbar";
import "../../../editor/graph/graph.css";
import "./shaderGraph.css";

/** What a fog graph's preview card says (ADR 0676): it has no surface to draw. */
const FOG_PREVIEW_NOTE = "Fog graphs show in the scene, in volumetric fog.";

/** The Shader Graph panel (ADR 0046): the graph open from the Assets panel, or how to open one. */
export function ShaderGraphPanel() {
  const path = editor.assets.openIn(SHADER_GRAPH_PANEL);
  const project = editor.project.current;
  if (!project) return <Panel><EmptyState compact title="No project open" /></Panel>;
  if (!path || !project.files.includes(path)) {
    return (
      <Panel>
        <EmptyState
          compact
          title="Double-click a shader graph (*.shadergraph.json) in the Assets panel to edit it here."
          action={{ label: "New Shader Graph", disabled: !project.canSave, run: () => void editor.assets.create("shadergraph").then((made) => made && editor.assets.open(made)) }}
        />
      </Panel>
    );
  }
  return (
    <Panel>
      <GraphEditor key={path} project={project} path={path} />
    </Panel>
  );
}

function GraphEditor(props: { project: EditorProject; path: string }) {
  const { project, path } = props;
  editor.project.version; // the file list changes with it
  // The graph's asset document (ADR 0134) owns saving, undo and redo, the read-only refusal and
  // changes made outside the panel; selection, the view and the previews stay here.
  const doc = shaderGraphDocument(project, path);
  const readOnly = doc.readOnly;
  const graph = doc.value.value;
  const parseProblems = doc.problems.value.map((p) => p.message);
  useEffect(() => () => void doc.flush(), [doc]); // write a pending drag or value change when the panel closes
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [shaderError, setShaderError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = usePreviewCardShown("shader-graph");
  const [previewSize, setPreviewSize] = usePreviewCardSize("shader-graph", { w: 260, h: 200 });

  const root = useRef<HTMLDivElement>(null);
  // Selection, box select, item drags and the shared shortcuts (ADR 0228, 0259); a selected wire is this panel's own.
  const keys = useGraphSelection({
    edits: shaderGraphEdits,
    graph: () => doc.value.peek(),
    commit: (next, drag) => commit(next, drag),
    move: moveNodes,
    readOnly,
    root,
    canvas: () => canvas,
    nodes: () => live.current.nodes,
    paneIgnore: ".sg-node, .sg-search, .sg-find, .sg-wire-hit, .sg-note, .sg-group-head, .sg-minimap, .sg-previewcard",
    openSearch: () => search.open(paneCenter(), { pending: null }),
    openFind: () => find.open(),
    deleteOther: () => {
      if (!selectedEdge) return false;
      commit(disconnect(doc.value.peek(), selectedEdge));
      setSelectedEdge(null);
      return true;
    },
    onItemDown: () => setSelectedEdge(null),
    onPaneDown: () => {
      search.dismiss();
      setSelectedEdge(null);
    },
    onEscape: () => {
      search.dismiss();
      setSelectedEdge(null);
    },
  });
  const { selection, setSelection, box, dragging } = keys;

  const compiled: CompiledShaderGraph = useMemo(() => compileShaderGraph(graph), [graph]);
  const connectedInputs = useMemo(() => new Set(graph.edges.map((e) => e.to)), [graph]);

  const boxes = useMemo(() => {
    const m = new Map<string, NodeBox>();
    for (const n of graph.nodes) m.set(n.id, nodeBox(n, graph, (port) => connectedInputs.has(portRef(n.id, port)), compiled.dynamicTypes[n.id]));
    return m;
  }, [graph, compiled, connectedInputs]);

  const position = (n: GraphNode): Point => {
    const d = dragging?.get(n.id);
    return d ?? { x: n.position[0], y: n.position[1] };
  };

  const canvasNodes: CanvasNode[] = graph.nodes.map((n) => {
    const b = boxes.get(n.id)!;
    const p = position(n);
    const ports = (side: "input" | "output") => b.rows.filter((r) => r.kind === side).map((r) => ({ id: (r as { port: PortDef }).port.id, ...portOffset(b, side, (r as { port: PortDef }).port.id)! }));
    return { id: n.id, x: p.x, y: p.y, width: b.width, height: b.height, selected: selection.has(n.id), inputs: ports("input"), outputs: ports("output") };
  });

  const canvas = useGraphCanvas({
    viewKey: path,
    nodes: canvasNodes,
    onContextMenu: (e, at) => {
      if ((e.target as Element).closest(".sg-node, .sg-previewcard")) return;
      e.preventDefault();
      search.open(at, { pending: null });
    },
  });
  const { pane, paneApi, view, paneSize, paneCenter, frameAll } = canvas;

  // xyflow reads the latest state through these (the graph straight from the document, so edits in a row see each other).
  const live = useRef({ get graph() { return doc.value.peek(); }, nodes: canvasNodes });
  live.current = { get graph() { return doc.value.peek(); }, nodes: canvasNodes };

  // --- editing ---------------------------------------------------------------------------------------

  /**
   * Apply an edit through the document: one undo step, saved (an edit that changes nothing adds
   * none). `drag`: a node drag or a value or colour change, whose quick changes in a row make one
   * undo step and one write.
   */
  const commit = (next: ShaderGraph, drag = false) => {
    if (next === doc.value.peek()) return;
    doc.edit(next, drag ? { coalesce: true } : undefined);
  };

  /** A property, keyword or sub-graph output renamed: the materials and graphs naming it follow (ADR 0618). */
  const renamed = (r: GraphRename) => void followGraphRename(project, path, r);

  const undo = () => doc.undo();
  const redo = () => doc.redo();

  // --- canvas ----------------------------------------------------------------------------------------

  /** The node search: where it opened, and the port a dropped wire connects the new node to. */
  const search = useGraphSearch<{ pending: PendingWire | null }>({ pane: canvas.pane, root, readOnly });

  /** A port's definition on its node as drawn (its type, `dynamic` for one that follows its inputs). */
  const portDef = (node: string, port: string, side: "input" | "output"): PortDef | undefined =>
    boxes.get(node)?.rows.flatMap((r) => (r.kind === side && r.port.id === port ? [r.port] : []))[0];

  // The wiring gesture (ADR 0259): a wire dropped in empty space opens the search for nodes that fit its port.
  const wiring = useGraphWiring({
    flowPrefix: "sg",
    edits: shaderWiring,
    graph: () => doc.value.peek(),
    commit: (next) => commit(next),
    readOnly,
    root,
    canvas: () => canvas,
    nodes: () => live.current.nodes,
    onDropInSpace: (at, from) => {
      const def = portDef(from.node, from.port, from.side);
      if (!def) return;
      // An output's wire carries the type it resolved to; an input's, the type it takes.
      const type = from.side === "output" ? compiled.portTypes[from.ref] ?? def.type : def.type;
      search.open(at, { pending: { side: from.side, ref: from.ref, type } });
    },
  });
  const { flowId, draft, detached } = wiring;

  // --- find ------------------------------------------------------------------------------------------

  // Ctrl+F (ADR 0117): node titles and types, property names, settings and Custom Function names, notes and group titles.
  const find = useGraphFind({
    edits: shaderGraphEdits,
    graph,
    items: shaderFindItems,
    setSelection,
    frameAll,
    nodes: () => live.current.nodes,
    root,
    onOpen: () => search.dismiss(),
    onGo: () => setSelectedEdge(null),
  });

  const addFromSearch = (type: string, settings: Record<string, string> | undefined, at: Point, pending: PendingWire | null) => {
    const p = toGraph(at, canvas.viewRef.current);
    const made = addSearchedNode(graph, type, settings, [p.x, p.y - HEADER], pending, (g, id) => nodeBox(g.nodes.find((n) => n.id === id)!, g, () => false).width);
    commit(made.graph);
    setSelection(new Set([made.id]));
    search.close();
  };

  // --- preview ---------------------------------------------------------------------------------------

  const previewHost = useRef<HTMLDivElement>(null);
  const preview = useRef<MaterialPreview | null>(null);
  const mesh = graph.previewMesh ?? "sphere";
  /** A fog graph (ADR 0676) shades no surface: its preview card says where it shows instead. */
  const fog = graph.target === "fog" && !graph.subgraph;
  // Made while the preview card is shown (docked in the canvas's corner), freed when it's hidden.
  useEffect(() => {
    if (!showPreview || fog || !previewHost.current) return;
    const p = new MaterialPreview(previewHost.current);
    p.onShaderError = setShaderError;
    preview.current = p;
    return () => {
      p.dispose();
      preview.current = null;
      setShaderError(null); // only the preview compiles the shader
    };
  }, [showPreview, fog]);
  // Rebuild the preview's material when anything but node positions changes.
  const codeKey = JSON.stringify({ ...graph, previewMesh: 0, nodes: graph.nodes.map((n) => ({ ...n, position: 0 })) });
  useEffect(() => {
    preview.current?.setGraph(graph);
  }, [codeKey, showPreview, fog]);
  useEffect(() => preview.current?.setMesh(mesh), [mesh, showPreview, fog]); // and a newly shown preview

  // Node previews (ADR 0048): one offscreen renderer draws each node's preview about ten times a second.
  const previewGraphs = useMemo(() => {
    const m = new Map<string, ShaderGraph>();
    for (const n of graph.nodes) {
      const g = n.preview === false ? null : nodePreviewGraph(graph, n.id);
      if (g) m.set(n.id, g);
    }
    return m;
  }, [codeKey]);
  const previewGraphsRef = useRef(previewGraphs);
  previewGraphsRef.current = previewGraphs;
  /** Each node's preview shape (ADR 0117); not part of `codeKey`, as it doesn't change the shader. */
  const previewShapes = new Map(graph.nodes.map((n) => [n.id, nodePreviewShape(graph, n)]));
  const previewShapesRef = useRef(previewShapes);
  previewShapesRef.current = previewShapes;
  useEffect(() => {
    const renderer = new NodePreviewRenderer(PREVIEW - 8);
    const draw = () => {
      if (document.hidden || !pane.current) return;
      renderer.begin();
      for (const canvas of pane.current.querySelectorAll<HTMLCanvasElement>("canvas[data-preview]")) {
        const g = previewGraphsRef.current.get(canvas.dataset.preview!);
        if (g) canvas.classList.toggle("failed", !renderer.draw(g, surfaceOf(canvas), previewShapesRef.current.get(canvas.dataset.preview!)));
      }
      renderer.end();
    };
    draw();
    const timer = setInterval(draw, 100);
    return () => {
      clearInterval(timer);
      renderer.dispose();
    };
  }, []);

  // --- drawing ---------------------------------------------------------------------------------------

  const nodeById = new Map(canvasNodes.map((n) => [n.id, n]));
  const portPoint = (ref: string, side: "input" | "output"): Point | null => {
    const { node, port } = splitPortRef(ref);
    const n = nodeById.get(node);
    const p = n && (side === "input" ? n.inputs : n.outputs).find((q) => q.id === port);
    return n && p ? { x: n.x + p.x, y: n.y + p.y } : null;
  };

  const subgraphs = project.files.filter((f) => editor.assets.kindOf(f) === "shadersubgraph" && f !== path);
  const problems = [...parseProblems, ...compiled.problems];
  const sub = !!graph.subgraph;
  const selectedNode = selection.size === 1 ? graph.nodes.find((n) => selection.has(n.id)) : undefined;
  const groupRect = (g: GraphGroup) => groupFrame(canvasNodes.filter((n) => g.nodes.includes(n.id)));

  return (
    <div class={`shader-graph${maximized ? " maximized" : ""}`} data-asset-document={doc.path} ref={root} tabIndex={0} {...keys.rootProps} aria-label="Shader Graph">
      <ShaderGraphToolbar
        path={path}
        graph={graph}
        readOnly={readOnly}
        commit={commit}
        selectedNode={selectedNode}
        findOpen={find.isOpen}
        toggleFind={find.toggle}
        canUndo={doc.canUndo.value}
        canRedo={doc.canRedo.value}
        undo={undo}
        redo={redo}
        addNode={() => search.open(paneCenter(), { pending: null })}
        canGroup={selection.size > 0}
        group={keys.groupSelection}
        addNote={keys.addNoteHere}
        frameAll={() => frameAll()}
        showPreview={showPreview}
        setShowPreview={setShowPreview}
        showCode={showCode}
        setShowCode={setShowCode}
        maximized={maximized}
        setMaximized={setMaximized}
      />
      <div class="sg-body">
        <aside class="sg-side">
          <Blackboard
            sub={sub}
            graph={graph}
            readOnly={readOnly}
            commit={commit}
            renamed={renamed}
            placeNode={(name) => {
              const made = addNode(graph, "property", [toGraph(paneCenter(), view).x - 80, toGraph(paneCenter(), view).y], { property: name });
              commit(made.graph);
              setSelection(new Set([made.id]));
            }}
          />
          <KeywordList graph={graph} readOnly={readOnly} commit={commit} renamed={renamed} />
          {sub && <SubGraphOutputs graph={graph} readOnly={readOnly} commit={commit} renamed={renamed} />}
          {selectedNode?.type === "customFunction" && <FunctionEditor key={selectedNode.id} node={selectedNode} graph={graph} wgslFiles={project.files.filter((x) => x.toLowerCase().endsWith(".wgsl"))} readOnly={readOnly} commit={commit} />}
        </aside>
        <div
          class="sg-pane"
          ref={pane}
          onPointerDown={keys.onPaneDown}
          onPointerMove={canvas.onPointerMove}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div class="sg-viewport" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            {graph.groups?.map((g) => {
              const r = groupRect(g);
              if (!r) return null;
              return (
                <div key={g.id} class="sg-group" style={{ left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) }} aria-label={`Group ${g.title}`}>
                  <div class={`sg-group-head ${NO_PAN}`} onPointerDown={(e) => keys.startGroupDrag(e, g.id)}>
                    <input type="text" class={NO_DRAG} aria-label="Group title" disabled={readOnly} value={g.title} onChange={(e) => commit(shaderGraphEdits.setGroupTitle(live.current.graph, g.id, (e.currentTarget as HTMLInputElement).value))} />
                    <button title="Ungroup (the nodes stay)" aria-label={`Ungroup ${g.title}`} disabled={readOnly} onClick={() => commit(shaderGraphEdits.ungroup(live.current.graph, g.id))}>
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}
            {graph.notes?.map((n) => (
              <NoteView key={n.id} note={n} zoom={view.zoom} readOnly={readOnly} onChange={(patch) => commit(shaderGraphEdits.updateNote(live.current.graph, n.id, patch), !("text" in patch))} onRemove={() => commit(shaderGraphEdits.removeNote(live.current.graph, n.id))} />
            ))}
            <svg class="sg-wires">
              {graph.edges.map((e) => {
                if (e.to === detached) return null;
                const a = portPoint(e.from, "output"), b = portPoint(e.to, "input");
                if (!a || !b) return null;
                const d = wirePath(a, b);
                const t = compiled.portTypes[e.from] ?? "float";
                return (
                  <g key={e.to} class={`sg-wire ${cssType(t)}${selectedEdge === e.to ? " selected" : ""}`} data-edge={`${e.from}>${e.to}`}>
                    <path class="sg-wire-hit" d={d} onPointerDown={(ev) => { ev.stopPropagation(); root.current?.focus(); setSelection(new Set()); setSelectedEdge(e.to); }} />
                    <path class="sg-wire-line" d={d} />
                  </g>
                );
              })}
              {draft && <path class={`sg-draft${draft.valid ? " valid" : ""}`} d={wirePath(draft.from, draft.to)} />}
            </svg>
            <WireRefusal draft={draft} hint={wiring.hint} />
            {graph.nodes.map((n) => (
              <NodeView
                key={n.id}
                node={n}
                graph={graph}
                box={boxes.get(n.id)!}
                at={position(n)}
                selected={selection.has(n.id)}
                problems={compiled.nodeProblems[n.id]}
                dynamic={compiled.dynamicTypes[n.id] ?? "float"}
                portTypes={compiled.portTypes}
                connected={connectedInputs}
                flowId={flowId}
                path={path}
                readOnly={readOnly}
                onDown={keys.onItemDown}
                onPortDown={wiring.onPortDown}
                commit={commit}
                drag={keys.drag}
              />
            ))}
          </div>
          {box && <SelectionBox box={box} />}
          <Minimap nodes={canvasNodes} view={view} size={paneSize} pane={paneApi} />
          <GraphFindBox find={find} placeholder="Find nodes, properties, notes…" />
          {search.search && <NodeSearch graph={graph} subgraphs={subgraphs} at={search.search.popup} pending={search.search.pending} onPick={(type, settings) => addFromSearch(type, settings, search.search!.at, search.search!.pending)} onClose={search.close} />}
          {showPreview && (
            <GraphPreviewCard
              label="Shader graph preview"
              size={previewSize}
              onResize={setPreviewSize}
              onClose={() => setShowPreview(false)}
              controls={
                fog ? undefined : (
                  <select aria-label="Preview mesh" title="The mesh the preview draws (saved with the graph)" disabled={readOnly} value={mesh} onChange={(e) => commit(setGraphPreviewMesh(graph, (e.currentTarget as HTMLSelectElement).value as GraphPreviewMesh))}>
                    {GRAPH_PREVIEW_MESHES.map((m) => (
                      <option key={m} value={m}>
                        {m[0].toUpperCase() + m.slice(1)}
                      </option>
                    ))}
                  </select>
                )
              }
            >
              {fog ? <p class="sg-preview-note">{FOG_PREVIEW_NOTE}</p> : <div class="sg-preview" ref={previewHost} aria-label="Shader preview" title="Drag to turn" />}
            </GraphPreviewCard>
          )}
          {(problems.length > 0 || shaderError) && (
            // Left of the preview card, which docks in the same corner.
            <ul class="sg-problems" aria-label="Shader graph problems" style={showPreview ? { right: px(previewSize.w + 24) } : undefined}>
              {shaderError && <li class="error">The generated shader didn't compile: {shaderError}</li>}
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {readOnly && <p class="sg-readonly">This project is read-only.</p>}
        </div>
        {showCode && <pre class="sg-glsl" aria-label={fog ? "Generated KSL" : "Generated WGSL"}>{shaderGraphListing(compiled)}</pre>}
      </div>
    </div>
  );
}
