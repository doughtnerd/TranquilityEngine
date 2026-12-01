// WorldSync keeping the Editor World in step with the document through undo, redo and jumps, which
// replay many structural changes at once (patch.ts `changesBetween`). The property test at the end
// drives random commands and history moves and compares the live World with a fresh build each step.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../../myco";
import { Assets } from "../../engine";
import type { GameObject } from "../../engine/core/GameObject";
import {
  AddComponent,
  AddNode,
  CommandStack,
  MoveComponent,
  RemoveComponent,
  RemoveNode,
  RenameNode,
  RenameNodeId,
  ReparentNode,
  ReplaceDocument,
  RevertOverrides,
  SceneDocument,
  SetActive,
  SetComponents,
  SetField,
  SetOverrides,
  WorldSync,
  type Command,
  type NodeEntry,
  type OverrideEntry,
  type SceneFile,
} from "./index";

const scene = (nodes: NodeEntry[]): SceneFile => ({ format: "myco.scene@1", nodes });
const T = "engine.Transform";

/** A prefab (root "PR" with children "K" and "K2"), with components of unknown types the World reports as missing. */
const PREFAB = "prefabs/p.prefab.json";
function addPrefab(): void {
  Assets.addSource(
    Assets.fromObject({
      [PREFAB]: {
        format: "myco.scene@1",
        nodes: [
          { id: "root", name: "PR", components: [{ type: T, data: { position: [2, 0, 0] } }, { type: "test.Missing" }] },
          { id: "kid", name: "K", parent: "root", components: [{ type: T }, { type: "test.Other" }] },
          { id: "kid2", name: "K2", parent: "root" },
        ],
      },
    }),
  );
}
afterEach(() => Assets.clearSources());

/** A World subtree as names and children (and the active flag and x position, which commands change). */
function shape(node: GameObject): unknown {
  return { name: node.name, active: node.active, x: node.transform?.position.x ?? null, children: node.children.map(shape) };
}

let engine: Engine;
beforeEach(async () => {
  engine = await Engine.create({ headless: true, kind: "editor" });
});

function open(file: SceneFile) {
  const doc = new SceneDocument(file);
  const stack = new CommandStack(doc);
  const sync = new WorldSync(engine.world, doc);
  sync.build();
  sync.attach(stack);
  const names = (node: GameObject | null) => node!.children.map((n) => n.name);
  return { doc, stack, sync, names, at: (id: string) => sync.nodeFor([id]) };
}

/** The World a fresh build of `doc` makes, as `shape`s of the top-level nodes. */
async function freshShape(doc: SceneDocument): Promise<unknown> {
  const other = await Engine.create({ headless: true, kind: "editor" });
  const sync = new WorldSync(other.world, new SceneDocument(doc.toJSON()));
  return sync.build().children.map(shape);
}

/** Every document node maps to a live World node with its name (a prefab instance's is the prefab's or an override's), under its parent's node. */
function mapsEveryNode({ doc, sync }: ReturnType<typeof open>): boolean {
  return doc.nodes.every((n) => {
    const node = sync.nodeFor([n.id]);
    const parent = n.parent ? sync.nodeFor([n.parent]) : sync.sceneNode;
    return !!node && (!!n.prefab || node.name === (n.name ?? n.id)) && sync.nodeIdOf(node) === n.id && node.parent === parent;
  });
}

