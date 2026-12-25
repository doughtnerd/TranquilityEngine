// The visibility stage's World service (ADR 0542 §2–3) in a headless World: it starts with the first LODGroup, selects
// for the main camera after transforms each frame, and fills `LODGroup.currentLevel` and `visibility`, the per-slot
// results the renderer reads, and the per-view statistics.
import { afterEach, describe, expect, it } from "vitest";
import { Component } from "../../core/Component";
import { component } from "../../core/registry";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Quaternion } from "../../index";
import type { ModelMesh } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { registerLodMemberType } from "./lodMember";
import { occlusionRoleOf, VIEW_EXPIRY_GATHERS, VISIBILITY_SERVICE_ID, visibilityService, type VisibilityService } from "./service";
import { LOD_CULLED, type LodMember, type OcclusionRole } from "./types";
import { cameraView, makeView } from "./views";
import { loadOcclusionCore } from "./occlusion/core";
import { serveOcclusion, type OcclusionPort, type OcclusionReply, type OcclusionRequest } from "./occlusion/remote";
import { VisibilityService as Service } from "./service";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import { loadMeshes } from "../../scene/models";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { PartitionHlodSetup } from "../../scene/partition/ports";
import { HlodProxyView } from "../hlod/proxies";
import { renderSpace } from "../renderOrigin";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

async function setup(): Promise<{ engine: Engine; camera: Camera; service: VisibilityService; group: LODGroup; renderer: MeshRenderer }> {
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  const camera = GameObject.create("eye").addComponent(Camera); // at the origin, looking along +Z
  camera.projection = "perspective";
  camera.fieldOfView = 90; // h = size / (2·d)
  const node = GameObject.create("rock");
  const group = node.addComponent(LODGroup);
  group.levels = [0.5, 0.2, 0.05];
  group.size = 1;
  const renderer = GameObject.create("lod0", { parent: node }).addComponent(MeshRenderer);
  const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  return { engine, camera, service, group, renderer };
}

const place = (c: Component, x: number, y: number, z: number) => c.node.transform!.position.set(x, y, z);

