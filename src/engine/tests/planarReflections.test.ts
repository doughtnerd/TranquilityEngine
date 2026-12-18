// ADR 0785 §1: planar reflection probes on the Babylon backend, without a GPU. The views' tasks in a camera's frame graph
// (counts, sizes, MSAA, refresh modes, ranking), their mirrored cameras (oblique near plane in either depth convention,
// winding flipped, layers), and the receivers' shader in WGSL and GLSL.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { geometryFlagsOf } from "../render/babylon/geometryFlags";
import { GEOMETRY_FLAG_PLANAR_RECEIVER } from "../render/geometryFlags";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 as BabylonVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { World } from "../core/World";
import { Assets, Engine, GameObject, PlanarReflectionProbe, SceneManager, Vector2 } from "../index";
import type { CameraView } from "../render/babylon/cameraView";
import type { PlanarDebugCamera } from "../render/babylon/framePasses";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { drawsInPlanarViews, leaveOutOfPlanarViews, planarReceiverView, setPlanarReceivers, warmPlanarReceivers } from "../render/babylon/planarReceiver";
import { PlanarReflectionsFeature } from "../render/babylon/planarReflections";
import "../render/babylon/viewValues";
import { Graphics } from "../render/Graphics";
import type { PostEffects } from "../render/postEffects";
import { PLANAR_MAX_PROBES, PLANAR_VEC4S } from "../render/planarSample";
import { nullEngine, shaderText } from "./pbrShaderSource";

const effects: PostEffects = { toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null };

