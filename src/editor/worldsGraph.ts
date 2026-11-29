// What the Worlds panel's node graph shows (ADR 0382, 0526): its nodes (start-up and Spawnable Worlds, keyed for their
// stored positions), where each is drawn, the badges and default text that say how a World renders, which links can be
// drawn between two nodes, and its arrows (links in project.json, links the lobby makes, live connections while playing)
// with arrows joining the same two Worlds fanned out side by side and a label pill on each. Pure, so it's unit-tested;
// `ui/WorldsGraph.tsx` draws it.
import { wantsToRender } from "../engine/core/bootstrapTopology";
import type { TemplateConfig, WorldRef, WorldsModel } from "./worldsConfig";
import { addLink, isSpawnableName, linkIds, lobbyLinks, spawnableName, type GroupedProblems } from "./worldsConfig";
import { DEFAULT_LAYOUT, layoutGraph } from "./worldsLayout";
import { positionKey, type NodePositions } from "./worldsGraphPositions";

const { nodeW: NODE_W, nodeH: NODE_H, labelH: LABEL_H, labelPadX: LABEL_PAD, charW: CHAR_W } = DEFAULT_LAYOUT;
/** A node's size on the canvas. */
export const WORLD_NODE = { width: NODE_W, height: NODE_H } as const;
/** The space between arrows that join the same two Worlds, where they meet the nodes. */
const FAN = 10;

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A World or Spawnable World on the canvas. */
export interface WorldNode {
  /** Its canvas id (`w0`, `t0`), which its ports are named by. */
  readonly id: string;
  readonly ref: WorldRef;
  /** Where its position is stored (`worldsGraphPositions.ts`). */
  readonly key: string;
  /** The World name links use. */
  readonly name: string;
}

/** The graph's nodes: the start-up Worlds, then the Spawnable Worlds. */
export function worldNodes(model: WorldsModel): WorldNode[] {
  return [
    ...model.worlds.map((w, i): WorldNode => ({ id: `w${i}`, ref: { kind: "world", index: i }, key: positionKey("world", w.name), name: w.name })),
    ...model.templates.map((t, i): WorldNode => ({ id: `t${i}`, ref: { kind: "template", index: i }, key: positionKey("template", t.key), name: spawnableName(t) })),
  ];
}

/**
 * Where each node is drawn: where it's being dragged, else its stored position, else where the auto layout puts it
 * (`worldsLayout.ts`, laid out over the links and the lobby's links).
 */
export function nodePlaces(model: WorldsModel, nodes: readonly WorldNode[], positions: NodePositions, dragging: ReadonlyMap<string, Point> | null): Point[] {
  const auto = layoutGraph(
    nodes.map((n) => ({ key: n.id, name: n.name, spawnable: n.ref.kind === "template" })),
    [...model.links.map((l) => ({ from: l.from, to: l.to, label: l.transport })), ...lobbyLinks(model).map((l) => ({ from: l.from, to: l.to, label: l.label }))],
  );
  return nodes.map((n, i) => {
    const moving = dragging?.get(n.id);
    if (moving) return moving;
    const stored = positions.get(n.key);
    return stored ? { x: stored[0], y: stored[1] } : { x: auto.nodes[i]!.x, y: auto.nodes[i]!.y };
  });
}

/** A port reference (`w0.out`) split into its node id and port. */
export const splitPortRef = (ref: string): { node: string; port: string } => {
  const i = ref.lastIndexOf(".");
  return { node: ref.slice(0, i), port: ref.slice(i + 1) };
};

/** The World name a port reference (`w0.out`, `t1.in`) stands for in `model`. */
export function endName(model: WorldsModel, ref: string): string | undefined {
  const id = splitPortRef(ref).node;
  const i = Number(id.slice(1));
  if (id[0] === "w") return model.worlds[i]?.name;
  const t = model.templates[i];
  return t && spawnableName(t);
}

/** Why `from` can't link to `to` (port references), or null. */
export function whyNotLink(model: WorldsModel, from: string, to: string): string | null {
  const a = endName(model, from), b = endName(model, to);
  if (a === undefined || b === undefined) return "That World is gone";
  if (a === b) return "A World can't link to itself";
  if (model.links.some((l) => l.from === a && l.to === b)) return `${a} already links to ${b}`;
  return null;
}

/** A link drawn from port `from` to port `to`: the model with it (over loopback) and its undo label, or null when refused. */
export function drawnLink(model: WorldsModel, from: string, to: string): { model: WorldsModel; label: string } | null {
  if (whyNotLink(model, from, to)) return null;
  const a = endName(model, from)!, b = endName(model, to)!;
  return { model: addLink(model, { from: a, to: b, transport: "loopback" }), label: `Link ${a} to ${b}` };
}

/** Whether a World or template renders and takes input, by its own settings or their defaults (the engine's, ADR 0034). */
export function viewBadges(config: Pick<TemplateConfig, "renders" | "input" | "tags">): string[] {
  const renders = wantsToRender(config);
  return [...(renders ? ["renders"] : []), ...((config.input ?? renders) ? ["input"] : [])];
}

/** The Renders field's default choice: what the World does when it doesn't say. */
export const rendersDefaultText = (config: Pick<TemplateConfig, "tags">): string => (wantsToRender({ tags: config.tags }) ? "default (yes)" : "default (no: it's a server)");

/** A live connection between two of the play session's Worlds, as the engine lists it (`liveLinks`). */
export interface LiveLinkIn {
  readonly from: string;
  readonly to: string;
  readonly transport: string;
  readonly state: "handshake" | "open" | "closed";
}