describe("the visibility service", () => {
  it("starts with the first LODGroup and fills currentLevel and visibility from the main camera after transforms", async () => {
    const { engine, service, group } = await setup();
    expect(visibilityService(engine.world)).toBe(service);
    place(group, 0, 0, 2); // h = 0.25
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1);
    expect(group.visibility).toBe("drawn");
    place(group, 0, 0, 0.5); // h = 1
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(0);
    place(group, 0, 0, 30); // h ≈ 0.017
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(-1);
    expect(group.visibility).toBe("lodCulled");
    place(group, 0, 0, -5);
    engine.step(1 / 60);
    expect(group.visibility).toBe("offScreen");
  });

  it("measures against the enabled camera with the lowest depth, and reads 0 and drawn with no camera", async () => {
    const { engine, camera, group } = await setup();
    place(group, 0, 0, -2); // behind the first camera
    const back = GameObject.create("back").addComponent(Camera);
    back.projection = "perspective";
    back.fieldOfView = 90;
    back.node.transform!.rotation = Quaternion.euler(0, Math.PI, 0); // looking along -Z
    back.depth = 1;
    engine.step(1 / 60);
    expect(group.visibility).toBe("offScreen"); // depth 0 is main
    back.depth = -1;
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    expect(group.currentLevel).toBe(1);
    back.enabled = false;
    engine.step(1 / 60);
    expect(group.visibility).toBe("offScreen");
    camera.enabled = false;
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(0);
    expect(group.visibility).toBe("drawn");
  });

  it("writes each member's group level into its slot; renderers outside a group draw LOD0; casters follow castShadows", async () => {
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 2);
    const loose = GameObject.create("loose").addComponent(MeshRenderer);
    place(loose, 0, 0, 500);
    const quiet = GameObject.create("quiet", { parent: group.node }).addComponent(MeshRenderer);
    quiet.castShadows = false;
    engine.step(1 / 60);
    const main = service.main!;
    const [r, l, q] = [renderer, loose, quiet].map((m) => service.slotOf(m));
    expect(new Set([r, l, q]).size).toBe(3);
    expect(service.slots).toBeGreaterThanOrEqual(3);
    expect([main.levels[r], main.levels[l], main.levels[q]]).toEqual([1, 0, 1]);
    expect([main.casterLevels[r], main.casterLevels[q]]).toEqual([1, LOD_CULLED]);
    expect([main.hidden[r], main.hidden[l]]).toEqual([0, 0]);
    place(loose, 0, 0, -10);
    engine.step(1 / 60);
    expect(service.main!.hidden[l]).toBe(1);
    loose.enabled = false;
    engine.step(1 / 60);
    expect(service.slotOf(loose)).toBe(-1);
  });

  it("drops a group and its renderers whose node was destroyed (undoing a placement) without touching the dead node", async () => {
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 2);
    engine.step(1 / 60);
    expect(service.slotOf(renderer)).toBeGreaterThanOrEqual(0);
    GameObject.destroy(group.node); // queued: the node goes at the end of the next frame
    engine.step(1 / 60);
    // Between that teardown and the next frame the renderer still selects its views (an edit-mode redraw, a probe).
    const other = makeView({ key: "probe/0", kind: "probe", position: [0, 0, 1.75], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 128, heightPx: 128, persistent: false, occlusion: false });
    expect(() => service.select(other)).not.toThrow();
    expect(() => service.update()).not.toThrow();
    engine.step(1 / 60);
    expect(service.slotOf(renderer)).toBe(-1);
  });

  it("stops at a nested LODGroup, and lets a disabled one keep its members out of the outer group", async () => {
    const { engine, service, group } = await setup();
    place(group, 0, 0, 2); // the outer group draws level 1
    const inner = GameObject.create("inner", { parent: group.node }).addComponent(LODGroup);
    inner.forceLevel = 2;
    const deep = GameObject.create("deep", { parent: inner.node }).addComponent(MeshRenderer);
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(deep)]).toBe(2);
    expect(inner.currentLevel).toBe(2);
    inner.enabled = false;
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(deep)]).toBe(0); // ungrouped: LOD0
  });

  it("follows membership changes between frames: a renderer reparented to another group, a group turned back on, a node made inactive", async () => {
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 2); // level 1
    const other = GameObject.create("other").addComponent(LODGroup);
    other.forceLevel = 2;
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(renderer)]).toBe(1);
    renderer.node.setParent(other.node);
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(renderer)]).toBe(2);
    other.enabled = false;
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(renderer)]).toBe(0); // ungrouped
    other.enabled = true;
    engine.step(1 / 60);
    expect(service.main!.levels[service.slotOf(renderer)]).toBe(2);
    other.node.setActive(false);
    engine.step(1 / 60);
    expect(service.slotOf(renderer)).toBe(-1);
  });

  it("brings bounds up to date when only a transform changes, its own or an ancestor's", async () => {
    const { engine, service, group } = await setup();
    const parent = GameObject.create("parent");
    group.node.setParent(parent);
    place(group, 0, 0, 2);
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1);
    parent.transform!.position.set(0, 0, 28); // the group's world position moves with it: h ≈ 0.017
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(-1);
    parent.transform!.position.set(0, 0, 0);
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1);
    void service;
  });

  it("takes in an LODGroup's settings changed after steady frames: size, forced level, levels, fade (ADR 0799: writes, not edits in place)", async () => {
    const { engine, service, group, renderer } = await setup();
    Graphics.quality = "High";
    try {
      place(group, 0, 0, 2); // h = 0.25: level 1
      for (let i = 0; i < 3; i++) engine.step(1 / 60);
      expect(group.currentLevel).toBe(1);
      group.size = 4; // h = 1
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(0);
      group.size = 1;
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(1);
      group.forceLevel = 2;
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(2);
      group.forceLevel = -1;
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(1);
      group.levels[1] = 0.3; // in place: not reported (as Unity's LODs, applied by SetLODs)
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(1);
      group.levels = [...group.levels]; // assigned: 0.25 is now below level 1's height
      engine.step(1 / 60);
      expect(group.currentLevel).toBe(2);
      expect(service.crossfades(renderer)).toBe(true);
      group.fade = "none";
      engine.step(1 / 60);
      expect(service.crossfades(renderer)).toBe(false);
      group.fade = "crossfade";
      group.fadeDuration = 0;
      engine.step(1 / 60);
      expect(service.crossfades(renderer)).toBe(false);
    } finally {
      Graphics.quality = Graphics.defaultQuality;
    }
  });

  it("takes in a renderer's mesh changed after steady frames (ADR 0793: what reported a change)", async () => {
    const { engine, group, renderer } = await setup();
    group.size = 0; // from the members' bounds
    renderer.mesh = "builtin:cube";
    place(group, 0, 0, 8);
    for (let i = 0; i < 3; i++) engine.step(1 / 60);
    const small = group.currentLevel;
    renderer.mesh = "builtin:plane"; // 10 m across: a far larger group
    engine.step(1 / 60);
    expect(group.currentLevel).toBeLessThan(small);
  });

  it("gives a freed group index to a new group with its own settings, and a lone renderer's index draws LOD0", async () => {
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 2);
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1);
    GameObject.destroy(group.node);
    engine.step(1 / 60);
    engine.step(1 / 60);
    expect(service.slotOf(renderer)).toBe(-1);
    const next = GameObject.create("next").addComponent(LODGroup);
    next.forceLevel = 2;
    const member = GameObject.create("m", { parent: next.node }).addComponent(MeshRenderer);
    const loose = GameObject.create("loose").addComponent(MeshRenderer);
    engine.step(1 / 60);
    expect(next.currentLevel).toBe(2);
    expect(service.main!.levels[service.slotOf(member)]).toBe(2);
    expect(service.main!.levels[service.slotOf(loose)]).toBe(0);
  });

  it("derives automatic heights from members' measured errors (a plugin's member type), and LOD0 without levels", async () => {
    const { engine, group, renderer } = await setup();
    renderer.enabled = false;
    group.levels = [];
    const probe = GameObject.create("probe", { parent: group.node }).addComponent(LevelsProbe);
    place(group, 0, 0, 2); // h = 0.25: between 0.3 (leave 0) and 0.1 (leave 1)
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1);
    place(group, 0, 0, 100); // h = 0.005, below 0.01
    engine.step(1 / 60);
    expect(group.visibility).toBe("lodCulled");
    probe.withLevels = false; // re-imported without levels
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(0);
    expect(group.visibility).toBe("drawn");
  });

  it("reuses the main view's result for the renderer's main view and selects other views itself", async () => {
    const { engine, camera, service, group, renderer } = await setup();
    place(group, 0, 0, 2);
    engine.step(1 / 60);
    const main = service.main!;
    const px = camera._devicePixelSize();
    expect(service.select(cameraView(camera, px.width, px.height))).toBe(main);
    const probe = makeView({ key: "probe/0", kind: "probe", position: [0, 0, 1.75], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 128, heightPx: 128, persistent: false, occlusion: false });
    const other = service.select(probe); // 0.25 m away: h = 2
    expect(other).not.toBe(main);
    expect(other.levels[service.slotOf(renderer)]).toBe(0);
    expect(service.main!.levels[service.slotOf(renderer)]).toBe(1);
  });

  it("reports per-view statistics for LODGroups", async () => {
    const { engine, service, group } = await setup();
    place(group, 0, 0, 2);
    const far = GameObject.create("far").addComponent(LODGroup);
    far.levels = [0.5];
    GameObject.create("m", { parent: far.node }).addComponent(MeshRenderer);
    place(far, 0, 0, 50);
    GameObject.create("loose").addComponent(MeshRenderer); // not a group
    engine.step(1 / 60);
    expect(service.stats(service.main!.view.key)).toEqual({ groups: 2, perLevel: [0, 1], lodCulled: 1, fading: 0, occlusion: null });
    expect(service.stats("nothing")).toBeNull();
  });

  describe("crossfades (ADR 0542 §4)", () => {
    afterEach(() => {
      Graphics.quality = Graphics.defaultQuality;
    });

    it("writes each member's fade value and outgoing level on the engine's clock, casters switching at the midpoint", async () => {
      const { engine, service, group, renderer } = await setup();
      Graphics.quality = "High";
      const quiet = GameObject.create("quiet", { parent: group.node }).addComponent(MeshRenderer);
      quiet.castShadows = false;
      place(group, 0, 0, 2); // level 1
      engine.step(1 / 60);
      const r = service.slotOf(renderer), q = service.slotOf(quiet);
      expect(service.crossfades(renderer)).toBe(true);
      expect(service.main!.fade[r]).toBe(0);
      place(group, 0, 0, 0.5); // level 0: a 0.3 s fade starts
      engine.step(1 / 60);
      let main = service.main!;
      expect([main.levels[r], main.levels[q]]).toEqual([0, 0]);
      expect(main.fade[r]).toBeLessThan(0);
      expect(main.fade[q]).toBe(main.fade[r]);
      expect([service.fadeLevels(main)![r], service.fadeLevels(main)![q]]).toEqual([1, 1]);
      expect([main.casterLevels[r], main.casterLevels[q]]).toEqual([1, LOD_CULLED]);
      expect(group.currentLevel).toBe(0); // the level chosen, not the fade
      expect(service.stats(main.view.key)!.fading).toBe(1);
      engine.step(0.2); // t ≈ 0.67
      main = service.main!;
      expect(main.fade[r]).toBeCloseTo(-0.2 / 0.3, 4);
      expect(main.casterLevels[r]).toBe(0);
      engine.step(0.2); // done
      main = service.main!;
      expect(main.fade[r]).toBe(0);
      expect(service.fadeLevels(main)![r]).toBe(LOD_CULLED);
      expect(service.stats(main.view.key)!.fading).toBe(0);
    });

    it("advances a fade once a frame however often update runs in it (the animation gather's, then after propagation)", async () => {
      const { engine, service, group, renderer } = await setup();
      Graphics.quality = "High";
      place(group, 0, 0, 2);
      engine.step(1 / 60);
      place(group, 0, 0, 0.5);
      engine.step(1 / 60); // the fade starts
      const r = service.slotOf(renderer);
      const start = service.main!.fade[r];
      service.update();
      service.update();
      expect(service.main!.fade[r]).toBe(start); // the same frame: no advance
      engine.step(0.06);
      const once = service.main!.fade[r];
      service.update();
      expect(service.main!.fade[r]).toBe(once);
      expect(once - start).toBeCloseTo(-0.06 / 0.3, 4); // one frame's worth
    });

    it("snaps with fade none, on a tier without crossfade, and in views that don't persist", async () => {
      const { engine, service, group, renderer } = await setup();
      Graphics.quality = "High";
      const change = (z: number) => {
        place(group, 0, 0, z);
        engine.step(1 / 60);
        return service.main!.fade[service.slotOf(renderer)];
      };
      change(2);
      group.fade = "none";
      expect(change(0.5)).toBe(0);
      expect(service.crossfades(renderer)).toBe(false); // as of the last frame
      group.fade = "crossfade";
      Graphics.quality = "Low"; // lodCrossfade off (and lodFirstLevel 1: level 2 at z = 4)
      expect(change(4)).toBe(0);
      expect(service.crossfades(renderer)).toBe(false);
      Graphics.quality = "High";
      expect(change(0.5)).toBeLessThan(0);
      expect(service.crossfades(renderer)).toBe(true);
      const probe = (z: number) => makeView({ key: "probe/0", kind: "probe", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 128, heightPx: 128, persistent: false, occlusion: false });
      expect(service.select(probe(0)).levels[service.slotOf(renderer)]).toBe(0);
      const later = service.select(probe(-1.5)); // a coarser level, chosen afresh: no fade
      expect(later.levels[service.slotOf(renderer)]).toBe(1);
      expect(later.fade[service.slotOf(renderer)]).toBe(0);
    });
  });
});

