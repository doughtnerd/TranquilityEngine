// The Worlds panel's node graph (ADR 0382, 0526): the start-up and Spawnable Worlds on the shared graph canvas, their links,
// the lobby's links and the live connections while playing. What it shows is `worldsGraph.ts`; where the nodes are is
// `worldsNodePositions.ts`; edits go through `worldsPanelEdit.tsx`.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { WorldTag } from "../../engine";
import { liveLinks } from "../../engine/editor";
import { playWorldSources } from "../netPlay";
import { playing } from "../session";
import type { EditorProject } from "../projects";
import { playState } from "../state";
import { linkIds, lobbyLinks, removeLink, serverRoles, tagsOf, type GroupedProblems, type ServerRole, type WorldRef, type WorldsModel } from "../worldsConfig";
import { drawnLink, graphArrows, mergeLiveLinks, nodePlaces, placeArrows, splitPortRef, viewBadges, whyNotLink, worldNodes, WORLD_NODE, type LiveArrow } from "../worldsGraph";
import { placeNodes, type NodePositions } from "../worldsGraphPositions";
import { nodePositionsOf, storeNodePositions } from "../worldsNodePositions";
import {
  NO_PAN,
  WireRefusal,
  handleProps,
  isFieldTarget,
  px,
  startPointerDrag,
  useGraphCanvas,
  useGraphWiring,
  useNodeDrag,
  wirePath,
  type CanvasNode,
  type GraphDragHooks,
  type Point,
  type PortSide,
} from "../graph";
import { KEY_OWNER } from "../graph/keyOwner";
import { deepEqual } from "../../engine/core/deepEqual";
import { edit, type PanelState } from "./worldsPanelEdit";

const SPAWNABLE_HINT = "Created by game code when needed, not at start-up";

/**
 * The live connections between the play session's Worlds, refreshed a few times a second while
 * playing; empty otherwise. Worlds multiplayer Play made (`Client 1…N`, `Thin 1…T`) are drawn as
 * the project World they copy, so several connections can share one arrow (`count`).
 */
function useLiveLinks(): LiveArrow[] {
  const session = playState.value === "playing" ? playing.value : null;
  const [links, setLinks] = useState<LiveArrow[]>([]);
  useEffect(() => {
    if (!session) {
      setLinks([]);
      return;
    }
    const sources = session.netPlay ? playWorldSources(session.netPlay) : new Map<string, string>();
    const read = () => setLinks((old) => {
      const next = mergeLiveLinks(liveLinks(session.engine), sources);
      return deepEqual(old, next) ? old : next;
    });
    read();
    const timer = setInterval(read, 250);
    return () => clearInterval(timer);
  }, [session]);
  return links;
}

/** The graph once the project's node positions are read (an empty pane until then, so it opens framed on where they are). */
export function GraphSection(props: Omit<GraphProps, "positions">) {
  const positions = nodePositionsOf(props.project);
  if (!positions) return <div class="sg-pane worlds-graph" aria-busy="true" />;
  return <Graph {...props} positions={positions} />;
}

interface GraphProps {
  s: PanelState;
  model: WorldsModel;
  problems: GroupedProblems;
  selected: WorldRef | null;
  project: EditorProject;
  positions: NodePositions;
  defaultRate: number;
}

/**
 * Start-up and Spawnable Worlds as a node graph on the shared graph canvas (ADR 0382, over ADR 0046's
 * xyflow layer): pan with a drag on the empty canvas (or the middle or right button), zoom with the
 * wheel, F frames every World. Click a node to edit that World; drag it to move it (positions are
 * the editor's, in `.myco/worlds-graph.json`; a World never moved sits where the auto layout,
 * `worldsLayout.ts`, puts it). Drag from a World's right edge to another World to link them
 * (client → server, over loopback); click a link and press Delete to remove it. Spawnable Worlds are
 * dashed and tagged, as are links naming them (they apply when game code creates the World). While
 * playing, the live connections between the session's Worlds are drawn too.
 */
