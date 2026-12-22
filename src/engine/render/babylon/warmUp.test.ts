// ADR 0080, 0542 §4: the pipeline warmer also draws a mesh with levels as a crossfade batch draws it (the fade plugin's
// variant, per-instance fade values, not a caster) while the tier crossfades, through `PipelineWarmer` on Babylon's
// NullEngine with a model whose levels come from the real import pipeline.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Matrix, Vector3, type Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh as BabylonMesh, type Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, Graphics, SceneManager } from "../../index";
import type { MaterialInstancing } from "../../scene/material";
import { loadMeshes } from "../../scene/models";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import type { WarmMesh } from "../../scene/warmUp";
import { onDefaultLayer } from "./layerMasks";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { LIGHTMAP_ST_ATTRIBUTE, lightmapAtlasOf, WARM_LIGHTMAP_ATLASES } from "./lightmapPlugin";
import { cascadeCasterList } from "./shadowCulling";
import { isWarmDraw } from "./warmDraws";
import { PipelineWarmer, WARM_PREFIX, type WarmMaterials, type WarmParts } from "./warmUp";

/** A latitude-longitude sphere as an OBJ, enough triangles for levels. */
function sphereObj(rows = 16, columns = 24): string {
  const lines = ["o Ball"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k * 0.5).toFixed(5)} ${(y * k * 0.5).toFixed(5)} ${(z * k * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

const BALL = "asset:models/ball.obj";
const warm = (mesh: string, castShadows = true): WarmMesh => ({ mesh, material: "", castShadows, receiveShadows: true, blended: false });

describe("pipeline warm-up of the crossfade variant (ADR 0080, 0542 §4)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  let mode: MaterialInstancing;
  /** Whether the World applies levels per view (the warmer's `levelsApplied`). */
  let levelsApplied = false;
  let warmer: PipelineWarmer;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/ball.obj": `data:text/plain;base64,${Buffer.from(sphereObj()).toString("base64")}`,
        "models/ball.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const [ball] = await loadMeshes(BALL);
    expect(ball.lods!.levels.length).toBeGreaterThan(1);
    await loadMeshes("builtin:cube");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    camera.setTarget(Vector3.Zero());
    const material = new PBRMaterial("m", scene);
    mode = "auto";
    const materials: WarmMaterials = {
      material: () => null,
      slotMaterials: () => () => material,
      isGraph: () => false,
      fogless: () => false,
      loading: () => false,
      instancing: (_path, levelsApplied) => (mode === "auto" && levelsApplied ? "thin" : mode),
      warmVariants: () => [],
    };
    levelsApplied = false;
    warmer = new PipelineWarmer({ scene, materials, levelsApplied: () => levelsApplied });
  });
  afterEach(() => {
    warmer.dispose();
    Graphics.quality = Graphics.defaultQuality;
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  /** Queue `items` and build the first batch: its warm source meshes and its casters. */
  function batch(...items: WarmMesh[]): { fades: Mesh[]; plain: Mesh[]; casters: AbstractMesh[] } {
    void warmer.add(items);
    const casters: AbstractMesh[] = [];
    warmer.beforeRender(camera, casters);
    const sources = scene.meshes.filter((m): m is Mesh => m.name.startsWith(WARM_PREFIX) && !(m instanceof InstancedMesh));
    return { fades: sources.filter((m) => m.name.endsWith(":fade")), plain: sources.filter((m) => !m.name.endsWith(":fade")), casters };
  }

  /**
   * Queue `items`, draw them as the scene draws them until a load would be done, then build the batch of their extra
   * variants, where the fade variant is drawn (ADR 0698 §4): its warm source meshes and its casters.
   */
  async function variantBatch(...items: WarmMesh[]): Promise<{ fades: Mesh[]; plain: Mesh[]; casters: AbstractMesh[] }> {
    void warmer.add(items);
    scene.activeCamera = camera;
    warmer.beforeRender(camera, []);
    for (let i = 0; i < 300 && warmer.busy; i++) {
      scene.render();
      warmer.afterRender();
      await new Promise((r) => setTimeout(r, 2)); // Babylon finishes a compile on a timer
      if (warmer.busy) warmer.beforeRender(camera, []);
    }
    const casters: AbstractMesh[] = [];
    warmer.beforeRender(camera, casters);
    const sources = scene.meshes.filter((m): m is Mesh => m.name.startsWith(WARM_PREFIX) && !(m instanceof InstancedMesh));
    return { fades: sources.filter((m) => m.name.endsWith(":fade")), plain: sources.filter((m) => !m.name.endsWith(":fade")), casters };
  }

  it("draws a mesh with levels as a fade batch too while the tier crossfades, with the load: the plugin's define, per-instance values, no shadow", () => {
    Graphics.quality = "High";
    const { fades, plain, casters } = batch(warm(BALL)); // what a load waits for (ADR 0700 §1), as Unity warms LOD_FADE_CROSSFADE
    expect(plain).toHaveLength(1);
    expect(fades).toHaveLength(1);
    const fade = fades[0];
    expect(fade.material!.pluginManager?.getPlugin("MycoLodFade")).toBeTruthy();
    fade.material!.isReadyForSubMesh(fade, fade.subMeshes[0], true);
    expect((fade.subMeshes[0].materialDefines as unknown as { MYCO_LOD_FADE: boolean }).MYCO_LOD_FADE).toBe(true);
    plain[0].material!.isReadyForSubMesh(plain[0], plain[0].subMeshes[0], true);
    expect((plain[0].subMeshes[0].materialDefines as unknown as { MYCO_LOD_FADE: boolean }).MYCO_LOD_FADE).toBe(false);
    expect(fade.instances[0].instancedBuffers[LOD_FADE_ATTRIBUTE]).toBe(0);
    expect(casters).toEqual([plain[0].instances[0]]);
  });

  it("gives a thin fade variant its fade buffer", () => {
    Graphics.quality = "High";
    mode = "thin";
    const { fades, casters } = batch(warm(BALL));
    expect(fades).toHaveLength(1);
    expect(fades[0].getVertexBuffer(LOD_FADE_ATTRIBUTE)?.getData()).toEqual(new Float32Array(1));
    expect(casters).not.toContain(fades[0]);
  });

  it("warms auto materials as thin instances while the World applies levels, as its renderers then draw them (ADR 0544)", () => {
    levelsApplied = true;
    const { plain, casters } = batch(warm(BALL));
    expect(plain).toHaveLength(1);
    expect(plain[0].instances).toHaveLength(0);
    expect(plain[0].thinInstanceCount).toBe(1);
    expect(casters).toEqual([plain[0]]);
  });

  it("draws no fade variant on a tier without crossfade, for a mesh without levels, or for meshes drawn on their own", async () => {
    Graphics.quality = "Low";
    expect((await variantBatch(warm(BALL))).fades).toHaveLength(0);
    warmer.dispose();
    Graphics.quality = "High";
    expect(batch(warm("builtin:cube")).fades).toHaveLength(0);
    warmer.dispose();
    expect((await variantBatch(warm("builtin:cube"))).fades).toHaveLength(0);
    warmer.dispose();
    mode = "off";
    expect((await variantBatch(warm(BALL, false))).fades).toHaveLength(0);
  });

  it("makes a blended renderer's blend copy without walking the scene's submeshes (CPU pass 2: nothing the copy marks is drawn)", async () => {
    // Babylon marks a material's submeshes dirty by walking every mesh of the scene, each time a property is set; a copy
    // no mesh draws yet has nothing to mark, so warm-up sets its blend with the marking off (`unmarked`).
    const lit = new PBRMaterial("lit", scene);
    warmer.dispose();
    warmer = new PipelineWarmer({
      scene,
      materials: { material: () => lit, slotMaterials: () => () => lit, isGraph: () => false, fogless: () => false, loading: () => false, instancing: () => "auto", warmVariants: () => [] },
    });
    const walks: string[] = [];
    const marking = Material.prototype as unknown as { _markAllSubMeshesAsDirty(this: Material, f: unknown): void };
    const mark = marking._markAllSubMeshesAsDirty;
    marking._markAllSubMeshesAsDirty = function (this: Material, f: unknown) {
      if (!this.getScene().blockMaterialDirtyMechanism) walks.push(this.name);
      mark.call(this, f);
    };
    try {
      await variantBatch({ mesh: "builtin:cube", material: "asset:materials/lit.material.json", castShadows: false, receiveShadows: true, blended: true });
    } finally {
      marking._markAllSubMeshesAsDirty = mark;
    }
    const blend = scene.materials.find((m) => m.name.endsWith(":blend"));
    expect(blend?.alpha).toBe(0.5); // the copy was made, blended
    expect(walks.filter((name) => name.endsWith(":blend"))).toEqual([]);
  });

  it("puts its meshes on the Default layer before they draw, so the renderer's layer pass doesn't mark their lights dirty (CPU pass 3)", async () => {
    // The night city's dirty counter: every warm batch's meshes drew on Babylon's default mask, then the renderer's next
    // sync moved them to Default (`onDefaultLayer`), which marked their lights dirty and had every pass work their
    // defines out again.
    scene.activeCamera = camera;
    for (const m of ["auto", "thin", "off"] as const) {
      mode = m;
      batch(warm("builtin:cube"));
      const warmMeshes = scene.meshes.filter((x) => x.name.startsWith(WARM_PREFIX));
      expect(warmMeshes.length).toBeGreaterThan(0);
      for (const x of warmMeshes) expect(x.layerMask).toBe(1);
      scene.render();
      for (const x of scene.meshes) onDefaultLayer(x); // the renderer's sync
      const dirty = warmMeshes.flatMap((x) => x.subMeshes ?? []).filter((s) => (s.materialDefines as unknown as { _areLightsDirty?: boolean } | null)?._areLightsDirty);
      expect(dirty).toEqual([]);
      warmer.dispose();
    }
  });

  it("draws a lightmapped renderer as a lightmapped batch draws it, with the variant's placeholder atlas, still casting (ADR 0690 §7)", () => {
    for (const [m, variant] of [["auto", "flat"], ["thin", "directional"], ["off", "flat"]] as const) {
      mode = m;
      const { plain, casters } = batch({ ...warm("builtin:cube"), lightmapped: variant });
      expect(plain).toHaveLength(1);
      expect(lightmapAtlasOf(plain[0])).toBe(WARM_LIGHTMAP_ATLASES[variant]);
      if (m === "auto") {
        expect((plain[0].instances[0].instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] as Vector4).asArray()).toEqual([1, 1, 0, 0]);
        expect(casters).toEqual([plain[0].instances[0]]);
      } else {
        if (m === "thin") expect([...(plain[0].getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE)!.getData() as Float32Array)]).toEqual([1, 1, 0, 0]);
        expect(casters).toEqual([plain[0]]);
      }
      warmer.dispose();
    }
    // The atlas's scale is part of the shader: a scaled renderer draws with a placeholder atlas at that scale.
    mode = "auto";
    const scaled = batch({ ...warm("builtin:cube"), lightmapped: "directional", lightmapScale: 64 }).plain;
    expect(lightmapAtlasOf(scaled[0])).toMatchObject({ ...WARM_LIGHTMAP_ATLASES.directional, scale: 64 });
    warmer.dispose();
    // Another variant of the same renderer is another warm item.
    mode = "auto";
    const { plain } = batch(warm("builtin:cube"), { ...warm("builtin:cube"), lightmapped: "flat" });
    expect(plain.map((p) => lightmapAtlasOf(p))).toEqual(expect.arrayContaining([null, WARM_LIGHTMAP_ATLASES.flat]));
  });

  // ADR 0816 §3: a warm-up draw is drawn by every pass that could draw its renderer; no visibility rule applies to it.
  it("marks what it draws as warm-up draws, however the scene draws it, so a shadow map's culling lists its casters", () => {
    // A cascade nowhere near the camera, and a caster-size threshold a mesh scaled to nothing never meets (ADR 0710).
    const cascade = Matrix.LookAtLH(new Vector3(5000, 60, 0), new Vector3(5000, 0, 0), new Vector3(0, 0, 1)).multiply(Matrix.OrthoOffCenterLH(-10, 10, -10, 10, 10, 50));
    const eye = { x: camera.position.x, y: camera.position.y, z: camera.position.z, threshold: 0.01 };
    const list = cascadeCasterList(() => cascade, () => null, () => eye);
    for (const m of ["auto", "thin", "off"] as const) {
      mode = m;
      const { plain, casters } = batch(warm("builtin:cube"));
      expect(casters).toHaveLength(1);
      for (const mesh of [...plain, ...plain.flatMap((p) => p.instances), ...casters]) expect(isWarmDraw(mesh)).toBe(true);
      expect(list(0, casters, casters.length)).toEqual(casters);
      warmer.dispose();
      expect(isWarmDraw(casters[0])).toBe(false);
    }
  });

  it("marks a custom item's meshes and casters as warm-up draws", () => {
    let parts: WarmParts | null = null;
    void warmer.add([
      {
        key: "custom",
        build: () => {
          const drawn = new BabylonMesh(`${WARM_PREFIX}custom`, scene);
          const caster = new BabylonMesh(`${WARM_PREFIX}custom:caster`, scene);
          return (parts = { meshes: [drawn], casters: [caster], ready: () => true, dispose: () => (drawn.dispose(), caster.dispose()) });
        },
      },
    ]);
    const casters: AbstractMesh[] = [];
    warmer.beforeRender(camera, casters);
    expect(casters).toEqual(parts!.casters);
    expect([...parts!.meshes, ...parts!.casters!].map((m) => isWarmDraw(m))).toEqual([true, true]);
  });
});