describe("cameraView", () => {
  it("takes the camera's frame, projection and key, and occlusion for perspective canvas cameras only", async () => {
    const { camera } = await setup();
    place(camera, 1, 2, 3);
    const v = cameraView(camera, 800, 600);
    expect(v.position).toEqual([1, 2, 3]);
    expect(v.kind).toBe("camera");
    expect(v.key).toBe(`${camera.node.id}/camera`);
    expect(v.fovY).toBeCloseTo(Math.PI / 2);
    expect(v.heightPx).toBe(600);
    expect(v.occlusion).toBe(true);
    camera.occlusionCulling = false;
    expect(cameraView(camera, 800, 600).occlusion).toBe(false);
    camera.occlusionCulling = true;
    camera.projection = "orthographic";
    camera.orthographicSize = 7;
    const o = cameraView(camera, 800, 600);
    expect([o.projection, o.orthoHalfHeight, o.occlusion]).toEqual(["orthographic", 7, false]);
    camera.projection = "perspective";
    camera.targetTexture = "asset:rt.rendertexture.json";
    expect([cameraView(camera, 64, 64).kind, cameraView(camera, 64, 64).occlusion]).toEqual(["texture", false]);
  });

  it("previews a level in scene views only, and reports the scene view's screen height", async () => {
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 2); // h = 0.25: level 1
    engine.step(1 / 60);
    const frame = { position: [0, 0, 0] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], forward: [0, 0, 1] as [number, number, number], projection: "perspective" as const, fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 100, heightPx: 100, occlusion: false };
    const scene = makeView({ ...frame, key: "orbit/sceneView", kind: "sceneView", persistent: true });
    const game = makeView({ ...frame, key: "cam/camera", kind: "camera", persistent: true });
    const slot = service.slotOf(renderer);
    expect(service.sceneViewHeight(group)).toBeNull();
    service.setLodPreview(group, 2);
    expect(service.select(scene).levels[slot]).toBe(2);
    expect(service.select(game).levels[slot]).toBe(1);
    engine.step(1 / 60);
    expect(group.currentLevel).toBe(1); // the simulation's view is untouched
    expect(service.sceneViewHeight(group)).toBeCloseTo(0.25, 5);
    service.setLodPreview(group, -1);
    expect(service.select(scene).levels[slot]).toBe(LOD_CULLED);
    service.setLodPreview(null);
    expect(service.select(scene).levels[slot]).toBe(1);
  });
});

