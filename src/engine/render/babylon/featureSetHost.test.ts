// ADR 0827 stage (a), seam T11: where the adapter's two halves meet. A drawable a neutral feature makes through
// `RenderHost.drawables` has the id its mesh has on this backend (`drawableIds.ts`), so the feature set resolves the
// feature's casters, drawings and drawn shapes to that mesh, and a stale id to nothing; the feature set disposes the host
// it built its features from; a registration's `builtins` are loaded before its feature is built, and a feature asking
// `makeBuiltin` for a key it didn't declare is told so.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Camera } from "../components";
import { DRAWABLE_FLAGS, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../core/abi.generated";
import { defineRenderFeature, type BuiltinFeatureKey, type RenderFeature, type RenderFeatureFactory, type RenderHost } from "../feature/host";
import type { DrawableId } from "../feature/ids";
import type { MeshDesc } from "../feature/services";
import type { ViewDrawing } from "../feature/view";
import { renderSpace } from "../renderOrigin";
import { _registerRenderFeature, type RenderFeatureSpec } from "../renderFeatures";
import { BabylonRenderer } from "./BabylonRenderer";
import { drawableOf, meshOfDrawable } from "./drawableIds";
import type { BabylonFeatureFactory, BabylonFeatureHost } from "./feature";
import type { BabylonRenderHost } from "./featureHost";
import { loadPluginFeatures, RenderFeatureSet, type PluginFeature } from "./featureSet";
import { loadBuiltin } from "./hostBuiltins";

/** One triangle, one submesh. */
const TRIANGLE: MeshDesc = {
  vertexLayout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV,
  vertexCount: 3,
  vertices: new Float32Array([0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, -1, 1, 0, 0, 1, 0, 0, 0, -1, 0, 1]),
  indices: new Uint16Array([0, 1, 2]),
  bounds: [0, 0, 0, 1, 1, 0],
  submeshes: [{ firstIndex: 0, indexCount: 3, materialSlot: 0 }],
};

const INDEX = (1 << 22) - 1;

describe("the render interface's adapter, where its halves meet (ADR 0827, seam T11)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer | null = null;
  let world: World;
  const unregister: (() => void)[] = [];
  const spec = (name: string, lazy = false): RenderFeatureSpec => ({ name, phase: "content", types: [], lazy, ...(lazy ? { needed: () => true } : {}) });
  const plugged = (name: string, factory: RenderFeatureFactory | BabylonFeatureFactory, builtins?: readonly BuiltinFeatureKey[]): PluginFeature => ({
    registration: { spec: spec(name), load: async () => factory, ...(builtins ? { builtins } : {}) },
    factory,
  });

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
  });
  afterEach(() => {
    while (unregister.length > 0) unregister.pop()!();
    renderer?.dispose();
    renderer = null;
    nullEngine.dispose();
    Assets.clearSources();
  });

  /** The core host a plugin's factory gets, from a renderer on NullEngine that has drawn `world` once (its render origin). */
  const coreHost = (): BabylonFeatureHost => {
    let host: BabylonFeatureHost | null = null;
    const probe: BabylonFeatureFactory = (h) => ((host = h), { sync: () => {}, dispose: () => {} });
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [plugged("probe", probe)], { studio: null });
    renderer.sync(world);
    return host!;
  };

  /** A feature set whose one plugin feature makes a drawable when built and names it in every hook that carries ids. */
  function makerSet(babylon: BabylonFeatureHost) {
    const drawer = GameObject.create("drawn").addBehavior(Camera);
    const made: { host: BabylonRenderHost | null; id: DrawableId } = { host: null, id: 0 as DrawableId };
    const drawing: ViewDrawing = { owns: (d) => d === made.id, meshes: (_i, out) => out.push(made.id), cascades: null };
    const feature: RenderFeature = {
      sync: () => {},
      dispose: () => {},
      casters: (out) => out.push(made.id),
      prepareViews: () => drawing,
      drawn: () => [{ component: drawer, shape: { kind: "meshes", drawables: [made.id] }, order: 0 }],
    };
    const factory = defineRenderFeature<RenderFeatureFactory>((h: RenderHost) => {
      made.host = h as BabylonRenderHost;
      made.id = h.drawables.create({ mesh: h.meshes.create(TRIANGLE), materials: [], flags: DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.CAST_SHADOW, owner: 1 })!;
      return feature;
    });
    const set = new RenderFeatureSet([], [plugged("maker", factory)], babylon);
    return { set, made, view: { view: null, camera: null, visibility: { key: "eye" }, result: null } as never };
  }

  const castersOf = (set: RenderFeatureSet): AbstractMesh[] => {
    const out: AbstractMesh[] = [];
    set.casters(out);
    return out;
  };
  const drawnOf = (set: RenderFeatureSet) => [...set.drawn(() => null)].map((d) => d.shape);

  it("names a drawable the feature makes by its mesh's id: its casters, drawings and drawn shapes are that mesh", () => {
    const babylon = coreHost();
    const first = CreateBox("first", {}, babylon.scene);
    drawableOf(first); // a mesh named before the feature's drawable: it must never stand in for it
    const { set, made, view } = makerSet(babylon);
    const mesh = made.host!.drawables.mesh(made.id)!;
    expect(mesh).not.toBeNull();
    expect(drawableOf(mesh)).toBe(made.id); // one id, whichever side asks
    expect(meshOfDrawable(made.id)).toBe(mesh);
    expect(castersOf(set)).toEqual([mesh]);
    expect(drawnOf(set)).toEqual([{ kind: "meshes", meshes: [mesh] }]);
    const [listed] = set.prepareViews([view], null);
    expect(listed!.owns(mesh)).toBe(true);
    expect(listed!.owns(first)).toBe(false);
    const meshes: AbstractMesh[] = [];
    listed!.meshes(0, meshes);
    expect(meshes).toEqual([mesh]);
    set.dispose();
  });

  it("resolves a freed drawable's id to nothing in both directions, once another drawable takes its row", () => {
    const babylon = coreHost();
    const { set, made } = makerSet(babylon);
    const host = made.host!;
    const id = made.id;
    const mesh = host.drawables.mesh(id)!;
    host.drawables.free(id);
    expect(mesh.isDisposed()).toBe(true);
    const next = host.drawables.create({ mesh: host.meshes.create(TRIANGLE), materials: [], flags: DRAWABLE_FLAGS.VISIBLE, owner: 2 })!;
    expect(next & INDEX).toBe(id & INDEX); // the freed row, a generation on
    expect(next).not.toBe(id);
    const nextMesh = host.drawables.mesh(next)!;
    expect(meshOfDrawable(id)).toBeNull();
    expect(host.drawables.mesh(id)).toBeNull();
    expect(drawableOf(nextMesh)).toBe(next);
    expect(meshOfDrawable(next)).toBe(nextMesh);
    expect(castersOf(set)).toEqual([]); // the feature still names the stale id: it casts nothing
    expect(drawnOf(set)).toEqual([{ kind: "meshes", meshes: [] }]);
    set.dispose();
  });

  it("gives an adopted mesh the id it has, whichever side names it first", () => {
    const babylon = coreHost();
    const { set, made } = makerSet(babylon);
    const drawables = made.host!.drawables;
    const named = CreateBox("named", {}, babylon.scene);
    const before = drawableOf(named);
    expect(drawables.adopt(named)).toBe(before);
    expect(drawables.adopt(named)).toBe(before); // adopted twice: one id
    expect(drawables.mesh(before)).toBe(named);
    const fresh = CreateBox("fresh", {}, babylon.scene);
    const adopted = drawables.adopt(fresh)!;
    expect(drawableOf(fresh)).toBe(adopted);
    expect(meshOfDrawable(adopted)).toBe(fresh);
    drawables.free(adopted); // forgotten, not disposed: the mesh keeps its id while it lives
    expect(fresh.isDisposed()).toBe(false);
    expect(drawables.mesh(adopted)).toBeNull();
    expect(drawableOf(fresh)).toBe(adopted);
    set.dispose();
  });

  it("disposes the host it built its features from, once, after them", () => {
    const babylon = coreHost();
    const { set, made } = makerSet(babylon);
    const mesh = made.host!.drawables.mesh(made.id)!;
    const listening = (): string[] => renderSpace(world).listeners.names().filter((n) => n.startsWith("render interface drawables"));
    expect(listening()).toHaveLength(1);
    set.dispose();
    expect(mesh.isDisposed()).toBe(true);
    expect(listening()).toEqual([]);
    expect(() => set.dispose()).not.toThrow();
  });

  it("loads an eager feature's declared built-in drawers before building it", async () => {
    let made: RenderFeature | null = null;
    const factory = defineRenderFeature<RenderFeatureFactory>((h) => ((made = h.makeBuiltin("water", {})), made));
    unregister.push(_registerRenderFeature({ spec: spec("t11.eager"), builtins: ["water"], load: async () => factory }));
    const plugins = (await loadPluginFeatures()).filter((p) => p.registration.spec.name === "t11.eager");
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, plugins, { studio: null });
    expect(made).not.toBeNull();
  });

  it("loads a lazy feature's declared built-in drawers with its factory, before building it", async () => {
    let made: RenderFeature | null = null;
    const factory = defineRenderFeature<RenderFeatureFactory>((h) => ((made = h.makeBuiltin("probeVolumes", {})), made));
    unregister.push(_registerRenderFeature({ spec: spec("t11.lazy", true), builtins: ["probeVolumes"], load: async () => factory }));
    const plugins = (await loadPluginFeatures()).filter((p) => p.registration.spec.name === "t11.lazy");
    expect(plugins[0]!.factory).toBeNull(); // lazy: loaded on first need
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, plugins, { studio: null });
    for (let i = 0; i < 100 && made === null; i++) {
      renderer.sync(world); // the World needs it: it loads
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(made).not.toBeNull();
  });

  it("refuses a built-in drawer the feature's registration doesn't declare, naming the key and `builtins`", async () => {
    await loadBuiltin("meshes"); // loaded: only the declaration is missing
    let error: unknown = null;
    const factory = defineRenderFeature<RenderFeatureFactory>((h) => {
      try {
        h.makeBuiltin("meshes", {});
      } catch (e) {
        error = e;
      }
      return { sync: () => {}, dispose: () => {} };
    });
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, [plugged("t11.undeclared", factory, ["sprites"])], { studio: null });
    expect(String(error)).toMatch(/makeBuiltin\("meshes"\).*"t11\.undeclared".*`builtins`/);
  });
});
