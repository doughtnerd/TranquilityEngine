// ADR 0786 §1.5 step 4 (T15): cells activate in slices within the frame's budgets (colliders, actor nodes), by content
// layer, and deactivate in reverse; a steady activation frame allocates nothing.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { createCellActivator, type CellActorPort, type CellColliderPort, type CellRowsPort } from "./activation";
import type { CellRows, LoadedCell } from "./cellLoader";
import type { CellActorGroup } from "./cellSections";
import { cellKey } from "./grid";
import { DEFAULT_BUDGETS, type CellKey, type StreamingBudgets } from "./types";

const K = cellKey(0, 2, 0, 3);

function rowsOf(n: number): CellRows {
  const b = new ArrayBuffer(n * 64);
  return { words: new Uint32Array(b), floats: new Float32Array(b), rows: n };
}

function group(count: number, layer = 0): CellActorGroup {
  return { layer, count, bounds: [0, 0, 0, 1, 1, 1], nodes: [] };
}

function cell(options: { draws?: number; colliders?: number; groups?: CellActorGroup[]; runs?: { layer: number; draws: number; colliders: number }[] }): LoadedCell {
  return {
    key: K,
    index: 0,
    header: { key: "0,2,3", origin: [256, 0, 384], counts: { draws: 0, lodGroups: 0, colliders: 0, shapes: 0, actors: 0 }, assets: [], sections: [], layerRuns: options.runs },
    bytes: new Uint8Array(0),
    json: { shapes: null, statics: null, lodGroups: null, actors: options.groups ? { format: "myco.scene@5", groups: options.groups } : null },
    draws: options.draws ? rowsOf(options.draws) : null,
    colliders: options.colliders ? rowsOf(options.colliders) : null,
  };
}

/** Ports that log what they're asked. */
function logging(log: string[]): { rows: CellRowsPort; colliders: CellColliderPort; actors: CellActorPort } {
  return {
    rows: { show: (_c, layers) => log.push(`show ${layers.toString(2)}`), hide: () => log.push("hide") },
    colliders: { begin: () => log.push("body"), add: (_c, row) => log.push(`collider ${row}`), end: () => log.push("end body") },
    actors: { spawn: (_c, g) => log.push(`spawn ${g}`), destroy: (_k, g) => log.push(`destroy ${g}`) },
  };
}

function setup(c: LoadedCell, budgets: Partial<StreamingBudgets> = {}, layers = 0xffffffff) {
  const log: string[] = [];
  const clock = { t: 0, now: () => clock.t };
  const activator = createCellActivator({ cells: { cell: (k: CellKey) => (k === K ? c : undefined) }, budgets: { ...DEFAULT_BUDGETS, ...budgets }, clock, ...logging(log), layers: () => layers });
  let frame = 0;
  /** One service tick: a fresh deadline. */
  const tick = (fn: "activate" | "deactivate"): boolean => activator[fn](K, ++frame * 100 + 50);
  return { activator, log, clock, tick };
}

const counts = (log: string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const l of log) out[l.split(" ")[0]!] = (out[l.split(" ")[0]!] ?? 0) + 1;
  return out;
};