function Graph(props: GraphProps) {
  const { s, model, problems, selected, project, positions, defaultRate } = props;
  const editable = project.canSave;
  const live = useLiveLinks();
  const [dragging, setDragging] = useState<ReadonlyMap<string, Point> | null>(null);
  /** The picked link, by its identity (`linkIds`), or null: an undo or a removal doesn't move the pick onto another link. */
  const [picked, setPicked] = useState<string | null>(null);
  const ids = linkIds(model.links);
  const pickedIndex = picked === null ? -1 : ids.indexOf(picked);
  // A picked link that's gone (removed, changed, undone) is no longer picked.
  useEffect(() => {
    if (picked !== null && pickedIndex < 0) setPicked(null);
  }, [picked, pickedIndex]);
  const implied = lobbyLinks(model);
  const roles = serverRoles(model);

  const nodes = worldNodes(model);
  const places = nodePlaces(model, nodes, positions, dragging);
  const isSelected = (ref: WorldRef) => selected?.kind === ref.kind && selected.index === ref.index;
  const canvasNodes: CanvasNode[] = nodes.map((n, i) => ({
    id: n.id,
    x: places[i].x,
    y: places[i].y,
    width: WORLD_NODE.width,
    height: WORLD_NODE.height,
    selected: isSelected(n.ref),
    inputs: [{ id: "in", x: 0, y: WORLD_NODE.height / 2 }],
    outputs: [{ id: "out", x: WORLD_NODE.width, y: WORLD_NODE.height / 2 }],
  }));
  const latest = useRef({ model, nodes, canvasNodes, positions });
  latest.current = { model, nodes, canvasNodes, positions };
  const linkLabel = useRef("Link Worlds");

  const canvas = useGraphCanvas({ viewKey: `worlds:${project.root ?? project.name}`, nodes: canvasNodes, onContextMenu: () => undefined });
  const wiring = useGraphWiring<WorldsModel>({
    flowPrefix: "wg",
    edits: {
      sourceOf: () => null, // a World takes any number of links
      whyNot: whyNotLink,
      connect: (g, from, to) => {
        const drawn = drawnLink(g, from, to);
        if (!drawn) return g;
        linkLabel.current = drawn.label;
        return drawn.model;
      },
      disconnect: (g) => g,
      split: splitPortRef,
    },
    graph: () => latest.current.model,
    commit: (next) => {
      if (next === latest.current.model) return;
      pinAll(new Map());
      edit(s, linkLabel.current, next);
    },
    readOnly: !editable,
    root: canvas.pane,
    canvas: () => canvas,
    nodes: () => latest.current.canvasNodes,
    onDropInSpace: () => undefined,
  });
  /**
   * Store every World where it's drawn now, `moved` ones where they were dragged to: once the user arranges
   * the graph (or draws a link), the auto layout no longer moves the Worlds it placed.
   */
  const pinAll = (moved: ReadonlyMap<string, Point>) => {
    const now = latest.current;
    const at = now.nodes.map((n, i) => [n.key, moved.get(n.id) ?? now.canvasNodes[i]] as const);
    storeNodePositions(project, placeNodes(now.positions, at.map(([key, p]) => [key, [p.x, p.y]] as const), now.nodes.map((n) => n.key)));
  };
  // A pane hidden when the graph opened (a background tab) is framed when it's first shown.
  const hiddenAtOpen = useRef(false);
  useLayoutEffect(() => {
    hiddenAtOpen.current = (canvas.pane.current?.clientWidth ?? 0) === 0;
  }, []);
  useEffect(() => {
    if (!hiddenAtOpen.current || (canvas.pane.current?.clientWidth ?? 0) === 0) return;
    hiddenAtOpen.current = false;
    canvas.frameAll();
  }, [canvas.paneSize]);
  // Moving a World changes only the editor's layout, so a read-only project can be arranged too (it isn't written).
  const drag: GraphDragHooks = {
    pane: () => canvas.pane.current!,
    nodes: () => latest.current.canvasNodes,
    view: () => canvas.viewRef.current,
    panBy: canvas.panBy,
    onMove: (m) => setDragging(new Map(m)),
    onEnd: (m) => {
      setDragging(null);
      if (m.size) pinAll(m);
    },
  };

  const drawn = placeArrows(graphArrows(model, problems, pickedIndex, live), nodes, places).map((a) => a && { ...a, d: wirePath(a.start, a.end) });

  const arrowId = `${wiring.flowId}-arrow`, liveArrowId = `${wiring.flowId}-arrow-live`;
  const focusPane = () => canvas.pane.current?.focus({ preventScroll: true });
  const pick = (e: PointerEvent, link: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    focusPane();
    setPicked(ids[link] ?? null);
  };
  const removePicked = (): boolean => {
    const l = pickedIndex < 0 ? undefined : model.links[pickedIndex];
    if (!l || !editable) return false;
    setPicked(null);
    edit(s, `Remove link ${l.from} → ${l.to}`, removeLink(model, pickedIndex));
    return true;
  };
  const panFrom = (e: PointerEvent) => {
    const v0 = canvas.viewRef.current;
    startPointerDrag(e, {
      zoom: () => 1,
      onMove: (dx, dy) => {
        const v = { x: v0.x + dx, y: v0.y + dy, zoom: v0.zoom };
        canvas.paneApi.current?.setView(v);
        canvas.setView(v);
      },
      onEnd: () => undefined,
    });
  };

  return (
    <>
      <div
        class="sg-pane worlds-graph"
        ref={canvas.pane}
        tabIndex={-1}
        aria-label="Worlds graph"
        {...{ [KEY_OWNER]: "" }}
        onPointerMove={canvas.onPointerMove}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest(".worlds-node, .worlds-link-hit, .worlds-link-label.pickable, .worlds-graph-tools")) return;
          focusPane();
          setPicked(null);
          panFrom(e as unknown as PointerEvent);
        }}
        onKeyDown={(e) => {
          if (isFieldTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
          const key = (e.key ?? "").toLowerCase();
          let handled = true;
          if (key === "delete" || key === "backspace") handled = removePicked();
          else if (key === "f") canvas.frameAll();
          else if (key === "escape" && pickedIndex >= 0) setPicked(null);
          else handled = false;
          if (handled) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div class="sg-viewport" style={{ transform: `translate(${canvas.view.x}px, ${canvas.view.y}px) scale(${canvas.view.zoom})` }}>
          <svg class="sg-wires worlds-links" aria-hidden="true">
            <defs>
              <marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" class="worlds-arrowhead" />
              </marker>
              <marker id={liveArrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" class="worlds-arrowhead live" />
              </marker>
            </defs>
            {/* Arrows first, then every label, so a pill never hides under another link's arrow. */}
            {drawn.map((r) => r && (
              <g key={r.key} class={r.cls} {...{ [r.attr]: r.ends }}>
                <path class="worlds-link-line" d={r.d} marker-end={`url(#${r.live ? liveArrowId : arrowId})`} />
                {r.link !== undefined && (
                  <path class="worlds-link-hit" d={r.d} onPointerDown={(e) => pick(e as unknown as PointerEvent, r.link!)}>
                    <title>{`${r.ends.replace(">", " → ")} over ${r.label}: click, then Delete removes it`}</title>
                  </path>
                )}
              </g>
            ))}
            {drawn.map((r) => {
              if (!r) return null;
              const { x, y, w, h } = r.pill;
              const pickable = r.link !== undefined;
              return (
                <g
                  key={`${r.key}:label`}
                  class={`${r.cls} worlds-link-label${pickable ? " pickable" : ""}`}
                  data-label-for={r.ends}
                  onPointerDown={pickable ? (e) => pick(e as unknown as PointerEvent, r.link!) : undefined}
                >
                  <rect x={x} y={y} width={w} height={h} rx={h / 2} />
                  <text x={x + w / 2} y={y + h / 2} text-anchor="middle" dominant-baseline="central">
                    {r.label}
                  </text>
                </g>
              );
            })}
            {wiring.draft && <path class={`sg-draft${wiring.draft.valid ? " valid" : ""}`} d={wirePath(wiring.draft.from, wiring.draft.to)} />}
          </svg>
          {nodes.map((n, i) => {
            const common = {
              id: n.id,
              at: places[i],
              role: n.ref.kind === "world" ? roles.worlds[n.ref.index] : roles.templates[n.ref.index],
              selected: isSelected(n.ref),
              editable,
              flowId: wiring.flowId,
              drag,
              onPortDown: wiring.onPortDown,
              onSelect: () => {
                setPicked(null);
                s.select(n.ref);
              },
            };
            if (n.ref.kind === "world") {
              const w = model.worlds[n.ref.index];
              return (
                <GraphNode
                  key={n.id}
                  {...common}
                  name={w.name}
                  tags={tagsOf(w)}
                  rate={w.tickRate ?? defaultRate}
                  badges={viewBadges(w)}
                  invalid={problems.worlds.has(n.ref.index)}
                />
              );
            }
            const t = model.templates[n.ref.index];
            return (
              <GraphNode
                key={n.id}
                {...common}
                template
                name={t.key}
                tags={tagsOf(t.config)}
                rate={t.config.tickRate ?? defaultRate}
                badges={viewBadges(t.config)}
                invalid={problems.templates.has(t.key)}
              />
            );
          })}
          <WireRefusal draft={wiring.draft} hint={wiring.hint} />
        </div>
        <div class={`worlds-graph-tools ${NO_PAN}`}>
          <button title="Fit every World in the view (F)" onClick={() => canvas.frameAll()}>
            Frame all
          </button>
        </div>
      </div>
      <div class="worlds-legend">
        <span class="worlds-legend-item">
          <span class="worlds-legend-swatch" aria-hidden="true" /> start-up
        </span>
        <span class="worlds-legend-item" title={SPAWNABLE_HINT}>
          <span class="worlds-legend-swatch spawnable" aria-hidden="true" /> spawnable <span class="worlds-hint">created by game code when needed</span>
        </span>
        {implied.length > 0 && (
          <span class="worlds-legend-item" title="Connections the lobby makes while the game runs (ADR 0068), from its matchTemplate and clientTemplate; they aren't links in project.json.">
            <span class="worlds-legend-line implied" aria-hidden="true" /> lobby <span class="worlds-hint">connected by the lobby at runtime</span>
          </span>
        )}
        {editable && <span class="worlds-legend-item worlds-hint">Drag from a World's right edge to another World to link them</span>}
      </div>
    </>
  );
}

function GraphNode(props: {
  id: string;
  at: Point;
  name: string;
  tags: readonly WorldTag[];
  rate: number;
  badges: readonly string[];
  /** Its network role from the bootstrap topology (ADR 0256), if any. */
  role?: ServerRole | null;
  template?: boolean;
  selected: boolean;
  invalid: boolean;
  /** Whether it shows ports to draw links from and to. */
  editable: boolean;
  flowId: string;
  drag: GraphDragHooks;
  onPortDown(e: MouseEvent, node: string, port: string, side: PortSide): void;
  onSelect: () => void;
}) {
  const { id, at, name, tags, rate, badges, role, template, selected, invalid, editable, flowId, onPortDown, onSelect } = props;
  const el = useRef<HTMLDivElement>(null);
  useNodeDrag(el, id, false, props.drag);
  const out = handleProps(flowId, id, "out", "output");
  const inp = handleProps(flowId, id, "in", "input");
  return (
    <div
      ref={el}
      class={`worlds-node${template ? " template" : ""}${selected ? " selected" : ""}${invalid ? " invalid" : ""}`}
      style={{ left: px(at.x), top: px(at.y), width: px(WORLD_NODE.width), height: px(WORLD_NODE.height) }}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-world={template ? undefined : name}
      data-template={template ? name : undefined}
      title={`${template ? "Spawnable World" : "Start-up World"} ${name}: click to edit, drag to move`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        el.current?.focus({ preventScroll: true });
        onSelect();
      }}
      onClick={onSelect}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), onSelect())}
    >
      {editable && <span {...inp} class={`${inp.class} worlds-port in`} title="Drop a link here: this World is its server" onMouseDown={(e) => onPortDown(e, id, "in", "input")} />}
      <div class="worlds-node-head">
        <span class="worlds-node-name">{name || "(unnamed)"}</span>
        <span class="worlds-node-rate">{rate} Hz</span>
      </div>
      <div class="worlds-chips">
        {tags.length === 0 && <span class="worlds-none">no tags</span>}
        {tags.map((t) => (
          <span key={t} class="worlds-chip">
            {t}
          </span>
        ))}
      </div>
      <div class="worlds-badges">
        {template && (
          <span class="worlds-node-tag" title={SPAWNABLE_HINT}>
            spawnable
          </span>
        )}
        {role && (
          <span class="worlds-node-role" title={role.title}>
            {role.label}
          </span>
        )}
        <span>{badges.join(" · ")}</span>
      </div>
      {editable && <span {...out} class={`${out.class} worlds-port out`} title="Drag to another World to link them: this World connects to it as a client" onMouseDown={(e) => onPortDown(e, id, "out", "output")} />}
    </div>
  );
}
