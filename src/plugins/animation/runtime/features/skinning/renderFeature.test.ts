// ADR 0827 stage (a), task A8: the skinning render feature through the render interface alone. Built from a host whose
// only service is the skinning drawer (`makeBuiltin("skinning")`), it drives that drawer's port (`SkinHost`): a
// SkinnedMeshRenderer becomes a skinned drawable whose bone palette is a handle written through the drawer, and every
// hook (casters, drawn shapes, describe) names it by its drawable id. The Babylon side of the port is
// `render/babylon/builtinSkinning.test.ts`.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager, SkinnedMeshRenderer } from "../../../../../myco";
import type { World } from "../../../../../engine/core/World";
import type { DrawableId, PaletteId, RenderFeature, RenderHost, SkinHost, SkinnedDrawable, SkinningBuiltinOptions } from "../../../../../engine/render/feature";
import { createSkinningFeature } from "./renderFeature";
import { SKINNED_SCENE } from "./scene";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

async function world(): Promise<World> {
  const engine = await Engine.create({ headless: true, assets: Assets.fromObject({ "s.scene.json": { format: "myco.scene@1", nodes: [] } }) });
  engines.push(engine);
  await SceneManager.load("s.scene.json");
  return engine.world as unknown as World;
}

/** A skinning drawer that records what the feature asks of it. Drawables are 100 + their index, palettes 1 + theirs. */
function recordingSkin() {
  const palettes: { label: string; writes: Float32Array[]; freed: boolean }[] = [];
  const drawables: { id: DrawableId; name: string; palette: PaletteId | null; disposed: boolean; drawn: object }[] = [];
  const skin: SkinHost = {
    palette(label) {
      palettes.push({ label, writes: [], freed: false });
      return palettes.length as PaletteId;
    },
    writePalette: (p, m) => void palettes[p - 1]!.writes.push(m.slice()),
    freePalette: (p) => void (palettes[p - 1]!.freed = true),
    create(source, name): SkinnedDrawable {
      const rec = { id: (100 + drawables.length) as DrawableId, name, palette: null as PaletteId | null, disposed: false, drawn: { backendMesh: name } };
      drawables.push(rec);
      return {
        drawable: rec.id,
        source,
        levelCount: 1,
        level: () => rec.id,
        showLevels: () => {},
        lost: false,
        setPalette: (p) => void (rec.palette = p),
        setMorphWeights: () => {},
        dispatch: () => {},
        setWorldMatrix: () => {},
        setBounds: () => {},
        setEnabled: () => {},
        setShadows: () => {},
        setLayer: () => {},
        setMaterials: () => {},
        dispose: () => void (rec.disposed = true),
      };
    },
    endDispatches: () => {},
    drawableOf: (drawn) => drawables.find((d) => d.drawn === drawn)?.id ?? null,
    warmItem: (key) => ({ key, build: () => null }),
  };
  return { skin, palettes, drawables };
}

/** The feature built from a host that serves the skinning drawer and nothing else. */
function build(skin: SkinHost): RenderFeature {
  const host = new Proxy({} as RenderHost, {
    get(_target, key) {
      if (key !== "makeBuiltin") throw new Error(`the skinning feature asked its host for ${String(key)}`);
      return (builtin: string, options: SkinningBuiltinOptions) => {
        expect(builtin).toBe("skinning");
        return options.feature(skin);
      };
    },
  });
  return createSkinningFeature(SKINNED_SCENE)(host);
}

const ctx = { view: null, viewInfo: null, ready: true };

describe("the skinning render feature on the render interface (ADR 0827 A8)", () => {
  it("draws a SkinnedMeshRenderer as a drawable of the drawer, skinned from a palette written through the drawer", async () => {
    const w = await world();
    const rec = recordingSkin();
    const feature = build(rec.skin);
    const r = GameObject.create("Crate").addComponent(SkinnedMeshRenderer);
    r.mesh = "builtin:cube"; // no skin: the bind pose
    feature.sync(w, ctx);
    expect(rec.drawables.map((d) => d.name)).toEqual(["Crate:cube"]);
    const [drawable] = rec.drawables;
    // The palette: one handle for the renderer (no skeleton: the bind pose), identities written once, named on the drawable.
    expect(rec.palettes.map((p) => p.label)).toEqual(["bind pose"]);
    expect(rec.palettes[0]!.writes).toHaveLength(1);
    expect(Array.from(rec.palettes[0]!.writes[0]!.subarray(0, 12))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(drawable!.palette).toBe(1);
    feature.sync(w, ctx); // nothing changed: no second write
    expect(rec.palettes[0]!.writes).toHaveLength(1);

    // Every hook names it by its drawable id.
    const casters: DrawableId[] = [];
    feature.casters!({ push: (d) => void casters.push(d) });
    expect(casters).toEqual([drawable!.id]);
    expect([...feature.drawn!()].map((d) => [d.component, d.shape])).toEqual([[r, { kind: "meshes", drawables: [drawable!.id] }]]);
    expect(feature.describe!(drawable!.drawn)?.node).toBe(r.node);
    expect(feature.describe!({})).toBeNull();

    r.castShadows = false;
    feature.sync(w, ctx);
    const none: DrawableId[] = [];
    feature.casters!({ push: (d) => void none.push(d) });
    expect(none).toEqual([]);

    feature.release!(r);
    expect(drawable!.disposed).toBe(true);
    expect(rec.palettes[0]!.freed).toBe(true);
    feature.dispose();
  });

  it("asks the drawer for one warm item per distinct skinned draw", () => {
    const rec = recordingSkin();
    const feature = build(rec.skin);
    const body = { mesh: "builtin:cube", material: "", castShadows: true, receiveShadows: true };
    const items = feature.warm!({ meshes: [], effects: [], worldUI: false, skinned: [body, { ...body }, { ...body, castShadows: false }] });
    expect(items.map((i) => (i as { key: string }).key)).toHaveLength(2);
    feature.dispose();
  });
});