describe("planar reflection views in the frame graph (ADR 0785 §1.2, §1.5)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  let frame: BabylonFrame;
  let feature: PlanarReflectionsFeature;
  let view: CameraView;
  let added: ReturnType<typeof vi.spyOn>;
  let restore: (() => void)[] = [];
  const before = Graphics.quality;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
    (babylon as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    scene = new Scene(babylon);
    camera = new TargetCamera("main", new BabylonVector3(0, 1, -5), scene);
    camera.setTarget(new BabylonVector3(0, 1, 0));
    frame = new BabylonFrame(scene);
    feature = new PlanarReflectionsFeature(scene);
    view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx", exposure: 1 };
    added = vi.spyOn(FrameGraph.prototype, "addTask");
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
    const run = vi.spyOn(scene, "render").mockImplementation(() => {});
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    restore = [() => build.mockRestore(), () => run.mockRestore(), () => logged.mockRestore(), () => added.mockRestore()];
  });

  afterEach(() => {
    for (const r of restore) r();
    feature.dispose();
    frame.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Graphics._apply(before);
  });

  /**
   * A mirror facing the camera (its +Z turned to −Z) at `x`, 4 m wide. Each made in a test sits 5 cm further back than
   * the one before (on a plane of its own: coplanar mirrors share a view), unless `z` places it.
   */
  let mirrors = 0;
  beforeEach(() => {
    mirrors = 0;
  });
  const mirror = (x = 0, props: Record<string, unknown> = {}, z = mirrors * 0.05) => {
    mirrors++;
    const n = GameObject.create("mirror");
    n.transform!.position.set(x, 1, z);
    n.transform!.eulerAngles = [0, Math.PI, 0];
    return n.addBehavior(PlanarReflectionProbe, { size: new Vector2(4, 3), ...props });
  };
  /** A receiver at the mirror at `x` (a thin box over its rectangle, `w × h` m): a surface the probe's view lands on. */
  const receiver = (x = 0, w = 4, h = 3) => {
    const box = CreateBox("floor", { width: w, height: h, depth: 0.05 }, scene);
    box.position.set(x, 1, 0);
    box.computeWorldMatrix(true);
    return box;
  };
  /**
   * One frame: the World steps, the feature syncs, the camera's graph draws. A frame whose layout changed builds the
   * graph first (asynchronously, without drawing): it is drawn once built, as the next frame would.
   */
  const draw = async () => {
    engine.step(1 / 60);
    feature.sync(World.require());
    frame.render([view], [], [], 1);
    if (frame.ready) return;
    await vi.waitFor(() => expect(frame.ready).toBe(true));
    frame.render([view], [], [], 1);
  };
  const tasks = (): FrameGraphTask[] => (added.mock.calls as unknown as [FrameGraphTask][]).map((call) => call[0]);
  /** The task last added under `name` (the graph is rebuilt when the layout changes). */
  const named = <T = FrameGraphTask>(name: string): T => tasks().filter((t) => t.name === name).at(-1) as T;
  const names = () => tasks().map((t) => t.name);
  const drawsSlot = (k: number) => !named<FrameGraphObjectRendererTask>(`render${1000 + k}`).disabled;

  describe("how many views, how big, how sampled (§1.5)", () => {
    for (const [tier, count] of [["Low", 0], ["Medium", 1], ["High", 2], ["Ultra", 4]] as const) {
      it(`${tier}: ${count} view(s) of five probes`, () => {
        Graphics._apply(tier);
        for (let i = 0; i < 5; i++) mirror(i * 5);
        engine.step(1 / 60);
        feature.sync(World.require());
        const r = feature.request(view, 0);
        if (count === 0) expect(r).toBeNull();
        else expect(r).toMatchObject({ views: count });
      });
    }

    it("Ultra: one view per probe for 0 to 4 probes, each drawn and handed to the receivers", async () => {
      Graphics._apply("Ultra");
      for (let n = 0; n <= 4; n++) {
        if (n > 0) mirror(n * 1.2 - 3, { size: new Vector2(1, 1) });
        await draw();
        expect(feature.request(view, 0)?.views ?? 0).toBe(n);
        if (n > 0) expect(planarReceiverView(scene, camera).count).toBe(n);
      }
    });

    it("at most the live probes (a disabled probe doesn't count), none without any", () => {
      Graphics._apply("Ultra");
      engine.step(1 / 60);
      feature.sync(World.require());
      expect(feature.request(view, 0)).toBeNull();
      mirror(0);
      mirror(5);
      const off = mirror(10);
      off.enabled = false;
      engine.step(1 / 60);
      feature.sync(World.require());
      expect(feature.request(view, 0)).toMatchObject({ views: 2 });
    });

    it("scale: the tier's planarResolution for `tier`, else the probe's share; the largest live probe's", () => {
      Graphics._apply("High"); // planarResolution 0.5
      const p = mirror(0);
      const sync = () => (engine.step(1 / 60), feature.sync(World.require()), feature.request(view, 0)!.scale);
      expect(sync()).toBe(0.5);
      for (const [res, scale] of [["quarter", 0.25], ["half", 0.5], ["full", 1]] as const) {
        p.resolution = res;
        expect(sync()).toBe(scale);
      }
      p.resolution = "quarter";
      mirror(5, { resolution: "full" });
      expect(sync()).toBe(1);
    });

    for (const [tier, msaa] of [["Medium", false], ["High", true], ["Ultra", true]] as const) {
      it(`${tier}: MSAA ${msaa ? "4×" : "off"} on the view's targets, rgba16float, at the scaled size`, async () => {
        Graphics._apply(tier);
        mirror(0);
        await draw();
        expect(feature.request(view, 0)!.msaa).toBe(msaa);
        const clear = named<FrameGraphClearTextureTask>("planar0_0Clear");
        const tm = named<FrameGraphTask>("planar0_0Clear")["_frameGraph" as never] as unknown as FrameGraph;
        const options = tm.textureManager.getTextureCreationOptions(clear.targetTexture as number);
        expect(options.options.samples).toBe(msaa ? 4 : 1);
        expect(options.options.types).toEqual([Constants.TEXTURETYPE_HALF_FLOAT]);
        const scale = Graphics.tier.planarResolution;
        expect(options.size).toEqual({ width: Math.round(640 * scale), height: Math.round(360 * scale) });
      });
    }

    it("adds each view's clear, cull and render pass, then the atlas copy, before the camera's render pass", async () => {
      Graphics._apply("Ultra");
      mirror(0);
      mirror(5);
      await draw();
      const n = names();
      for (const k of [0, 1]) for (const t of [`planar0_${k}Clear`, `planar0_${k}Cull`, `render${1000 + k}`]) expect(n).toContain(t);
      expect(n.indexOf("planarCompose0")).toBeGreaterThan(n.indexOf("render1001"));
      expect(n.indexOf("planarCompose0")).toBeLessThan(n.lastIndexOf("render0"));
    });
  });

  describe("refresh (§1.1) and ranking (§1.5)", () => {
    it("everyFrame: the first two ranks every frame, later ranks on alternate frames", async () => {
      Graphics._apply("Ultra");
      for (let i = 0; i < 4; i++) mirror(i * 1.5 - 2.25);
      await draw(); // every slot is new: all draw
      expect([0, 1, 2, 3].map(drawsSlot)).toEqual([true, true, true, true]);
      const seen: boolean[][] = [];
      for (let f = 0; f < 4; f++) {
        await draw();
        seen.push([0, 1, 2, 3].map(drawsSlot));
      }
      for (const s of seen) expect(s.filter(Boolean).length).toBe(3); // two always, one of the other two
      expect(seen[0]).not.toEqual(seen[1]); // the later two alternate
      expect(seen[0]).toEqual(seen[2]);
    });

    it("onEnable: once, then again each time the probe turns on", async () => {
      Graphics._apply("Medium");
      const p = mirror(0, { refresh: "onEnable" });
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      await draw();
      expect(drawsSlot(0)).toBe(false); // kept
      p.enabled = false;
      await draw(); // no live probe: no views at all
      p.enabled = true;
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      expect(drawsSlot(0)).toBe(false);
    });

    it("onDemand: when first given its slot, then only after capture()", async () => {
      Graphics._apply("Medium");
      const p = mirror(0, { refresh: "onDemand" });
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      expect(drawsSlot(0)).toBe(false);
      p.capture();
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      expect(drawsSlot(0)).toBe(false);
    });

    it("a probe out of view or seen from behind takes no slot; the receivers get only the drawn ones", async () => {
      Graphics._apply("High");
      mirror(0); // in view, facing the camera
      const behind = GameObject.create("behind");
      behind.transform!.position.set(0, 1, -20); // behind the camera
      behind.addBehavior(PlanarReflectionProbe, { size: new Vector2(4, 3) });
      const away = GameObject.create("away");
      away.transform!.position.set(3, 1, 0); // in view, but its +Z faces away from the camera
      away.addBehavior(PlanarReflectionProbe, { size: new Vector2(1, 1) });
      await draw();
      const r = planarReceiverView(scene, camera);
      expect(r.count).toBe(1);
      expect(drawsSlot(0)).toBe(true);
      expect(drawsSlot(1)).toBe(false);
      // Its plane faces the camera: (0, 0, −1), through z = 0.
      expect(Array.from(r.data.subarray(0, 4)).map((v) => Math.round(v * 1e5) / 1e5 + 0)).toEqual([0, 0, -1, 0]);
    });

    it("the bigger mirror on screen ranks first, and a probe keeps its slot while it stays ranked", async () => {
      Graphics._apply("Medium"); // one view
      const small = mirror(-1, { size: new Vector2(1, 1) });
      const under = receiver(-1, 8, 6); // covers the small mirror at either size
      await draw();
      const r = planarReceiverView(scene, camera);
      expect(r.data[3 * 4 + 0]).toBeCloseTo(0.5); // half width of the small one
      mirror(1, { size: new Vector2(4, 3) });
      receiver(1);
      await draw();
      expect(r.data[3 * 4 + 0]).toBeCloseTo(2); // the big one took the slot
      small.size = new Vector2(8, 6);
      await draw();
      expect(r.data[3 * 4 + 0]).toBeCloseTo(4);
      expect(under.isEnabled()).toBe(true);
    });

    it("ranks by screen area × the share of it its receivers cover: a mirror nothing receives ranks below a smaller one that is", async () => {
      Graphics._apply("Medium"); // one view
      mirror(1, { size: new Vector2(4, 3) }); // big, no receiver
      mirror(-2.5, { size: new Vector2(1, 1) });
      const floor = receiver(-2.5, 1, 1);
      await draw();
      const r = planarReceiverView(scene, camera);
      expect(r.data[3 * 4 + 0]).toBeCloseTo(0.5); // the small one, whose receiver is in view
      floor.setEnabled(false); // its receiver hidden: both 0, the World's order
      await draw();
      expect(r.data[3 * 4 + 0]).toBeCloseTo(2);
      floor.setEnabled(true);
      await draw();
      expect(r.data[3 * 4 + 0]).toBeCloseTo(0.5);
      const big = receiver(1); // the big one's receiver: its share is as whole, its area larger
      await draw();
      expect(r.data[3 * 4 + 0]).toBeCloseTo(2);
      expect(big.isEnabled()).toBe(true);
    });
  });

  describe("the mirrored camera (§1.2)", () => {
    /** The view's camera, as its render pass draws with it. */
    const viewCamera = () => named<FrameGraphObjectRendererTask>("render1000").camera;

    for (const reversed of [false, true]) {
      for (const halfZ of [false, true]) {
        it(`${reversed ? "reversed" : "standard"} depth, ${halfZ ? "[0, 1]" : "[−1, 1]"}: the mirror is the near plane, the eye mirrored`, async () => {
          Graphics._apply("Medium");
          babylon.useReverseDepthBuffer = reversed;
          (babylon as { isNDCHalfZRange: boolean }).isNDCHalfZRange = halfZ; // WebGPU's depth range; WebGL2's is [−1, 1]
          camera.getProjectionMatrix(true);
          mirror(0, { clipOffset: 0 });
          await draw();
          const cam = viewCamera();
          // The eye behind the mirror (z = 0), as far as the camera is in front of it.
          expect(cam.globalPosition.z).toBeCloseTo(5, 4);
          expect(cam.globalPosition.y).toBeCloseTo(1, 4);
          const vp = cam.getViewMatrix().multiply(cam.getProjectionMatrix()).m;
          const depth = (x: number, y: number, z: number) => {
            const c = [0, 1, 2, 3].map((j) => x * vp[j] + y * vp[4 + j] + z * vp[8 + j] + vp[12 + j]);
            return c[2] / c[3];
          };
          const near = reversed ? 1 : halfZ ? 0 : -1;
          expect(depth(0.5, 1.2, 0)).toBeCloseTo(near, 3); // on the mirror
          const inFront = depth(0, 1, -2); // between the camera and the mirror: what the mirror shows
          const behind = depth(0, 1, 2); // behind the mirror: clipped
          const inside = (d: number) => (reversed ? d <= 1 && d >= (halfZ ? 0 : -1) : d >= (halfZ ? 0 : -1) && d <= 1);
          expect(inside(inFront)).toBe(true);
          expect(inside(behind)).toBe(false);
        });
      }
    }

    it("draws with the winding flipped and the mirrored eye, only while it draws", async () => {
      Graphics._apply("Medium");
      mirror(0);
      await draw();
      const task = named<FrameGraphObjectRendererTask>("render1000");
      const r = task.objectRenderer;
      r.onInitRenderingObservable.notifyObservers(r);
      expect(scene._mirroredCameraPosition).toBe(task.camera.globalPosition);
      r.onFinishRenderingObservable.notifyObservers(r);
      expect(scene._mirroredCameraPosition).toBeNull();
    });

    it("draws the camera's layers the probe's cullingMask keeps, never water", async () => {
      Graphics._apply("Medium");
      camera.layerMask = 0b111 | (1 << 31); // with the editor's bit
      mirror(0, { cullingMask: 0b101 });
      await draw();
      expect(named<FrameGraphObjectRendererTask>("render1000").camera.layerMask).toBe(0b101);
      const water = CreateBox("water", { size: 1 }, scene);
      const box = CreateBox("box", { size: 1 }, scene);
      leaveOutOfPlanarViews(water);
      expect(drawsInPlanarViews(water)).toBe(false);
      expect(drawsInPlanarViews(box)).toBe(true);
    });
  });

  it("hands the frame's visibility each view that draws, aimed, culled through its oblique frustum, and culls the list chosen for it (T25)", async () => {
    Graphics._apply("Medium");
    mirror(0, { clipOffset: 0 });
    await draw();
    engine.step(1 / 60);
    feature.sync(World.require());
    babylon.endFrame(); // a new engine frame: the views are ranked and aimed again
    const views = feature.views(camera);
    expect(views.length).toBe(1);
    const v = views[0]!;
    expect(v.camera).toBe(named<FrameGraphObjectRendererTask>("render1000").camera);
    expect(v.visibility).toMatchObject({ kind: "texture", projection: "perspective", occlusion: false });
    expect(v.visibility.levelOffset).toBe(1); // §1.2: selected with lodBias +1, one level coarser
    expect(v.visibility.key).toMatch(/^planar:/);
    expect(v.objects).toBeNull(); // until the visibility chooses its list
    // The eye is the mirrored one; inside every plane: what the mirror shows; behind the mirror: outside one (the oblique near).
    expect(v.visibility.position[2]).toBeCloseTo(5, 4);
    const inside = (x: number, y: number, z: number) => [0, 1, 2, 3, 4, 5].every((i) => {
      const p = v.visibility.planes;
      return p[i * 4]! * x + p[i * 4 + 1]! * y + p[i * 4 + 2]! * z + p[i * 4 + 3]! >= -1e-4;
    });
    expect(inside(0, 1, -2)).toBe(true);
    expect(inside(0, 1, 2)).toBe(false);
    // Far away along the view: inside (the camera's far), not culled by the oblique projection's skewed far plane.
    expect(inside(0, 1, -500)).toBe(true);
    // Asked again in the same frame (the graph's update): the same list, not ranked again.
    expect(feature.views(camera)).toBe(views);
    // The view's cull reads that list once it has one.
    const cull = named<FrameGraphTask & { view: unknown }>("planar0_0Cull");
    expect(cull.view).toBe(v);
    // A camera without planar views has none.
    expect(feature.views(new TargetCamera("other", new BabylonVector3(0, 0, 0), scene))).toEqual([]);
  });

  it("culls a view at its probe's far distance from the mirrored eye, and behind the mirror", async () => {
    Graphics._apply("Medium");
    mirror(0, { clipOffset: 0, far: 10 });
    await draw();
    engine.step(1 / 60);
    feature.sync(World.require());
    babylon.endFrame();
    const v = feature.views(camera)[0]!;
    const eye = v.visibility.position[2]!; // the mirrored eye, behind the mirror at z = 0
    const inside = (z: number) => [0, 1, 2, 3, 4, 5].every((i) => {
      const p = v.visibility.planes;
      return p[i * 4]! * 0 + p[i * 4 + 1]! * 1 + p[i * 4 + 2]! * z + p[i * 4 + 3]! >= -1e-4;
    });
    expect(inside(-2)).toBe(true); // in front of the mirror, 7 m from the eye
    expect(inside(eye - 12)).toBe(false); // past the 10 m far
    expect(inside(2)).toBe(false); // behind the mirror
  });

  it("tells the debug views each slot's mirror, view-projection, atlas rectangle and the boxes its cull kept (T25)", async () => {
    Graphics._apply("Ultra");
    mirror(-3, { refresh: "onDemand" });
    mirror(3);
    const floor = receiver(3);
    await draw();
    await draw(); // the onDemand probe's view is now kept from the frame before
    // The graph isn't built here (its build is stubbed): record and run each view's cull as Babylon's graph does.
    type Cull = FrameGraphTask & { kept: readonly unknown[]; _execute(): void };
    const culls = [named<Cull>("planar0_0Cull"), named<Cull>("planar0_1Cull")];
    for (const cull of culls) {
      const graph = (cull as unknown as { _frameGraph: { _currentProcessedTask: unknown } })._frameGraph;
      graph._currentProcessedTask = cull;
      cull.record();
      graph._currentProcessedTask = null;
      cull._execute();
    }
    const out: PlanarDebugCamera = { slots: [], count: 0, atlas: null };
    expect(feature.debug(camera, out)).toBe(true);
    expect(out.count).toBe(2);
    expect(out.atlas).toBe(planarReceiverView(scene, camera).texture);
    const byX = (x: number) => out.slots.find((d) => Math.abs((d.corners[0]! + d.corners[3]!) / 2 - x) < 1e-4)!;
    const kept = byX(-3), drawn = byX(3);
    expect([kept.shown, kept.drew, kept.boxCount]).toEqual([true, false, 0]);
    expect([drawn.shown, drawn.drew]).toEqual([true, true]);
    // Its corners are the mirror's (4 × 3 m around (3, 1, 0)), its rectangle one of the atlas's slots.
    const xs = [0, 3, 6, 9].map((i) => drawn.corners[i]!), ys = [1, 4, 7, 10].map((i) => drawn.corners[i]!);
    expect(Math.min(...xs)).toBeCloseTo(1, 4);
    expect(Math.max(...xs)).toBeCloseTo(5, 4);
    expect(Math.min(...ys)).toBeCloseTo(-0.5, 4);
    expect(Math.max(...ys)).toBeCloseTo(2.5, 4);
    expect(drawn.rect[2]! * drawn.rect[3]!).toBeGreaterThan(0);
    expect(Array.from(drawn.viewProjection).some((v) => v !== 0)).toBe(true);
    // The boxes are what its cull kept this frame: the receiver in front of the mirror among them.
    const cull = culls.find((c) => !c.disabled)!;
    expect(drawn.boxCount).toBe(cull.kept.length);
    expect(drawn.boxCount).toBeGreaterThan(0);
    const box = floor.getBoundingInfo().boundingBox;
    const boxes = Array.from({ length: drawn.boxCount }, (_, i) => Array.from(drawn.boxes.subarray(i * 6, i * 6 + 6)));
    expect(boxes.some((b) => b.every((v, i) => Math.abs(v - [box.minimumWorld.x, box.minimumWorld.y, box.minimumWorld.z, box.maximumWorld.x, box.maximumWorld.y, box.maximumWorld.z][i]!) < 1e-4))).toBe(true);
    // Refilled in place: the same slots next frame; and nothing for a camera without views.
    const slots = out.slots.slice();
    await draw();
    feature.debug(camera, out);
    expect(out.slots).toEqual(slots);
    expect(out.slots.every((d, i) => d === slots[i])).toBe(true);
    expect(feature.debug(new TargetCamera("other", new BabylonVector3(0, 0, 0), scene), out)).toBe(false);
    expect([out.count, out.atlas]).toEqual([0, null]);
  });

  describe("one view per plane (coplanar probes share it, as Unreal's planar reflection)", () => {
    /** Receiver record `k`'s vec4 `v` (`packPlanarProbe`'s layout). */
    const record = (k: number, v: number) => Array.from(planarReceiverView(scene, camera).data.subarray((k * PLANAR_VEC4S + v) * 4, (k * PLANAR_VEC4S + v) * 4 + 4));

    it("draws two coplanar probes' reflection once and feeds both receivers from it; another plane gets a view of its own", async () => {
      Graphics._apply("Ultra");
      mirror(-1.5, { size: new Vector2(1, 1) }, 0);
      mirror(1.5, { size: new Vector2(2, 1) }, 0);
      receiver(-1.5, 1, 1);
      receiver(1.5, 2, 1);
      await draw();
      expect(feature.request(view, 0)).toMatchObject({ views: 1 });
      expect(names()).toContain("planar0_0Clear");
      expect(names()).not.toContain("planar0_1Clear");
      expect(drawsSlot(0)).toBe(true);
      expect(planarReceiverView(scene, camera).count).toBe(2);
      // Each its own rectangle; the same slot and view-projection.
      expect([record(0, 3)[0], record(1, 3)[0]].map((v) => Math.round(v! * 100) / 100).sort()).toEqual([0.5, 1]);
      expect(record(0, 8)).toEqual(record(1, 8));
      for (let v = 4; v < 8; v++) expect(record(0, v)).toEqual(record(1, v));
      mirror(0, { size: new Vector2(1, 1) }, 2); // further back: a plane of its own
      await draw();
      expect(feature.request(view, 0)).toMatchObject({ views: 2 });
      expect(names()).toContain("planar0_1Clear");
      expect(planarReceiverView(scene, camera).count).toBe(3);
    });

    it("keeps coplanar probes apart when the view they'd draw differs (far, layers, clip offset, resolution, refresh)", async () => {
      Graphics._apply("Ultra");
      mirror(-1.5, { size: new Vector2(1, 1) }, 0);
      const other = mirror(1.5, { size: new Vector2(1, 1), far: 30 }, 0);
      await draw();
      expect(feature.request(view, 0)).toMatchObject({ views: 2 });
      other.far = 0;
      await draw();
      expect(feature.request(view, 0)).toMatchObject({ views: 1 });
      other.refresh = "onDemand";
      await draw();
      expect(feature.request(view, 0)).toMatchObject({ views: 2 });
    });

    it("redraws an onDemand plane's shared view when any of its probes asks", async () => {
      Graphics._apply("Medium");
      mirror(-1.5, { size: new Vector2(1, 1), refresh: "onDemand" }, 0);
      const second = mirror(1.5, { size: new Vector2(1, 1), refresh: "onDemand" }, 0);
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      expect(drawsSlot(0)).toBe(false);
      second.capture();
      await draw();
      expect(drawsSlot(0)).toBe(true);
      await draw();
      expect(drawsSlot(0)).toBe(false);
    });
  });

  it("flags a mesh as a receiver when it or a probe moves into the other, after frames where nothing moved (§6.6)", async () => {
    Graphics._apply("Medium");
    const material = new PBRMaterial("m", scene);
    const flagged = (mesh: ReturnType<typeof receiver>) => (geometryFlagsOf(mesh, material) & GEOMETRY_FLAG_PLANAR_RECEIVER) !== 0;
    const p = mirror(0, {}, 0);
    const box = receiver(10, 1, 1); // well outside the mirror's 4 × 3 m rectangle
    await draw();
    await draw();
    expect(flagged(box)).toBe(false);
    box.position.set(0, 1, 0);
    box.computeWorldMatrix(true);
    await draw();
    expect(flagged(box)).toBe(true);
    await draw();
    expect(flagged(box)).toBe(true); // kept
    p.node.transform!.position.set(20, 1, 0);
    await draw();
    expect(flagged(box)).toBe(false);
    p.size = new Vector2(44, 3); // reaching back over it
    await draw();
    expect(flagged(box)).toBe(true);
    p.enabled = false;
    await draw();
    expect(flagged(box)).toBe(false);
  });

  it("fills the same receiver record frame after frame (nothing made per frame), every drawn probe in it", async () => {
    Graphics._apply("Ultra");
    for (let i = 0; i < 4; i++) mirror(i * 1.5 - 2.25, { refresh: i === 3 ? "onDemand" : "everyFrame" });
    await draw();
    await draw();
    const r = planarReceiverView(scene, camera);
    const data = r.data;
    await draw();
    expect(planarReceiverView(scene, camera).data).toBe(data);
    expect(r.count).toBe(4);
    expect(data.length).toBe(PLANAR_MAX_PROBES * PLANAR_VEC4S * 4);
  });
});