describe("cell activation (ADR 0786 §1.5 step 4, T15)", () => {
  it("shows rows at once, then adds colliders and spawns actor groups within each frame's budgets", () => {
    const t = setup(cell({ draws: 4, colliders: 5, groups: [group(3), group(2), group(9), group(1)] }), { collidersPerFrame: 2, actorNodesPerFrame: 4 });
    expect(t.tick("activate")).toBe(false);
    expect(t.log).toEqual(["show 11111111111111111111111111111111", "body", "collider 0", "collider 1"]);
    t.log.length = 0;
    expect(t.tick("activate")).toBe(false);
    expect(t.log).toEqual(["collider 2", "collider 3"]);
    t.log.length = 0;
    expect(t.tick("activate")).toBe(false);
    expect(t.log).toEqual(["collider 4", "spawn 0"]); // group 1 (2 nodes) doesn't fit the 1 node left
    t.log.length = 0;
    expect(t.tick("activate")).toBe(false);
    expect(t.log).toEqual(["spawn 1"]); // group 2 (9 nodes, over a whole frame's 4) waits for a fresh frame
    t.log.length = 0;
    expect(t.tick("activate")).toBe(false);
    expect(t.log).toEqual(["spawn 2"]);
    t.log.length = 0;
    expect(t.tick("activate")).toBe(true);
    expect(t.log).toEqual(["spawn 3"]);
  });

  it("leaves out collider runs and actor groups on layers that are off, and tells the rows which are on", () => {
    const runs = [
      { layer: 0, draws: 1, colliders: 2 },
      { layer: 1, draws: 1, colliders: 3 },
      { layer: 2, draws: 0, colliders: 1 },
    ];
    const t = setup(cell({ draws: 2, colliders: 6, runs, groups: [group(1, 1), group(1, 2), group(1, 0)] }), {}, 0b101);
    expect(t.tick("activate")).toBe(true);
    expect(t.log).toEqual(["show 101", "body", "collider 0", "collider 1", "collider 5", "spawn 1", "spawn 2"]);
  });

  it("deactivates in reverse within the budgets", () => {
    const t = setup(cell({ draws: 1, colliders: 3, groups: [group(2), group(2), group(2)] }), { collidersPerFrame: 8, actorNodesPerFrame: 4 });
    expect(t.tick("activate")).toBe(false); // groups 0 and 1 made; 2 waits
    expect(t.tick("activate")).toBe(true);
    t.log.length = 0;
    expect(t.tick("deactivate")).toBe(false);
    expect(t.log).toEqual(["destroy 2", "destroy 1"]); // the frame's 4 nodes spent
    t.log.length = 0;
    expect(t.tick("deactivate")).toBe(true);
    expect(t.log).toEqual(["destroy 0", "end body", "hide"]);
    // Activating again starts over.
    t.log.length = 0;
    expect(t.tick("activate")).toBe(false);
    expect(counts(t.log)).toEqual({ show: 1, body: 1, collider: 3, spawn: 2 });
    // Deactivated part way, it undoes only what was done.
    t.log.length = 0;
    expect(t.tick("deactivate")).toBe(true);
    expect(t.log).toEqual(["destroy 1", "destroy 0", "end body", "hide"]);
  });

  it("stops at the deadline, and a hold (an infinite deadline) has no budgets", () => {
    const t = setup(cell({ colliders: 600, groups: [group(500)] }), { collidersPerFrame: 256, actorNodesPerFrame: 64 });
    t.clock.t = 1e9;
    expect(t.activator.activate(K, 10)).toBe(false);
    expect(t.log).toEqual([]);
    t.clock.t = 0;
    expect(t.activator.activate(K, Infinity)).toBe(true);
    expect(counts(t.log)).toEqual({ body: 1, collider: 600, spawn: 1 });
  });

  it("an empty or unknown cell is active at once", () => {
    const t = setup(cell({}));
    expect(t.activator.activate(cellKey(0, 9, 0, 9), 50)).toBe(true);
    expect(t.tick("activate")).toBe(true);
    expect(t.tick("deactivate")).toBe(true);
    expect(t.log).toEqual([]);
  });

  it("allocates nothing in a steady activation frame", async () => {
    const c = cell({ draws: 1, colliders: 1 << 16 });
    const noop = { rows: { show: () => {}, hide: () => {} }, colliders: { begin: () => {}, add: () => {}, end: () => {} }, actors: { spawn: () => {}, destroy: () => {} } };
    const clock = { now: () => 0 };
    const activator = createCellActivator({ cells: { cell: () => c }, budgets: { ...DEFAULT_BUDGETS, collidersPerFrame: 4 }, clock, ...noop });
    let deadline = 1;
    const run = (): void => {
      for (let i = 0; i < 200; i++) activator.activate(K, deadline++);
    };
    for (let i = 0; i < 20; i++) run(); // the progress record, and V8 optimising the path
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/partition\/activation\.ts/, run)).reduce((n, [, bytes]) => n + bytes, 0));
    expect(Math.min(...runs)).toBe(0);
  });
});
