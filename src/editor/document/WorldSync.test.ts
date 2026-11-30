// WorldSync keeping the Editor World in step with the document through undo, redo and jumps, which
// replay many structural changes at once (patch.ts `changesBetween`). The property test at the end
// drives random commands and history moves and compares the live World with a fresh build each step.
import { beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../../myco";
import type { GameObject } from "../../engine/core/GameObject";
import {
  AddComponent,
  AddNode,
  CommandStack,
  MoveComponent,
  RemoveNode,
  RenameNode,
  ReparentNode,
  ReplaceDocument,
  SceneDocument,
  SetActive,
  SetField,
  WorldSync,
  type Command,
  type NodeEntry,
  type SceneFile,
} from "./index";

const scene = (nodes: NodeEntry[]): SceneFile => ({ format: "myco.scene@1", nodes });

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

/** Every document node maps to a live World node with its name, under its parent's node. */
function mapsEveryNode({ doc, sync }: ReturnType<typeof open>): boolean {
  return doc.nodes.every((n) => {
    const node = sync.nodeFor([n.id]);
    const parent = n.parent ? sync.nodeFor([n.parent]) : sync.sceneNode;
    return !!node && node.name === (n.name ?? n.id) && sync.nodeIdOf(node) === n.id && node.parent === parent;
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
});