describe("the planar receivers' shader (ADR 0785 §1.3)", () => {
  it("compiles in while the warm-up draws content with a planar probe, and out after it, unless the scene has probes (ADR 0698)", async () => {
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    try {
      const box = CreateBox("b", { size: 1 }, scene);
      warmPlanarReceivers(scene, true);
      expect((await shaderText(new PBRMaterial("warming", scene), box)).defines).toContain("#define MYCO_PLANAR");
      warmPlanarReceivers(scene, false);
      expect((await shaderText(new PBRMaterial("warmed", scene), box)).defines).not.toContain("MYCO_PLANAR");
      // Probes live: the warm-up ending leaves the receivers on, and marks nothing dirty.
      setPlanarReceivers(scene, true);
      warmPlanarReceivers(scene, true);
      const dirty = vi.spyOn(scene, "markAllMaterialsAsDirty");
      warmPlanarReceivers(scene, false);
      expect(dirty).not.toHaveBeenCalled();
      expect((await shaderText(new PBRMaterial("live", scene), box)).defines).toContain("#define MYCO_PLANAR");
      setPlanarReceivers(scene, false);
      expect(dirty).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: compiles in only while the scene has planar probes, after the reflection, without stranding a ;`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const box = CreateBox("b", { size: 1 }, scene);
        const off = await shaderText(new PBRMaterial("off", scene), box);
        expect(off.defines).not.toContain("MYCO_PLANAR");
        setPlanarReceivers(scene, true);
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_PLANAR");
        const f = on.fragment;
        expect(f).toContain("mycoPlanarLookup(");
        expect(f).toContain(language === "wgsl" ? "textureSampleLevel(mycoPlanarAtlas, mycoPlanarAtlasSampler" : "textureLod(mycoPlanarAtlas");
        expect(f).toContain(language === "wgsl" ? "uniforms.mycoPlanar[" : "mycoPlanar[");
        // The Gaussian (§1.2): four taps, each at its own UV and level, averaged.
        for (const [sx, sy] of [["-1.0", "-1.0"], ["1.0", "-1.0"], ["-1.0", "1.0"], ["1.0", "1.0"]]) expect(f).toContain(`mycoPlanarTap(mycoPl, ${sx}, ${sy})`);
        for (let k = 0; k < 4; k++) expect(f).toContain(language === "wgsl" ? `textureSampleLevel(mycoPlanarAtlas, mycoPlanarAtlasSampler, mycoT${k}.xy, mycoT${k}.z)` : `textureLod(mycoPlanarAtlas, mycoT${k}.xy, mycoT${k}.z)`);
        // After Babylon's reflection block, mixing into its radiance.
        const read = f.indexOf("#if defined(MYCO_PLANAR) && defined(REFLECTION)");
        expect(read).toBeGreaterThan(f.indexOf("#define CUSTOM_REFLECTION"));
        expect(f.slice(read)).toContain("reflectionOut.environmentRadiance");
        expect(f).not.toMatch(/^\s*;\s*$/m);
        setPlanarReceivers(scene, false);
        const again = await shaderText(new PBRMaterial("again", scene), box);
        expect(again.defines).not.toContain("MYCO_PLANAR");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
