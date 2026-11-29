/**
 * Relevancy (ADR 0121; the rules are at the top of `server.ts`): which ghosts a connection is sent. `interestFrame`
 * works out once per sent tick what every connection's answer needs (each ghost's nearest ghost above it, and the
 * positions of distance-limited ghosts and owned root ghosts); `relevantTo` answers for one connection from it.
 */
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import type { ServerGhost } from "./ghosts";

/** A relevant ghost stays relevant until it's this much beyond its `relevantDistance` (ADR 0121). */
export const LEAVE_HYSTERESIS = 1.1;

/** @internal What relevancy needs for one sent tick. */
export interface InterestFrame {
  /** Each ghost's nearest ghost above it, or null. */
  readonly above: Map<ServerGhost, ServerGhost | null>;
  /** World positions of distance-limited ghosts and owned root ghosts (viewpoints). */
  readonly positions: Map<ServerGhost, Float64Array>;
}

/** @internal What `relevantTo` asks of the connection it answers for. */
export interface RelevancyViewer {
  /** The connection's interest (`Interest.join`, `Interest.setViewer`). */
  readonly interest: { readonly groups: ReadonlySet<string>; readonly viewer: GameObject | null };
  /** Whether the connection owns a ghost with this `ownerId`. */
  owns(ownerId: number): boolean;
  /** Whether the ghost is relevant to the connection now (it leaves only past the hysteresis). */
  isKnown(id: number): boolean;
}

/**
 * @internal The interest frame of a sent tick, or null when no ghost has a distance or a group (everything is relevant
 * to everyone). `ghostOf` gives a node's ghost.
 */
export function interestFrame(world: World, ghosts: Iterable<ServerGhost>, ghostOf: (node: GameObject) => ServerGhost | undefined): InterestFrame | null {
  const list = [...ghosts];
  if (!list.some((g) => g.rep.relevantDistance > 0 || g.rep.group)) return null;
  const above = new Map<ServerGhost, ServerGhost | null>();
  const positions = new Map<ServerGhost, Float64Array>();
  for (const g of list) {
    let parent: ServerGhost | null = null;
    for (let n = g.node.parent; n && n !== world.root && !parent; n = n.parent) parent = ghostOf(n) ?? null;
    above.set(g, parent);
    if (g.rep.relevantDistance > 0 || (g.rep.ownerId !== 0 && !parent)) positions.set(g, worldPositionOf(world, g.node));
  }
  return { above, positions };
}

/** @internal The ids of the ghosts relevant to one connection (see the top of `server.ts`). */
export function relevantTo(world: World, frame: InterestFrame, viewer: RelevancyViewer): Set<number> {
  const interest = viewer.interest;
  const viewpoints: Float64Array[] = [];
  const node = interest.viewer;
  if (node?.isValid && node.world === world) viewpoints.push(worldPositionOf(world, node));
  else {
    for (const [g, parent] of frame.above) {
      if (!parent && viewer.owns(g.rep.ownerId)) viewpoints.push(frame.positions.get(g)!);
    }
  }
  const passes = (g: ServerGhost): boolean => {
    const rep = g.rep;
    if (viewer.owns(rep.ownerId)) return true;
    if (rep.group && !interest.groups.has(rep.group)) return false;
    const r = rep.relevantDistance;
    if (!(r > 0)) return true;
    const limit = viewer.isKnown(g.id) ? r * LEAVE_HYSTERESIS : r;
    const p = frame.positions.get(g)!;
    for (const v of viewpoints) {
      const dx = p[0] - v[0], dy = p[1] - v[1], dz = p[2] - v[2];
      if (dx * dx + dy * dy + dz * dz <= limit * limit) return true;
    }
    return false;
  };
  const memo = new Map<ServerGhost, boolean>();
  const relevant = (g: ServerGhost): boolean => {
    let r = memo.get(g);
    if (r === undefined) {
      const parent = frame.above.get(g) ?? null;
      r = passes(g) && (!parent || relevant(parent));
      memo.set(g, r);
    }
    return r;
  };
  const out = new Set<number>();
  for (const g of frame.above.keys()) if (relevant(g)) out.add(g.id);
  return out;
}

function worldPositionOf(world: World, node: GameObject): Float64Array {
  const m = world.worldMatrix(node.entity), o = node.entity * 16;
  return Float64Array.of(m[o + 12], m[o + 13], m[o + 14]);
}