/** A live connection drawn on the graph: `count` connections between the same two project Worlds. */
export type LiveArrow = LiveLinkIn & { readonly count: number };

/**
 * Live links with each end mapped to the project World it stands for (`sources`: multiplayer Play's `Client 1…N`,
 * `Thin 1…T`), one per pair (open wins over connecting over closed), counting the connections each stands for.
 */
export function mergeLiveLinks(links: readonly LiveLinkIn[], sources: ReadonlyMap<string, string>): LiveArrow[] {
  const rank: Record<string, number> = { open: 2, handshake: 1, closed: 0 };
  const byPair = new Map<string, LiveArrow>();
  for (const l of links) {
    const from = sources.get(l.from) ?? l.from, to = sources.get(l.to) ?? l.to;
    const key = `${from}>${to}`;
    const seen = byPair.get(key);
    if (!seen) byPair.set(key, { ...l, from, to, count: 1 });
    else byPair.set(key, { ...seen, state: (rank[l.state] ?? 0) > (rank[seen.state] ?? 0) ? l.state : seen.state, count: seen.count + 1 });
  }
  return [...byPair.values()];
}

/** A live arrow's label: "connected", "connecting…" or "closed", with "×N" when it stands for several. */
export const liveLabel = (l: LiveArrow): string => (l.state === "open" ? "connected" : l.state === "handshake" ? "connecting…" : "closed") + (l.count > 1 ? ` ×${l.count}` : "");

/** One arrow: a link in project.json, a link the lobby makes, or a live connection. */
export interface Arrow {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly cls: string;
  /** The attribute naming it by its ends (`data-link-arrow`, `data-lobby-link`, `data-live-link`). */
  readonly attr: string;
  readonly live: boolean;
  /** Its index in `links`, for a link in project.json (which can be picked and removed). */
  readonly link?: number;
}

/** An arrow placed between its nodes: its ends (`from>to`), its path's ends and its label pill. */
export interface PlacedArrow extends Arrow {
  readonly ends: string;
  readonly start: Point;
  readonly end: Point;
  readonly pill: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** Every arrow the graph draws: the links (picked, invalid and spawnable ones marked), the lobby's, then the live ones. */
export function graphArrows(model: WorldsModel, problems: Pick<GroupedProblems, "links">, pickedIndex: number, live: readonly LiveArrow[]): Arrow[] {
  const ids = linkIds(model.links);
  return [
    ...model.links.map((l, i): Arrow => {
      const spawnable = isSpawnableName(model, l.from) || isSpawnableName(model, l.to);
      return { key: `l:${ids[i]}`, from: l.from, to: l.to, label: l.transport, cls: `worlds-link${spawnable ? " spawnable" : ""}${problems.links.has(i) ? " invalid" : ""}${pickedIndex === i ? " selected" : ""}`, attr: "data-link-arrow", live: false, link: i };
    }),
    ...lobbyLinks(model).map((l): Arrow => ({ key: `lobby:${l.from}>${l.to}`, from: l.from, to: l.to, label: l.label, cls: "worlds-link spawnable implied", attr: "data-lobby-link", live: false })),
    ...live.map((l): Arrow => ({ key: `live:${l.from}>${l.to}`, from: l.from, to: l.to, label: liveLabel(l), cls: `worlds-link live ${l.state}`, attr: "data-live-link", live: true })),
  ];
}

/**
 * The arrows placed between the nodes drawn at `places`: from the right edge of the first node named `from` to the left
 * edge of the first named `to`; arrows joining the same two Worlds fan out side by side. An arrow whose ends aren't two
 * different nodes is null (not drawn).
 */
export function placeArrows(arrows: readonly Arrow[], nodes: readonly WorldNode[], places: readonly Point[]): (PlacedArrow | null)[] {
  const byName = new Map<string, number>();
  nodes.forEach((n, i) => byName.has(n.name) || byName.set(n.name, i));
  const ends = arrows.map((a) => {
    const i = byName.get(a.from), j = byName.get(a.to);
    return i === undefined || j === undefined || i === j ? null : { i, j };
  });
  const perPair = new Map<string, number>();
  for (const e of ends) if (e) perPair.set(`${e.i}>${e.j}`, (perPair.get(`${e.i}>${e.j}`) ?? 0) + 1);
  const seen = new Map<string, number>();
  return arrows.map((a, k) => {
    const e = ends[k];
    if (!e) return null;
    const pair = `${e.i}>${e.j}`;
    const nth = seen.get(pair) ?? 0;
    seen.set(pair, nth + 1);
    const off = (nth - (perPair.get(pair)! - 1) / 2) * FAN;
    const start = { x: places[e.i]!.x + NODE_W, y: places[e.i]!.y + NODE_H / 2 + off };
    const end = { x: places[e.j]!.x - 1, y: places[e.j]!.y + NODE_H / 2 + off };
    const w = a.label.length * CHAR_W + LABEL_PAD * 2;
    const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    return { ...a, ends: `${a.from}>${a.to}`, start, end, pill: { x: mid.x - w / 2, y: mid.y - LABEL_H / 2, w, h: LABEL_H } };
  });
}

/** The project's tick rate in Hz (its fixed time step), which a World without its own runs at. */
export const projectTickRate = (fixedDeltaTime: number | undefined): number => Math.round(1 / (fixedDeltaTime ?? 1 / 60));