describe("WorldSync through history moves", () => {
  it("redo of a step that moved a node into a changed parent doesn't leave the old node behind", () => {
    const s = open(scene([{ id: "a", name: "A" }, { id: "e", name: "E" }]));
    s.stack.beginGroup("Move");
    s.stack.execute(new RenameNode("e", "E2"));
    s.stack.execute(new ReparentNode("a", "e"));
    s.stack.endGroup();
    s.stack.undo();
    expect(s.names(s.sync.sceneNode)).toEqual(["A", "E"]);
    s.stack.redo(); // e is rebuilt (renamed) and brings a with it: a's old top-level node must go
    expect(s.names(s.sync.sceneNode)).toEqual(["E2"]);
    expect(s.names(s.at("e"))).toEqual(["A"]);
    expect(mapsEveryNode(s)).toBe(true);
  });

  it("rebuilds a reparented node, which moves in the file with its children", () => {
    const s = open(scene([{ id: "a", name: "A" }, { id: "b", name: "B", parent: "a" }, { id: "e", name: "E" }]));
    s.stack.execute(new ReparentNode("a", "e"));
    expect(s.doc.nodes.map((n) => n.id)).toEqual(["e", "a", "b"]); // the subtree moves, parents before children
    s.stack.execute(new AddComponent("a", { type: "engine.Transform", data: { position: [5, 0, 0] } })); // rebuilds a
    expect(s.at("b")!.parent).toBe(s.at("a"));
    expect(s.at("a")!.parent).toBe(s.at("e"));
    expect(s.at("a")!.transform!.position.x).toBe(5);
    expect(mapsEveryNode(s)).toBe(true);
  });

  it("keeps the mapping of a node rebuilt in its new place before its old parent is rebuilt", () => {
    const s = open(scene([{ id: "a", name: "A" }, { id: "e", name: "E" }, { id: "f", name: "F", parent: "e" }]));
    s.stack.beginGroup("Edit");
    s.stack.execute(new SetActive("a", false));
    s.stack.execute(new SetActive("e", false));
    s.stack.execute(new ReparentNode("f", "a"));
    s.stack.endGroup();
    s.stack.undo();
    s.stack.redo(); // a is rebuilt (with f), then e, whose old subtree held f's old node
    expect(s.at("f")).not.toBeNull();
    expect(s.at("f")!.parent).toBe(s.at("a"));
    expect(mapsEveryNode(s)).toBe(true);
  });

  it("puts siblings in document order after a move that rebuilds and moves several of them", async () => {
    const before = scene([{ id: "a", name: "A" }, { id: "b", name: "B", parent: "a" }, { id: "e", name: "E" }]);
    const after = scene([{ id: "b", name: "B" }, { id: "a", name: "A", active: false }, { id: "n", name: "N" }, { id: "e", name: "E" }]);
    const s = open(before);
    s.stack.execute(new ReplaceDocument(after, "Replace"));
    s.stack.undo();
    expect(s.sync.sceneNode!.children.map(shape)).toEqual(await freshShape(s.doc));
    s.stack.redo(); // a, b and n rebuilt and e moved, all as one batch
    expect(s.names(s.sync.sceneNode)).toEqual(["B", "A", "N", "E"]);
    expect(mapsEveryNode(s)).toBe(true);
  });

  it("keeps a scene node moved into a prefab instance after the instance's own children, as a build does", async () => {
    addPrefab();
    const s = open(scene([{ id: "i", prefab: PREFAB }, { id: "a", name: "A" }, { id: "b", name: "B" }]));
    s.stack.execute(new ReparentNode("a", "i"));
    s.stack.execute(new ReparentNode("b", "i", 0)); // before a
    expect(s.names(s.at("i"))).toEqual(["K", "K2", "B", "A"]);
    s.stack.undo();
    s.stack.execute(new RenameNode("a", "A2")); // a rebuilt in place
    expect(s.names(s.at("i"))).toEqual(["K", "K2", "A2"]);
    expect(s.sync.sceneNode!.children.map(shape)).toEqual(await freshShape(s.doc));
  });

  it("shows an instance root's name and active overrides over its entry's own, as a build does", async () => {
    addPrefab();
    const s = open(scene([{ id: "i", prefab: PREFAB, overrides: [{ target: [], name: "Over", active: true }] }]));
    expect(s.at("i")!.name).toBe("Over");
    s.stack.execute(new SetActive("i", false));
    expect(s.at("i")!.active).toBe(true);
    s.stack.execute(new RenameNode("i", "Entry"));
    expect(s.at("i")!.name).toBe("Over");
    expect(s.sync.sceneNode!.children.map(shape)).toEqual(await freshShape(s.doc));
  });

  it("matches a fresh build after every command, undo, redo and jump (random sequences)", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed;
      const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
      engine = await Engine.create({ headless: true, kind: "editor" });
      const s = open(
        scene([
          { id: "a", name: "A", components: [{ type: "engine.Transform", data: { position: [1, 0, 0] } }] },
          { id: "b", name: "B", parent: "a" },
          { id: "c", name: "C", parent: "a" },
          { id: "d", name: "D", parent: "b" },
          { id: "e", name: "E" },
          { id: "f", name: "F", parent: "e" },
          { id: "g", name: "G" },
        ]),
      );
      const done: string[] = [];
      let added = 0;
      for (let step = 0; step < 40; step++) {
        const ids = s.doc.nodes.map((n) => n.id);
        const roll = random();
        let command: Command | null = null;
        if (roll < 0.15 && s.stack.canUndo) done.push(`undo ${s.stack.undo()}`);
        else if (roll < 0.25 && s.stack.canRedo) done.push(`redo ${s.stack.redo()}`);
        else if (roll < 0.3) done.push(`jump ${s.stack.jumpTo(pick(s.stack.allStates).seq)}`);
        else if (roll < 0.45) {
          const id = `n${added++}`;
          command = new AddNode([{ id, name: id.toUpperCase() }, { id: `${id}c`, name: `${id.toUpperCase()}c`, parent: id }], { parent: random() < 0.3 ? null : pick(ids), index: Math.floor(random() * 3) });
        } else if (roll < 0.55 && ids.length > 1) command = new RemoveNode(pick(ids));
        else if (roll < 0.75 && ids.length) {
          const node = pick(ids);
          command = new ReparentNode(node, pick([null, ...ids.filter((i) => !s.doc.subtree(node).includes(i))]), random() < 0.3 ? undefined : Math.floor(random() * 3));
        } else if (roll < 0.82 && ids.length) command = new RenameNode(pick(ids), `R${step}`);
        else if (roll < 0.88 && ids.length) command = new SetActive(pick(ids), random() < 0.5);
        else if (roll < 0.95 && ids.length) command = new SetField(pick(ids), "engine.Transform", "position", [step, 0, 0]);
        else if (ids.length) {
          const node = pick(ids);
          const count = s.doc.components(node).length;
          if (count > 0) command = new MoveComponent(node, 0, count - 1);
        }
        if (command) {
          done.push(command.label);
          s.stack.execute(command);
        }
        const why = `seed ${seed}: ${done.join(", ")}`;
        expect(s.sync.sceneNode!.children.map(shape), why).toEqual(await freshShape(s.doc));
        expect(mapsEveryNode(s), why).toBe(true);
      }
    }
  }, 60_000);

  // The second run adds the command kinds the first doesn't make: prefab instances and their overrides (set and
  // reverted), Change Id, component lists replaced, added and removed (unknown types included, which the World
  // reports as missing), whole-document replacements, groups (ended and cancelled) and commands that throw.
  it("matches a fresh build with prefab, Change Id, component list, replace and group edits (random sequences)", async () => {
    addPrefab();
    const components = [{ type: T, data: { position: [3, 0, 0] } }, { type: "test.A" }, { type: "test.B", data: { n: 1 } }];
    /** A World subtree as `shape` has it, plus each node's document path and the components reported missing there. */
    const deepShape = (sync: WorldSync, node: GameObject): unknown => {
      const path = sync.pathOf(node);
      return {
        name: node.name,
        active: node.active,
        x: node.transform?.position.x ?? null,
        path,
        missing: path ? sync.missingComponents(path).map((c) => c.type) : [],
        children: node.children.map((c) => deepShape(sync, c)),
      };
    };
    const freshDeep = async (doc: SceneDocument) => {
      const other = await Engine.create({ headless: true, kind: "editor" });
      const sync = new WorldSync(other.world, new SceneDocument(doc.toJSON()));
      return sync.build().children.map((c) => deepShape(sync, c));
    };
    const overrideChoices = (step: number): OverrideEntry[] => [
      { target: ["kid"], name: `K${step}` },
      { target: ["kid"], active: false },
      { target: [], name: `I${step}` },
      { target: ["kid2"], addNodes: [{ id: `x${step}`, name: `X${step}` }] },
      { target: [], order: ["test.Missing", T] },
      { target: ["kid"], removeComponent: "test.Other" },
      { target: ["kid"], component: T, field: "position", value: [step, 0, 0] },
    ];

    for (let seed = 1; seed <= 30; seed++) {
      let state = seed * 7919;
      const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
      engine = await Engine.create({ headless: true, kind: "editor" });
      const s = open(
        scene([
          { id: "a", name: "A", components: [{ type: T, data: { position: [1, 0, 0] } }, { type: "test.A" }] },
          { id: "b", name: "B", parent: "a" },
          { id: "i", prefab: PREFAB, parent: "a" },
          { id: "e", name: "E" },
          { id: "j", prefab: PREFAB, overrides: [{ target: ["kid"], name: "KJ" }] },
        ]),
      );
      const done: string[] = [];
      let added = 0;
      const command = (step: number): Command | null => {
        const ids = s.doc.nodes.map((n) => n.id);
        if (!ids.length) return new AddNode({ id: `n${added++}`, name: "N" });
        const node = pick(ids);
        const entry = s.doc.node(node);
        const roll = random();
        if (roll < 0.12) {
          const id = `n${added++}`;
          const entries: NodeEntry[] = random() < 0.5 ? [{ id, prefab: PREFAB }] : [{ id, name: id }, { id: `${id}c`, name: `${id}c`, parent: id }];
          return new AddNode(entries, { parent: random() < 0.3 ? null : node, index: Math.floor(random() * 3) });
        }
        if (roll < 0.2 && ids.length > 1) return new RemoveNode(node);
        if (roll < 0.3) return new ReparentNode(node, pick([null, ...ids.filter((x) => !s.doc.subtree(node).includes(x))]), random() < 0.3 ? undefined : Math.floor(random() * 3));
        if (roll < 0.4) {
          const to = `${node}${step}`;
          return s.doc.has(to) ? null : new RenameNodeId(node, to);
        }
        if (roll < 0.55 && entry.prefab) {
          const next = [...(entry.overrides ?? []), pick(overrideChoices(step))];
          return new SetOverrides(node, "Override", random() < 0.3 ? next.slice(1) : next);
        }
        if (roll < 0.6 && entry.prefab) return new RevertOverrides(node, "Revert", () => random() < 0.5);
        if (roll < 0.68) return new SetComponents(node, [...components].sort(() => random() - 0.5).slice(0, Math.floor(random() * 4)));
        if (roll < 0.74) return new AddComponent(node, pick(components), Math.floor(random() * 3)); // throws on an instance
        if (roll < 0.8) return new RemoveComponent(node, Math.floor(random() * 3)); // throws past the end
        if (roll < 0.86) {
          // The document as a project-wide edit leaves it: a subtree moved to the end and one node switched off.
          const file = s.doc.toJSON();
          const moved = new Set(s.doc.subtree(node));
          const off = pick(ids);
          const nodes = [...file.nodes.filter((n) => !moved.has(n.id)), ...file.nodes.filter((n) => moved.has(n.id))].map((n) => (n.id === off ? { ...n, active: false } : n));
          return new ReplaceDocument({ ...file, nodes }, "Replace");
        }
        if (roll < 0.93) return new RenameNode(node, `R${step}`);
        return new SetActive(node, random() < 0.5);
      };
      const run = (c: Command | null) => {
        if (!c) return;
        try {
          s.stack.execute(c);
          done.push(c.label);
        } catch {
          done.push(`${c.label} (threw)`);
        }
      };
      for (let step = 0; step < 40; step++) {
        const roll = random();
        if (roll < 0.12 && s.stack.canUndo) done.push(`undo ${s.stack.undo()}`);
        else if (roll < 0.2 && s.stack.canRedo) done.push(`redo ${s.stack.redo()}`);
        else if (roll < 0.25) done.push(`jump ${s.stack.jumpTo(pick(s.stack.allStates).seq)}`);
        else if (roll < 0.35) {
          s.stack.beginGroup("Group");
          run(command(step));
          run(command(step + 1000));
          if (random() < 0.4) done.push(`cancel ${s.stack.cancelGroup()}`);
          else {
            s.stack.endGroup();
            done.push("end group");
          }
        } else run(command(step));
        const why = `seed ${seed}: ${done.join(", ")}`;
        expect(s.sync.sceneNode!.children.map((c) => deepShape(s.sync, c)), why).toEqual(await freshDeep(s.doc));
        expect(mapsEveryNode(s), why).toBe(true);
      }
    }
  }, 120_000);
});
