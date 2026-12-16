// ADR 0741: which casters with a mesh of their own move, and where still ones changed, on Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Skeleton } from "@babylonjs/core/Bones/skeleton.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CASCADE_SETTLE_FRAMES } from "../lights/cachedCascade";
import { CasterWatch } from "./cascadeCache";
import { markFadeSource } from "./lodFade";
import { markShadowMoves } from "./movingShadows";
import { cascadeCasterList, type CascadeExpander, type Casters } from "./shadowCulling";

describe("casters a kept cascade follows (ADR 0741)", () => {
  let engine: NullEngine, scene: Scene, watch: CasterWatch;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    watch = new CasterWatch();
  });
  afterEach(() => engine.dispose());

  const box = (name: string, x: number): Mesh => {
    const m = CreateBox(name, { size: 1 }, scene);
    m.position.x = x;
    return m;
  };
  /** A frame with `meshes`: the left sides of the boxes where a still one changed. */
  const frame = (meshes: AbstractMesh[], expander: CascadeExpander | null = null): number[] => {
    const changed: number[] = [];
    scene.incrementRenderId();
    watch.read(meshes, expander, changed);
    return changed.filter((_, i) => i % 6 === 0);
  };

  it("says where a still caster came, left and stopped, and nothing while it moves", () => {
    const a = box("a", 0), b = box("b", 10);
    expect(frame([a, b])).toEqual([-0.5, 9.5]);
    expect(frame([a, b])).toEqual([]);
    a.position.x = 2;
    expect(frame([a, b])).toEqual([-0.5]);
    expect([watch.moves(a), watch.moves(b)]).toEqual([true, false]);
    a.position.x = 3;
    expect(frame([a, b])).toEqual([]);
    for (let i = 1; i < 2 * CASCADE_SETTLE_FRAMES; i++) expect(frame([a, b])).toEqual([]);
    expect(frame([a, b])).toEqual([2.5]); // it had settled once, so it was given twice as long
    expect(watch.moves(a)).toBe(false);
    b.setEnabled(false);
    expect(frame([a, b])).toEqual([9.5]);
    expect(frame([a])).toEqual([]);
  });

  it("counts skinned casters and materials that move by the time as movers, and a new material as a change", () => {
    const skinned = box("skinned", 0), waving = box("waving", 1), plain = box("plain", 2);
    skinned.skeleton = new Skeleton("s", "s", scene);
    waving.material = new StandardMaterial("waving", scene);
    markShadowMoves(waving.material);
    expect(frame([skinned, waving, plain])).toEqual([1.5]);
    expect([skinned, waving, plain].map((m) => watch.moves(m))).toEqual([true, true, false]);
    plain.material = new StandardMaterial("other", scene);
    expect(frame([skinned, waving, plain])).toEqual([1.5, 1.5]);
  });

  it("counts instances of a fade-batch source as movers: their dither changes every frame (ADR 0542 §4)", () => {
    const source = box("fading", 0);
    markFadeSource(source);
    const instance = source.createInstance("fading-1");
    const plain = box("plain", 3);
    expect(frame([instance, plain])).toEqual([2.5]);
    expect([watch.moves(instance), watch.moves(plain)]).toEqual([true, false]);
  });

  it("leaves casters that stand for many to their expander", () => {
    const many = box("many", 0), one = box("one", 5);
    const expander: CascadeExpander = { begin: () => {}, expand: () => false, claims: (m) => m === many, changes: () => {} };
    expect(frame([many, one], expander)).toEqual([4.5]);
  });

  it("lists still and moving casters apart, with the moving ones' boxes", () => {
    const meshes = [box("still", 0), box("moving", 3), box("away", 50)];
    for (const m of meshes) m.computeWorldMatrix(true);
    let which: Casters = "all";
    const boxes: number[] = [];
    const light = Matrix.LookAtLH(new Vector3(0, 30, 0), Vector3.Zero(), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-10, 10, -10, 10, 0, 60));
    const list = cascadeCasterList(() => light, undefined, undefined, undefined, { wanted: () => which, moves: (m) => m !== meshes[0], standing: () => (which === "moving" ? boxes : null) });
    const names = () => list(0, meshes, meshes.length)!.map((m) => m.name);
    expect(names()).toEqual(["still", "moving"]);
    which = "still";
    expect(names()).toEqual(["still"]);
    which = "moving";
    expect(names()).toEqual(["moving"]);
    expect(boxes).toEqual([2.5, -0.5, -0.5, 3.5, 0.5, 0.5]);
  });
});