/** A member type a plugin would register: one mesh with three generated levels, or none. */
@component("test.LevelsProbe")
class LevelsProbe extends Component implements LodMember {
  withLevels = true;
  readonly occlusion: OcclusionRole = "auto";
  readonly castShadows = true;
  lodMeshes(): readonly ModelMesh[] | null {
    return this.withLevels ? WITH_LEVELS : WITHOUT;
  }
}
const err = (h: number) => 1 / (1080 * h);
const data = { positions: new Float32Array([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), normals: null, uvs: null, indices: new Uint32Array(0), groups: [] };
const WITHOUT = [{ name: "rock", materials: [], surfaces: [], data } as ModelMesh];
const WITH_LEVELS = [
  { ...WITHOUT[0], lods: { levels: [0, err(0.3), err(0.1)].map((error) => ({ mesh: WITHOUT[0], error, drawError: error, triangles: 1 })), occluder: null, bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], pixelError: 1 } } as ModelMesh,
];
registerLodMemberType(LevelsProbe);

describe("occlusion in the visibility service (ADR 0543)", () => {
  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
  });
  /** A wall of built-in cube (12 triangles: it occludes with itself) at z, 20 wide and high. */
  const wall = (z: number) => {
    const w = GameObject.create("wall").addComponent(MeshRenderer);
    w.node.transform!.scale.set(20, 20, 0.5);
    place(w, 0, 0, z);
    return w;
  };
  /** Step until the occlusion core has loaded (it loads lazily, the first time a view asks), then once more. */
  const stepLoaded = async (engine: Engine) => {
    engine.step(1 / 60);
    await loadOcclusionCore(256, 128);
    await Promise.resolve();
    engine.step(1 / 60);
  };

  it("hides a group behind an opaque wall in the main camera, says why, and keeps its shadow caster", async () => {
    Graphics.quality = "High"; // a 256×128 buffer
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 8); // level 2, behind the wall
    wall(4);
    await stepLoaded(engine);
    expect(group.visibility).toBe("occluded");
    expect(service.main!.hidden[service.slotOf(renderer)]).not.toBe(0);
    const stats = service.stats(service.main!.view.key)!.occlusion!;
    expect(stats.occluders).toBeGreaterThanOrEqual(1); // the wall, and the group's own cube (wide enough on screen)
    expect(stats.culled).toBe(1);
    // Casters are never occlusion-culled: an object hidden from the camera can still cast a visible shadow.
    expect(service.main!.casterLevels[service.slotOf(renderer)]).not.toBe(LOD_CULLED);
  });

  it("on a stepping World with a worker, applies the answer to last frame's request, and drops it across a cut (ADR 0795)", async () => {
    Graphics.quality = "High";
    const { engine, camera, service, group, renderer } = await setup();
    service.dispose();
    const channel = new MessageChannel();
    serveOcclusion(channel.port2 as unknown as OcclusionPort<OcclusionRequest, OcclusionReply>, loadOcclusionCore);
    const latent = new Service(engine.world, loadOcclusionCore, () => channel.port1 as unknown as OcclusionPort<OcclusionReply, OcclusionRequest>);
    const hidden = () => latent.main!.hidden[latent.slotOf(renderer)];
    const answered = () => new Promise((r) => setTimeout(r, 50));
    try {
      place(group, 0, 0, 8);
      wall(4);
      await stepLoaded(engine);
      expect(hidden()).toBe(0); // sent; nothing answered yet
      await answered();
      engine.step(1 / 60);
      expect(hidden()).toBe(2);
      expect(latent.stats(latent.main!.view.key)!.occlusion!.culled).toBe(1);
      place(camera, 6, 0, 0); // a cut: answers sent from before it aren't applied
      engine.step(1 / 60);
      expect(hidden()).toBe(0);
      await answered();
      engine.step(1 / 60); // the request in flight at the cut came back: still from before it
      expect(hidden()).toBe(0);
      await answered();
      engine.step(1 / 60);
      expect(hidden()).toBe(2);
    } finally {
      latent.dispose();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it("draws what each role, the camera and the tier say it may not hide", async () => {
    Graphics.quality = "High";
    const { engine, camera, group, renderer } = await setup();
    place(group, 0, 0, 5); // near enough to stay drawn on the Low tier (its LOD bias)
    const w = wall(3);
    await stepLoaded(engine);
    expect(group.visibility).toBe("occluded");
    w.occlusion = "occludee"; // hides nothing
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    w.occlusion = "occluder";
    engine.step(1 / 60);
    expect(group.visibility).toBe("occluded");
    renderer.occlusion = "none"; // never hidden
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    renderer.occlusion = "occludee";
    engine.step(1 / 60);
    expect(group.visibility).toBe("occluded");
    camera.occlusionCulling = false;
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    camera.occlusionCulling = true;
    Graphics.quality = "Low"; // no buffer
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
  });

  it("doesn't occlude with a see-through material, or with an auto occluder too narrow on screen", async () => {
    Graphics.quality = "High";
    const { engine, group } = await setup();
    place(group, 0, 0, 8);
    Assets.addSource(Assets.fromObject({ "glass.material.json": { format: "myco.material@1", color: "#ffffff80" } }));
    const w = wall(4);
    w.material = "glass.material.json";
    await stepLoaded(engine);
    expect(group.visibility).toBe("drawn");
    w.material = "";
    w.node.transform!.scale.set(20, 20, 0.001); // 0.001 deep: under 2 buffer pixels at any distance
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    w.occlusion = "occluder"; // an explicit occluder skips the width test
    engine.step(1 / 60);
    expect(group.visibility).toBe("occluded");
  });

  it("occludes with an HLOD proxy drawn whole, at its origin in render space, and not while it fades (ADR 0786 §2.4)", async () => {
    Graphics.quality = "High";
    const { engine, service, group } = await setup();
    place(group, 0, 0, 8);
    Assets.addSource(Assets.fromObject({ "stone.material.json": { format: "myco.material@1", color: "#808080" }, "glass.material.json": { format: "myco.material@1", color: "#ffffff80" } }));
    // A proxy of one 20 × 20 m slab (the built-in cube's triangles, scaled) whose origin is 4 m ahead of the camera.
    const [cube] = await loadMeshes("builtin:cube");
    const positions = cube!.data.positions.map((v, i) => v * [20, 20, 0.5][i % 3]!);
    const entry = (material: string) =>
      writeHlodProxyEntry({ cell: "0,0,0", layer: "near", origin: [0, 0, 4], meshes: [{ material, streams: { positions, normals: null, uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: cube!.data.indices }], sourceTriangles: 12, triangles: 12, bounds: [-10, -10, -0.25, 10, 10, 0.25] }, null);
    const hlodSetup = { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells: [{ key: cellKeyText(cellKey(0, 0, 0, 0), true) }], hlodCells: [{ layer: 0, key: "0,0,0", bounds: [0, 0, 0, 0, 0, 0] as const, offset: 0, length: 0 }], layers: [{ cells: 1 }] };
    const show = (bytes: Uint8Array, fadeFrames = 0) => {
      const view = new HlodProxyView(engine.world, hlodSetup);
      const input = { cellShown: () => false, proxyReady: () => true, proxyBytes: () => bytes };
      view.select(input, fadeFrames);
      return () => view.select(input, fadeFrames);
    };
    show(entry("stone.material.json"));
    await stepLoaded(engine);
    expect(group.visibility).toBe("occluded");
    expect(service.stats(service.main!.view.key)!.occlusion!.occluders).toBeGreaterThanOrEqual(1);
    // A rebase: the proxy's triangles are made again at origin − O, with the camera and the group.
    renderSpace(engine.world).moveTo(1024, 0, -2048);
    engine.step(1 / 60);
    expect(group.visibility).toBe("occluded");
    // Fading in, it may show what it hides: it doesn't occlude until drawn whole.
    const next = show(entry("stone.material.json"), 8);
    next();
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
    // A see-through material doesn't occlude.
    show(entry("glass.material.json"));
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn");
  });

  it("with a worker, a view that backed off wakes on its retry's answer, which comes a frame later (ADR 0795)", async () => {
    Graphics.quality = "High";
    const { engine, service, group, renderer } = await setup();
    service.dispose();
    const channel = new MessageChannel();
    serveOcclusion(channel.port2 as unknown as OcclusionPort<OcclusionRequest, OcclusionReply>, loadOcclusionCore);
    const latent = new Service(engine.world, loadOcclusionCore, () => channel.port1 as unknown as OcclusionPort<OcclusionReply, OcclusionRequest>);
    const hidden = () => latent.main!.hidden[latent.slotOf(renderer)];
    const answered = () => new Promise((r) => setTimeout(r, 20));
    try {
      place(group, 0, 0, 8);
      const w = wall(-4); // behind the camera: occludes nothing
      await stepLoaded(engine);
      const key = latent.main!.view.key;
      // Low frames until the view pauses (answers arrive between them, as they do in a game).
      for (let i = 0; i < 80 && latent.stats(key)!.occlusion; i++) {
        await answered();
        engine.step(1 / 60);
      }
      expect(latent.stats(key)!.occlusion).toBeNull(); // paused
      place(w, 0, 0, 4); // now the wall hides the group
      // The pause's 60 frames, the retry that sends the request, and the frame its answer is applied in.
      for (let i = 0; i < 59; i++) engine.step(1 / 60);
      let frames = 0;
      while (hidden() !== 2 && frames < 8) {
        await answered();
        engine.step(1 / 60);
        frames++;
      }
      expect(hidden()).toBe(2);
      // And it stays awake: the next frames keep it hidden.
      for (let i = 0; i < 5; i++) {
        await answered();
        engine.step(1 / 60);
        expect(hidden()).toBe(2);
      }
    } finally {
      latent.dispose();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it("backs off where it culls little: after 60 frames under 10 % it pauses for 60, then retries", async () => {
    Graphics.quality = "High";
    const { engine, service, group } = await setup();
    place(group, 0, 0, 8);
    wall(-4); // behind the camera: occludes nothing
    await stepLoaded(engine);
    const key = service.main!.view.key;
    let ran = 1; // the frame after loading ran
    for (let i = 0; i < 58; i++) {
      engine.step(1 / 60);
      if (service.stats(key)!.occlusion) ran++;
    }
    expect(ran).toBe(59);
    engine.step(1 / 60); // the 60th low frame: runs, then pauses
    expect(service.stats(key)!.occlusion).not.toBeNull();
    for (let i = 0; i < 60; i++) {
      engine.step(1 / 60);
      expect(service.stats(key)!.occlusion).toBeNull();
    }
    engine.step(1 / 60);
    expect(service.stats(key)!.occlusion).not.toBeNull(); // the retry
    engine.step(1 / 60);
    expect(service.stats(key)!.occlusion).toBeNull(); // still low: paused again
  });

  /** A scene view at z looking along +Z (as the camera), 128 pixels high, with occlusion as given. */
  const sceneView = (z: number, occlusion: boolean) =>
    makeView({ key: "orbit/sceneView", kind: "sceneView", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 128, heightPx: 128, persistent: true, occlusion });

  it("runs occlusion for the scene view only while it asks, keeping one of the tier's views for it ahead of the main camera", async () => {
    Graphics.quality = "High"; // occlusionViews 1
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 8);
    wall(4);
    await stepLoaded(engine);
    const slot = service.slotOf(renderer);
    expect(service.select(sceneView(0, false)).hidden[slot]).toBe(0); // the toggle off: editing shows everything
    expect(service.stats("orbit/sceneView")!.occlusion).toBeNull();
    expect(service.select(sceneView(0, true)).hidden[slot]).toBe(2); // the toggle on: occluded
    expect(service.stats("orbit/sceneView")!.occlusion!.culled).toBe(1);
    // The next frame the main camera (selected first) leaves the only view to the scene view.
    engine.step(1 / 60);
    expect(service.stats(service.main!.view.key)!.occlusion).toBeNull();
    expect(group.visibility).toBe("drawn");
    expect(service.select(sceneView(0, true)).hidden[slot]).toBe(2);
    // Off again: the main camera has it back.
    service.select(sceneView(0, false));
    engine.step(1 / 60);
    expect(group.visibility).toBe("occluded");
  });

  it("gives the main camera its occlusion view back once the scene view stops being drawn (ADR 0553)", async () => {
    Graphics.quality = "High"; // occlusionViews 1
    const { engine, service, group } = await setup();
    place(group, 0, 0, 8);
    wall(4);
    await stepLoaded(engine);
    service.select(sceneView(0, true)); // the scene view asks for occlusion, then its panel closes: never drawn again
    engine.step(1 / 60);
    expect(group.visibility).toBe("drawn"); // the main camera leaves the view to the scene view
    for (let i = 0; i < VIEW_EXPIRY_GATHERS + 1; i++) engine.step(1 / 60);
    expect(service.stats("orbit/sceneView")).toBeNull(); // forgotten, buffers and all
    expect(group.visibility).toBe("occluded");
    expect(service.stats(service.main!.view.key)!.occlusion!.culled).toBe(1);
  });

  it("forgets a view no one selects any more, and keeps the ones drawn each frame (ADR 0553)", async () => {
    const { engine, service, group } = await setup();
    place(group, 0, 0, 2);
    const probe = makeView({ ...sceneViewSpec(0), key: "probe:1", kind: "probe" });
    service.select(probe);
    expect(service.stats("probe:1")).not.toBeNull();
    for (let i = 0; i < VIEW_EXPIRY_GATHERS; i++) {
      engine.step(1 / 60);
      service.select(sceneView(0, false)); // drawn every frame
    }
    expect(service.stats("orbit/sceneView")).not.toBeNull();
    engine.step(1 / 60);
    expect(service.stats("probe:1")).toBeNull(); // the probe was removed
    expect(service.stats("orbit/sceneView")).not.toBeNull();
    expect(service.stats(service.main!.view.key)).not.toBeNull();
  });

  it("freezes the scene view's last set (levels and hidden bits) while its camera moves, and lets other views select", async () => {
    Graphics.quality = "High";
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 8);
    wall(4);
    await stepLoaded(engine);
    const slot = service.slotOf(renderer);
    service.select(sceneView(0, true)); // asks for occlusion: from the next frame the main camera leaves it the view
    engine.step(1 / 60);
    const before = service.select(sceneView(0, true));
    expect([before.hidden[slot], before.levels[slot]]).toEqual([2, 2]);
    service.setSceneViewTools({ freeze: true, capture: false });
    engine.step(1 / 60);
    const frozen = service.select(sceneView(7.5, true)); // past the wall, close to the group: drawn at LOD0 unfrozen
    expect([frozen.hidden[slot], frozen.levels[slot]]).toEqual([2, 2]);
    expect(service.select(makeView({ ...sceneViewSpec(7.5), key: "cam/camera", kind: "camera" })).hidden[slot]).toBe(0);
    service.setSceneViewTools({ freeze: false, capture: false });
    engine.step(1 / 60);
    const live = service.select(sceneView(7.5, true));
    expect([live.hidden[slot], live.levels[slot]]).toEqual([0, 0]);
  });

  it("keeps each occlusion run's buffer and culled boxes while capturing, the scene view's first", async () => {
    Graphics.quality = "High";
    const { engine, service, group } = await setup();
    place(group, 0, 0, 8);
    wall(4);
    await stepLoaded(engine);
    expect(service.occlusionDebug()).toBeNull(); // not capturing
    service.setSceneViewTools({ freeze: false, capture: true });
    engine.step(1 / 60);
    const main = service.occlusionDebug()!;
    expect(main.kind).toBe("camera");
    expect(main.stats.culled).toBe(1);
    expect(main.depth).toMatchObject({ width: 256, height: 128 });
    expect(main.depth!.data.some((v) => v > 0)).toBe(true); // the wall
    expect(main.culled.length).toBe(6);
    expect(main.culled[2]).toBeCloseTo(7.5, 1); // the group's box: z from 7.5 to 8.5
    expect(main.culled[5]).toBeCloseTo(8.5, 1);
    service.select(sceneView(0, true));
    engine.step(1 / 60);
    service.select(sceneView(0, true));
    expect(service.occlusionDebug()!.kind).toBe("sceneView");
    service.setSceneViewTools({ freeze: false, capture: false });
    expect(service.occlusionDebug()).toBeNull();
  });

  it("uses the coarse buffer for a view the renderer tests against depth itself (ADR 0740)", async () => {
    const { engine, service, group } = await setup();
    Graphics.quality = "Ultra";
    place(group, 0, 0, 8);
    wall(4);
    await stepLoaded(engine);
    service.setSceneViewTools({ freeze: false, capture: true });
    engine.step(1 / 60);
    expect(service.occlusionDebug()!.depth).toMatchObject({ width: 320, height: 180 });
    service.setDepthTested(service.main!.view.key);
    engine.step(1 / 60);
    expect(service.occlusionDebug()!.depth).toMatchObject({ width: 256, height: 128 });
    expect(service.visibilityOf(group)).toBe("occluded");
  });

  it("says each renderer's effective role, with the width test of the last view occlusion ran for", async () => {
    Graphics.quality = "High";
    const { engine, service, group, renderer } = await setup();
    place(group, 0, 0, 8);
    renderer.mesh = "builtin:cube";
    const w = wall(4);
    expect(occlusionRoleOf(w)).toEqual({ occluder: true, occludee: true, reason: null }); // before any run: the width test passes
    await stepLoaded(engine);
    expect(service.occlusionRoleOf(w)).toEqual({ occluder: true, occludee: true, reason: null });
    w.node.transform!.scale.set(20, 20, 0.001);
    engine.step(1 / 60);
    expect(occlusionRoleOf(w)).toEqual({ occluder: false, occludee: true, reason: "narrow" });
    w.occlusion = "occluder";
    expect(occlusionRoleOf(w)).toEqual({ occluder: true, occludee: true, reason: null });
    Assets.addSource(Assets.fromObject({ "glass2.material.json": { format: "myco.material@1", color: "#ffffff80" } }));
    w.material = "glass2.material.json";
    expect(occlusionRoleOf(w)).toEqual({ occluder: false, occludee: true, reason: "transparent" });
    w.occlusion = "none";
    expect(occlusionRoleOf(w)).toEqual({ occluder: false, occludee: false, reason: null });
    expect(service.occlusionRoleOf(new LevelsProbe())).toEqual({ occluder: false, occludee: true, reason: "skinned" });
    // The Inspector's entry point takes any member type, a plugin's included: occludee only.
    const probe = GameObject.create("probe").addComponent(LevelsProbe);
    expect(occlusionRoleOf(probe)).toEqual({ occluder: false, occludee: true, reason: "skinned" });
  });

  it("answers for a plugin's member type in a World without the stage (no LODGroup yet)", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const probe = GameObject.create("probe").addComponent(LevelsProbe);
    expect(visibilityService(engine.world)).toBeNull();
    expect(occlusionRoleOf(probe)).toEqual({ occluder: false, occludee: true, reason: "skinned" });
  });
});

/** A bare view frame at z looking along +Z, 128 pixels high, for `makeView`. */
function sceneViewSpec(z: number) {
  return { position: [0, 0, z] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], forward: [0, 0, 1] as [number, number, number], projection: "perspective" as const, fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 128, heightPx: 128, persistent: true, occlusion: false };
}

describe("occlusionRoleOf without the visibility stage", () => {
  it("applies the rule without the width test: a cube occludes, a model of over 512 triangles without levels doesn't", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const cube = GameObject.create("cube").addComponent(MeshRenderer);
    expect(visibilityService(engine.world)).toBeNull();
    expect(occlusionRoleOf(cube)).toEqual({ occluder: true, occludee: true, reason: null });
    const sphere = GameObject.create("sphere").addBehavior(MeshRenderer, { mesh: "builtin:sphere" });
    const role = occlusionRoleOf(sphere);
    expect(role.occludee).toBe(true);
    expect(role.occluder).toBe((sphere.lodMeshes()?.[0]?.data.indices.length ?? 0) / 3 <= 512);
  });
});
