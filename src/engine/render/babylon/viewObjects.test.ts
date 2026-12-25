// ADR 0542 §3: each view's object list is the scene's meshes no per-view feature owns, plus what each chose for the
// view; probe lists can leave meshes out (the editor's); cascade expanders combine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MeshDrawing as ViewDrawing } from "./feature";
import { aabbInPlanes, type CascadeExpander } from "./shadowCulling";
import { CascadeUnion, ViewObjectLists } from "./viewObjects";

describe("per-view object lists (ADR 0542 §3)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  const drawing = (owned: AbstractMesh[], perView: AbstractMesh[][], cascades: CascadeExpander | null = null): ViewDrawing => ({
    owns: (m) => owned.includes(m),
    meshes: (i, out) => {
      for (const m of perView[i] ?? []) out.push(m);
    },
    cascades,
  });

  it("lists the scene's other meshes in every view, and each drawing's choice per view", () => {
    const sprite = new Mesh("sprite", scene), water = new Mesh("water", scene);
    const lod0 = new Mesh("lod0", scene), lod1 = new Mesh("lod1", scene), pooled = new Mesh("pooled", scene);
    const lists = new ViewObjectLists(scene).build([drawing([lod0, lod1, pooled], [[lod1], [lod0], []])], 3);
    const names = lists.map((l) => l.map((m) => m.name));
    expect(names).toEqual([
      ["sprite", "water", "lod1"],
      ["sprite", "water", "lod0"],
      ["sprite", "water"],
    ]);
    expect(sprite && water).toBeTruthy();
  });

  it("leaves out what a view's exclusion rejects from the scene's meshes, not from a drawing's choice", () => {
    const grid = new Mesh("grid", scene);
    new Mesh("rock", scene);
    const chosen = new Mesh("chosen", scene);
    const lists = new ViewObjectLists(scene).build([drawing([chosen], [[chosen], [chosen]])], 2, (i) => (i === 1 ? (m) => m === grid || m === chosen : null));
    expect(lists.map((l) => l.map((m) => m.name))).toEqual([
      ["grid", "rock", "chosen"],
      ["rock", "chosen"],
    ]);
  });

  it("keeps the unowned meshes from frame to frame: asks only about new meshes, and again after a removal or with other drawings (CPU pass 3)", () => {
    const sprite = new Mesh("sprite", scene);
    const lod0 = new Mesh("lod0", scene);
    const owned: AbstractMesh[] = [lod0];
    let asked: string[] = [];
    const counting: ViewDrawing = { ...drawing(owned, [[lod0]]), owns: (m) => (asked.push(m.name), owned.includes(m)) };
    const objects = new ViewObjectLists(scene);
    const names = () => objects.build([counting], 1)[0]!.map((m) => m.name);
    expect(names()).toEqual(["sprite", "lod0"]);
    expect(asked).toEqual(["sprite", "lod0"]);
    asked = [];
    expect(names()).toEqual(["sprite", "lod0"]);
    expect(asked).toEqual([]); // a steady frame asks nothing
    const water = new Mesh("water", scene);
    const lod1 = new Mesh("lod1", scene);
    owned.push(lod1); // a drawing owns what it makes from the start
    expect(names()).toEqual(["sprite", "water", "lod0"]);
    expect(asked).toEqual(["water", "lod1"]);
    asked = [];
    sprite.dispose();
    expect(names()).toEqual(["water", "lod0"]);
    expect(asked).toEqual(["lod0", "water", "lod1"]); // a removal: the list is made again
    asked = [];
    const other = drawing([], [[]]);
    expect(objects.build([counting, other], 1)[0]!.map((m) => m.name)).toEqual(["water", "lod0"]);
    expect(asked).toEqual(["lod0", "water", "lod1"]); // other drawings: the list is made again
  });

  it("combines cascade expanders: the first that claims a caster expands it", () => {
    const a = new Mesh("a", scene), b = new Mesh("b", scene), out = new Mesh("out", scene);
    const claim = (mine: AbstractMesh): CascadeExpander => ({ begin: () => {}, beginReach: () => {}, expand: (m, o) => (m === mine ? (o.push(out), true) : false), claims: (m) => m === mine, changes: (o) => o.push(1), movingBoxes: (o) => o.push(2), clusterVersion: (m) => (m === mine ? 5 : 0), castsThroughClusters: (m, i) => m === mine && i === 1 });
    const union = new CascadeUnion();
    expect(union.of([drawing([], [])])).toBeNull();
    const one = claim(a);
    expect(union.of([drawing([], [], one)])).toBe(one);
    const both = union.of([drawing([], [], claim(a)), drawing([], [], claim(b))])!;
    const got: AbstractMesh[] = [];
    expect(both.expand(b, got)).toBe(true);
    expect(both.expand(out, got)).toBe(false);
    expect(got).toEqual([out]);
    expect([both.claims(b), both.claims(out)]).toEqual([true, false]);
    const changed: number[] = [];
    both.changes(changed);
    expect(changed).toEqual([1, 1]);
    const moving: number[] = [];
    both.movingBoxes(moving);
    expect(moving).toEqual([2, 2]);
    // 0782 T25: an instance casts through clusters if its expander says so; the version changes with any expander's.
    expect([both.castsThroughClusters(b, 1), both.castsThroughClusters(b, 0), both.castsThroughClusters(out, 1)]).toEqual([true, false, false]);
    expect(both.clusterVersion(a)).not.toBe(both.clusterVersion(out));
  });

  it("tests a world AABB against planes by its corner furthest along each normal", () => {
    const planes = [new Plane(1, 0, 0, 0), new Plane(0, 1, 0, -2)]; // x ≥ 0, y ≥ 2
    expect(aabbInPlanes([-1, 1, 0, 0.5, 3, 1], planes)).toBe(true); // reaches x 0.5, y 3
    expect(aabbInPlanes([-1, 1, 0, -0.1, 3, 1], planes)).toBe(false);
    expect(aabbInPlanes([0, 0, 0, 1, 1.9, 1], planes)).toBe(false);
    expect(aabbInPlanes([9, 9, 9, 0, 0, 0, 1, 2, 0, 2, 3, 1], planes, 6)).toBe(true);
  });
});
