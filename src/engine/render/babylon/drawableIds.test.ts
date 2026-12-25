// ADR 0827 stage (a), task A2: the render interface's drawable ids on the Babylon backend (`drawableIds.ts`, over
// `handleRows.ts`). A mesh keeps one id while it lives, the id resolves back to it, a disposed mesh's id resolves to
// nothing (not to the mesh that takes its row next), a clone gets its own, and the sinks and expanders turn lists of
// one into the other.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DrawableId } from "../feature/ids";
import type { CascadeExpander } from "../feature/view";
import { drawableOf, DrawableSink, idCascadesOf, meshCascadesOf, meshOfDrawable, MeshSink } from "./drawableIds";
import type { CascadeExpander as MeshCascadeExpander } from "./shadowCulling";

describe("drawable ids on the Babylon backend (ADR 0827 A2)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("gives a mesh one id while it lives, a small integer that resolves back to it", () => {
    const a = CreateBox("a", {}, scene), b = CreateBox("b", {}, scene);
    const id = drawableOf(a);
    expect(id).not.toBe(0); // 0 is the null handle
    expect(Number.isInteger(id) && id > 0 && id < 2 ** 30).toBe(true); // never boxed
    expect(drawableOf(a)).toBe(id);
    expect(drawableOf(b)).not.toBe(id);
    expect(meshOfDrawable(id)).toBe(a);
    expect(meshOfDrawable(drawableOf(b))).toBe(b);
    expect(meshOfDrawable(0 as DrawableId)).toBeNull();
    expect(meshOfDrawable(((1 << 22) - 1) as DrawableId)).toBeNull(); // an id never given
  });

  it("resolves a disposed mesh's id to nothing, even once another mesh takes its row", () => {
    const gone = CreateBox("gone", {}, scene);
    const id = drawableOf(gone);
    gone.dispose();
    expect(meshOfDrawable(id)).toBeNull();
    const next = CreateBox("next", {}, scene);
    const nextId = drawableOf(next);
    expect(nextId).not.toBe(id);
    expect(nextId & ((1 << 22) - 1)).toBe(id & ((1 << 22) - 1)); // the freed row, a generation on
    expect(meshOfDrawable(id)).toBeNull();
    expect(meshOfDrawable(nextId)).toBe(next);
  });

  it("never gives an id twice: a row reused until its generations run out is retired", () => {
    const seen = new Set<number>();
    const first = CreateBox("first", {}, scene);
    const firstId = drawableOf(first);
    seen.add(firstId);
    first.dispose();
    for (let i = 0; i < 600; i++) {
      const mesh = CreateBox("m", {}, scene);
      const id = drawableOf(mesh);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(meshOfDrawable(firstId)).toBeNull(); // the kept id never names a later mesh
      mesh.dispose();
    }
  });

  it("gives a clone an id of its own", () => {
    const a = CreateBox("a", {}, scene);
    const id = drawableOf(a);
    const clone = a.clone("a2")!;
    expect(drawableOf(clone)).not.toBe(id);
    expect(meshOfDrawable(drawableOf(clone))).toBe(clone);
    expect(meshOfDrawable(id)).toBe(a);
  });

  it("turns a list of meshes into ids and back in place, dropping ids that name nothing", () => {
    const a = CreateBox("a", {}, scene), b = CreateBox("b", {}, scene), c = CreateBox("c", {}, scene);
    const ids: DrawableId[] = [];
    const toIds = new DrawableSink();
    for (const m of [a, b, c]) toIds.into(ids).push(m);
    expect(ids).toEqual([a, b, c].map(drawableOf));
    c.dispose();
    const meshes: AbstractMesh[] = [];
    const toMeshes = new MeshSink().into(meshes);
    for (const id of ids) toMeshes.push(id);
    expect(meshes).toEqual([a, b]);
  });

  it("hands the backend's own expander back whole, and adapts a neutral one both ways", () => {
    const a = CreateBox("a", {}, scene), twin = CreateBox("twin", {}, scene);
    const backend = { expand: (m: AbstractMesh, out: AbstractMesh[]) => (m === a ? (out.push(twin), true) : false), claims: (m: AbstractMesh) => m === a, clusterVersion: () => 3 } as unknown as MeshCascadeExpander;
    const neutral = idCascadesOf(backend);
    expect(meshCascadesOf(neutral)).toBe(backend); // never turned into ids and back
    const ids: DrawableId[] = [];
    expect(neutral.expand(drawableOf(a), { push: (id) => void ids.push(id) })).toBe(true);
    expect(ids).toEqual([drawableOf(twin)]);
    expect(neutral.claims(drawableOf(a)) && !neutral.claims(drawableOf(twin))).toBe(true);
    expect(neutral.clusterVersion(drawableOf(a))).toBe(3);

    const own: CascadeExpander = { expand: (d, out) => (d === drawableOf(a) ? (out.push(drawableOf(twin)), true) : false), claims: (d) => d === drawableOf(a) } as CascadeExpander;
    const adapted = meshCascadesOf(own);
    const meshes: AbstractMesh[] = [];
    expect(adapted.expand(a, meshes)).toBe(true);
    expect(meshes).toEqual([twin]);
    expect(adapted.claims(a) && !adapted.claims(twin)).toBe(true);
  });
});
