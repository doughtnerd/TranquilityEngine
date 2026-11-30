/**
 * Internal (ADR 0594): the mix graph's one loop rule. A send feeds a return, a return outputs into a bus, a bus feeds
 * its parent: when those edges lead from a bus back to itself, the audio core can't order the mix (it feeds the send
 * into the return's next quantum, `bus_sends.rs`), so the loop is live feedback, a 128-frame comb that grows without
 * bound once the loop's gain passes unity (a send reaches +12 dB). The mix model refuses it: `audio.json`'s parse drops
 * the send that closes a loop (a problem), and every edit that can close one (a send added, a return's output, a bus
 * re-routed, the live `setSend`, `setReturn` and `moveBus` ops) asks `routeLoop` of the result first.
 *
 * Works on route nodes, so the mix model (`projectRoutes`: buses, then returns with their output as the parent) and the
 * old section shape (returns are buses there) share it. Pure; imports nothing at run time.
 */
import type { AudioProject } from "./types";

/** A bus or a return of the mix graph: where it outputs (`parent`, null for Master) and the returns it sends to. */
export interface RouteNode {
  readonly name: string;
  readonly parent: string | null;
  readonly sends?: readonly { readonly to: string }[];
}

/** The mix model's route nodes: its buses, then its returns (a return's `output` is its parent). */
export const projectRoutes = (p: Pick<AudioProject, "buses" | "returns">): RouteNode[] => [
  ...p.buses,
  ...p.returns.map((r) => ({ name: r.name, parent: r.output })),
];

/**
 * The first loop in `nodes` (depth first, in their order), as the names along it with the first repeated at the end
 * (`["SFX", "Reverb", "SFX"]`), or null when signal flows only toward Master. Edges to unknown names are ignored.
 */
export function routeLoop(nodes: readonly RouteNode[]): string[] | null {
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const state = new Map<string, 1 | 2>(); // 1 on the path, 2 done
  const path: string[] = [];
  const visit = (name: string): string[] | null => {
    const s = state.get(name);
    if (s === 2) return null;
    if (s === 1) return [...path.slice(path.indexOf(name)), name];
    const node = byName.get(name);
    if (!node) return null;
    state.set(name, 1);
    path.push(name);
    const next = [...(node.parent === null ? [] : [node.parent]), ...(node.sends ?? []).map((x) => x.to)];
    for (const n of next) {
      const loop = n === name ? null : visit(n); // a node sending to itself is no loop of the graph (the core ignores it)
      if (loop) return loop;
    }
    path.pop();
    state.set(name, 2);
    return null;
  };
  for (const n of nodes) {
    const loop = visit(n.name);
    if (loop) return loop;
  }
  return null;
}

/** The text of a refusal for `loop` (`routeLoop`'s answer). */
export const routeLoopText = (loop: readonly string[]): string => `that would make a feedback loop (${loop.join(" → ")})`;

/** Why `p` can't stand (a feedback loop's text), or null when its signal flows only toward Master. */
export function projectLoopRefusal(p: Pick<AudioProject, "buses" | "returns">): string | null {
  const loop = routeLoop(projectRoutes(p));
  return loop ? routeLoopText(loop) : null;
}

/**
 * The last send along `loop` (a `from` that sends to the next name), the one the parse drops to open it. Null only for a
 * loop with no send in it (a parent loop, which the parse repairs first).
 */
export function closingSend(nodes: readonly RouteNode[], loop: readonly string[]): { from: string; to: string } | null {
  for (let i = loop.length - 2; i >= 0; i--) {
    const node = nodes.find((n) => n.name === loop[i]);
    if (node?.sends?.some((s) => s.to === loop[i + 1])) return { from: loop[i], to: loop[i + 1] };
  }
  return null;
}
