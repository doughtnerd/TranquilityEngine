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
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { CascadeCache, CasterWatch } from "./cascadeCache";
import { markFadeSource } from "./lodFade";
import { markShadowMoves } from "./movingShadows";
import { cascadeCasterList, type CascadeExpander, type Casters } from "./shadowCulling";
import { Refill } from "./refill";
import { allocationsIn } from "../../tests/allocationProfile";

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
    const expander: CascadeExpander = { begin: () => {}, beginReach: () => {}, expand: () => false, claims: (m) => m === many, changes: () => {}, movingBoxes: () => {}, clusterVersion: () => 0, castsThroughClusters: () => false };
    expect(frame([many, one], expander)).toEqual([4.5]);
  });

  it("allocates nothing on a frame where casters move and still ones stay, writing changes into a kept list (CPU pass 3)", async () => {
    const meshes = Array.from({ length: 40 }, (_, i) => box(`b${i}`, i * 2));
    const changed = new Refill<number>();
    const read = (): void => {
      scene.incrementRenderId();
      changed.begin();
      watch.read(meshes, null, changed);
      changed.end();
    };
    let t = 0;
    const run = (frames: number): void => {
      for (let i = 0; i < frames; i++) {
        meshes[0]!.position.x = ++t; // one keeps moving
        read();
      }
    };
    // The first frames see each caster and settle; the rest are steady. 20k frames: a once-a-frame function can stay
    // unoptimised for thousands of frames, and unoptimised code boxes every fractional number it loads (CPU pass 4).
    run(20000);
    expect(changed.items).toEqual([]);
    // Measured again while a run shows something: V8 optimising mid-run allocates once, a per-frame allocation every time.
    // A caster's `movedAt` was -Infinity until it first moved: a double field, boxed on each load while `read` ran
    // unoptimised (about 32 B a caster a frame; `--execArgv=--no-opt` showed it every run).
    let found = await allocationsIn(/render\/babylon\/cascadeCache\.ts/, () => run(400));
    for (let i = 0; i < 4 && found.length; i++) {
      // A busy machine (other test files in parallel) optimises later: give V8's concurrent compiler time, and more frames.
      await new Promise((r) => setTimeout(r, 50));
      run(2000);
      found = await allocationsIn(/render\/babylon\/cascadeCache\.ts/, () => run(400));
    }
    expect(found).toEqual([]);
  });

  it("draws a kept cascade's movers pass for movers drawn by others (cluster casters), with none of its own (ADR 0781 §7)", async () => {
    // The null engine with a WebGPU device's parts, a cascaded generator on it, and its map's textures as copyable GPU ones.
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, draw: () => {}, end: () => {} };
    const texture = { format: "depth32float", usage: 0x01, sampleCount: 1, createView: () => ({}), destroy: () => {} };
    Object.assign(engine, {
      _device: {
        createShaderModule: () => ({}),
        createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
        createTexture: () => ({ ...texture }),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      },
      _renderEncoder: { copyTextureToTexture: () => {}, beginRenderPass: () => pass },
      _endCurrentRenderPass: () => {},
      // The null engine has no depth textures (a WebGL call): the map's depth is the device's.
      createDepthStencilTexture: () => ({ _hardwareTexture: { underlyingResource: texture }, dispose: () => {}, incrementReferences: () => {} }),
    });
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    const light = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
    const generator = new CascadedShadowGenerator(256, light);
    const map = generator.getShadowMap()!;
    map.getInternalTexture()!._hardwareTexture = { underlyingResource: { ...texture, format: "rgba16float" } } as never;
    map.renderList = [];
    // What Babylon draws each time the cache has it draw the layer, and which casters that pass lists.
    const drawn: Casters[] = [];
    const target = map as unknown as { _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void };
    const cache = new CascadeCache(generator);
    target._renderToTarget = () => void drawn.push(cache.wanted());
    cache.update([], "settings");
    const layer = () => {
      drawn.length = 0;
      target._renderToTarget(0, false, false, 0);
      return [...drawn];
    };
    expect(layer()).toEqual(["all"]); // its copy isn't ready yet: drawn whole
    await new Promise((r) => setTimeout(r, 0));
    expect(layer()).toEqual(["still"]); // no mover: nothing more
    // A cluster mover reaches it: a movers pass, though no classic caster moves.
    const box = [-1, -1, -1, 1, 1, 1];
    cache.moreMovers = (l, out) => void (l === 0 && out.push(...box));
    cache.update([], "settings");
    expect(layer()).toEqual(["moving"]);
    cache.moreMovers = () => {};
    expect(layer()).toEqual([]); // gone: what it drew is put back, nothing is drawn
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

describe("the cascades fitted and decided ahead of the map's draw (task P7b, rulings R49 and R50)", () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    for (const e of engines.splice(0)) e.dispose();
  });

  /** A scene on a null engine with a WebGPU device's parts, a camera, a sun with a cascaded map, its cache and a caster. */
  const world = () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, draw: () => {}, end: () => {} };
    const texture = { format: "depth32float", usage: 0x01, sampleCount: 1, createView: () => ({}), destroy: () => {} };
    Object.assign(engine, {
      _device: {
        createShaderModule: () => ({}),
        createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
        createTexture: () => ({ ...texture }),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      },
      _renderEncoder: { copyTextureToTexture: () => {}, beginRenderPass: () => pass },
      _endCurrentRenderPass: () => {},
      createDepthStencilTexture: () => ({ _hardwareTexture: { underlyingResource: texture }, dispose: () => {}, incrementReferences: () => {} }),
    });
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    const camera = new FreeCamera("eye", new Vector3(0, 5, -20), scene);
    camera.maxZ = 200;
    scene.activeCamera = camera;
    const light = new DirectionalLight("sun", new Vector3(0.3, -1, 0.2), scene);
    const generator = new CascadedShadowGenerator(512, light);
    generator.numCascades = 3;
    generator.stabilizeCascades = true;
    const map = generator.getShadowMap()!;
    map.getInternalTexture()!._hardwareTexture = { underlyingResource: { ...texture, format: "rgba16float" } } as never;
    const caster = CreateBox("caster", { size: 4 }, scene);
    map.renderList = [caster];
    const cache = new CascadeCache(generator);
    const transforms = () => [0, 1, 2].map((i) => Array.from(generator.getCascadeTransformMatrix(i)!.m));
    /** What the map's bind does as Babylon draws it: the split if it changed, and the matrices. */
    const bind = () => map.onBeforeBindObservable.notifyObservers(map);
    /** What the scene does before it draws: the camera's matrices (its projection too, which the fit reads) and the caster's. */
    const pose = () => {
      camera.computeWorldMatrix();
      camera.getProjectionMatrix(true);
      caster.computeWorldMatrix(true);
    };
    return { engine, scene, camera, light, caster, generator, map, cache, transforms, bind, pose };
  };

  it("fits ahead the matrices the map's own fit gives in the same frame, frame after frame, and the map's fit keeps them", () => {
    // Two identical worlds: one fitted ahead of its draw, one fitted only by its draw (as with the switch off).
    const ahead = world(), own = world();
    for (let frame = 0; frame < 40; frame++) {
      for (const w of [ahead, own]) {
        // The camera and the sun move, the caster now and then: the cache keeps some cascades and moves others.
        w.camera.position.set(Math.sin(frame * 0.3) * 6, 5, -20 + frame * 0.7);
        w.camera.rotation.y = frame * 0.05;
        w.light.direction.set(0.3 + frame * 0.01, -1, 0.2);
        if (frame % 9 === 0) w.caster.position.x = frame;
        w.pose();
        w.cache.update([], "settings");
      }
      ahead.cache.fit();
      const early = ahead.transforms();
      expect(early.flat().filter((x) => !Number.isFinite(x))).toEqual([]); // real matrices: NaN would equal NaN below
      ahead.bind();
      expect(ahead.transforms()).toEqual(early); // the draw's own fit keeps what was fitted
      own.generator.getShadowMap()!; // (no early fit)
      (own.generator as unknown as { _computeShadowCastersBoundingInfo(): void })._computeShadowCastersBoundingInfo();
      own.bind();
      expect(early).toEqual(own.transforms());
      for (const w of [ahead, own]) w.engine.endFrame();
    }
  });

  it("places each cascade once a frame when fitted ahead: the map's own fit in that frame leaves the cache's count of frames alone", async () => {
    // Two identical worlds, both fitted and decided ahead each frame; only one has its map bound after (as Babylon's
    // task binds it), which fits the cascades again. That second fit must not place them again: a cascade placed twice
    // a frame would count each frame twice, and redraw its still casters twice as often as the other world.
    const bound = world(), alone = world();
    const decided: Record<"bound" | "alone", string[]> = { bound: [], alone: [] };
    const draw = (w: ReturnType<typeof world>): void => {
      const target = w.map as unknown as { _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void };
      for (let layer = 0; layer < 3; layer++) target._renderToTarget(0, false, false, layer);
    };
    for (const w of [bound, alone]) {
      // A ground under everything, so the casters reach past each cascade's ball and its box can stay where it is.
      const ground = CreateBox("ground", { width: 2000, height: 1, depth: 2000 }, w.scene);
      ground.position.y = -1;
      w.map.renderList!.push(ground);
      (w.map as unknown as { _renderToTarget(): void })._renderToTarget = () => {};
      w.cache.update([], "settings");
      w.cache.fit();
      w.cache.decide();
      draw(w);
    }
    await new Promise((r) => setTimeout(r, 0)); // the copies are ready
    for (let frame = 0; frame < 300; frame++) {
      for (const [name, w] of [["bound", bound], ["alone", alone]] as const) {
        w.engine.endFrame();
        // The camera stands still but for a step now and then: the cascades stay, are kept, and refresh.
        w.camera.position.set(frame % 97 === 0 ? frame * 0.5 : Math.floor(frame / 97) * 48.5, 5, -20);
        w.pose();
        w.cache.update([], "settings");
        w.cache.fit();
        decided[name].push(w.cache.decide().join(" "));
        if (w === bound) w.bind();
        draw(w);
      }
    }
    expect(decided.bound).toEqual(decided.alone);
    // The run meets every decision, the refresh of still casters included.
    expect(decided.alone.some((d) => d.includes("still"))).toBe(true);
    expect(decided.alone.some((d) => d.includes("nothing"))).toBe(true);
  });

  it("decides each cascade's first draw once a frame, and the map's draw goes by it", async () => {
    const w = world();
    const drawn: Casters[] = [];
    const target = w.map as unknown as { _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void };
    target._renderToTarget = () => void drawn.push(w.cache.wanted());
    // (The cascades are not fitted here: they stay where they are, and only the copy and the draws decide.)
    w.cache.update([], "settings");
    expect(w.cache.decide()).toEqual(["all", "all", "all"]); // the copy isn't ready yet: every cascade whole
    for (let layer = 0; layer < 3; layer++) target._renderToTarget(0, false, false, layer);
    await new Promise((r) => setTimeout(r, 0)); // the copy is ready now, in the same frame
    expect(w.cache.decide()).toEqual(["all", "all", "all"]); // decided once: the frame keeps it
    drawn.length = 0;
    target._renderToTarget(0, false, false, 0);
    expect(drawn).toEqual(["all"]); // the draw goes by the decision, not by the copy that became ready since
    // A new frame decides again: the still casters on a cleared layer, then nothing (the layer is kept).
    const next = (): readonly string[] => {
      w.engine.endFrame();
      w.cache.update([], "settings");
      const decided = [...w.cache.decide()];
      drawn.length = 0;
      for (let layer = 0; layer < 3; layer++) target._renderToTarget(0, false, false, layer);
      return decided;
    };
    expect(next()).toEqual(["still", "still", "still"]);
    expect(drawn).toEqual(["still", "still", "still"]);
    expect(next()).toEqual(["nothing", "nothing", "nothing"]);
    expect(drawn).toEqual([]);
  });

  it("skips the task's clear of each layer the render core drew, and lets it clear a layer the core left to it (R49, R59)", () => {
    const w = world();
    const cleared: number[] = [];
    const target = w.map as unknown as { _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void };
    // A layer's draw clears it first, as Babylon's does; the clear's observers after the cache's are the generator's.
    target._renderToTarget = (_face, _pp, _dump, layer = 0) => void w.map.onClearObservable.notifyObservers(w.engine as never, -1, undefined, undefined, layer);
    w.cache.update([], "settings");
    w.map.onClearObservable.add((_e, state) => void cleared.push(state.userInfo as number));
    const frame = (core: number | null): number[] => {
      w.engine.endFrame();
      w.cache.update([], "settings");
      w.cache.decide(); // every cascade whole: the copy isn't ready
      if (core !== null) w.cache.coreDrew(core);
      cleared.length = 0;
      for (let layer = 0; layer < 3; layer++) target._renderToTarget(0, false, false, layer);
      return [...cleared];
    };
    expect(frame(null)).toEqual([0, 1, 2]); // the core drew nothing: the task clears every layer
    expect(frame(0)).toEqual([]); // the core drew every layer first
    expect(frame(1 << 1)).toEqual([1]); // it left cascade 1 to the task, which draws that layer whole
    expect(frame(null)).toEqual([0, 1, 2]);
  });

  it("decides again, in a frame decided ahead, each cascade a change told after makes stale, and the map's draw goes by it", async () => {
    // With `Graphics.renderCore.extraction` on the cascades are decided ahead while the views are listed, before the
    // mesh feature's lists say where its still casters changed this frame (`prepareCascades`): told then, the cache
    // decides again, so the frame's draw never keeps a layer that holds a caster's old shadow.
    const w = world();
    const drawn: Casters[] = [];
    const target = w.map as unknown as { _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void };
    target._renderToTarget = () => void drawn.push(w.cache.wanted());
    const draw = () => {
      drawn.length = 0;
      for (let layer = 0; layer < 3; layer++) target._renderToTarget(0, false, false, layer);
    };
    // Fitted ahead each frame (the cascades are placed, so a box can reach them), the camera standing still; a ground
    // under everything, so the casters reach past each cascade's ball and its box can stay where it is.
    const ground = CreateBox("ground", { width: 2000, height: 1, depth: 2000 }, w.scene);
    ground.position.y = -1;
    w.map.renderList!.push(ground);
    const ahead = (): string[] => {
      w.pose();
      w.cache.update([], "settings");
      w.cache.fit();
      return [...w.cache.decide()];
    };
    ahead();
    draw();
    await new Promise((r) => setTimeout(r, 0)); // the copy is ready
    for (let frame = 0; frame < 3; frame++) {
      w.engine.endFrame();
      ahead();
      draw();
    }
    // A frame decided ahead keeps every layer; then a still caster at the origin changes (told after the decision).
    w.engine.endFrame();
    const decided = ahead();
    expect(decided).toEqual(["nothing", "nothing", "nothing"]);
    w.cache.update([-2, -2, -2, 2, 2, 2], "settings");
    const now = [...w.cache.decide()];
    expect(now).toContain("still");
    expect(now.every((d) => d === "still" || d === "nothing")).toBe(true);
    draw();
    expect(drawn).toEqual(now.filter((d) => d === "still"));
    // A change told after that reaches no cascade decides nothing again.
    w.engine.endFrame();
    const kept = ahead();
    w.cache.update([5000, 5000, 5000, 5001, 5001, 5001], "settings");
    expect([...w.cache.decide()]).toEqual(kept);
  });
});
