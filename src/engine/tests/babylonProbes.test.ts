// ADR 0075 stage 6: reflection probes on the Babylon backend, headless on Babylon's NullEngine.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Vector3 as BabylonVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, Graphics, ReflectionProbe, SceneManager, Vector3 } from "../index";
import { BabylonProbes } from "../render/babylon/probes";

describe("reflection probes on the Babylon backend (ADR 0075 stage 6)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let probes: BabylonProbes;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    probes = new BabylonProbes(scene);
    Graphics.quality = "High"; // probes on
  });

  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    probes.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  /** Shaders compile asynchronously: the probes' copy from their first sync, a mesh's material when a capture first asks (a tick on NullEngine). */
  const copierCompiled = () => new Promise((r) => setTimeout(r, 0));

  const probe = (pos: [number, number, number], size: [number, number, number], props: Record<string, unknown> = {}) => {
    const n = GameObject.create("probe");
    n.transform!.position.set(...pos);
    return n.addBehavior(ReflectionProbe, { size: new Vector3(...size), ...props });
  };
  const sync = (ready = true) => {
    engine.step(1 / 60);
    probes.sync(World.require(), () => [], ready);
  };

  it("captures once the scene is ready, and then reflects into the smallest box holding a point", () => {
    probe([0, 0, 0], [20, 20, 20]);
    probe([2, 0, 0], [4, 4, 4]);
    sync(false);
    expect(probes.state(0).captured).toBe(0); // not before the scene has loaded
    expect(probes.lookup(0, 0, 0)).toBeNull();
    sync(true);
    expect(probes.state(0)).toMatchObject({ captured: 2, probes: 2 });
    const small = probes.lookup(2, 0, 0);
    const big = probes.lookup(-8, 0, 0);
    expect(small).not.toBeNull();
    expect(big).not.toBeNull();
    expect(small!.texture).not.toBe(big!.texture);
    expect(probes.lookup(50, 0, 0)).toBeNull(); // outside every box
  });

  it("uses the probe's intensity, and drops probes when the tier turns them off", () => {
    probe([0, 0, 0], [10, 10, 10], { intensity: 0.5 });
    sync();
    expect(probes.lookup(0, 0, 0)!.intensity).toBe(0.5);
    const off = Graphics.tiers.find((name) => {
      Graphics.quality = name;
      return Graphics.tier.reflectionProbes === "off";
    });
    if (!off) return;
    sync();
    expect(probes.lookup(0, 0, 0)).toBeNull();
  });

  it("box-projects a probe's map when asked, and stops when not (ADR 0110)", () => {
    const p = probe([1, 2, 3], [4, 5, 6], { boxProjection: true });
    sync();
    const tex = probes.lookup(1, 2, 3)!.texture as unknown as { boundingBoxSize: { x: number; y: number; z: number } | null; boundingBoxPosition: { x: number; y: number; z: number } };
    expect(tex.boundingBoxSize).toMatchObject({ x: 4, y: 5, z: 6 });
    expect(tex.boundingBoxPosition).toMatchObject({ x: 1, y: 2, z: 3 });
    p.boxProjection = false;
    sync();
    expect(tex.boundingBoxSize).toBeFalsy();
  });

  it("names a neighbour to blend towards near a box's faces (ADR 0110)", () => {
    probe([0, 0, 0], [20, 20, 20]);
    probe([0, 0, 0], [4, 4, 4], { blendDistance: 1, intensity: 2 });
    sync();
    expect(probes.lookup(0, 0, 0)!.blend).toBeNull();
    const hit = probes.lookup(1.5, 0, 0)!;
    expect(hit.intensity).toBe(2);
    expect(hit.blend).toMatchObject({ weight: 0.5, intensity: 1, box: null });
  });

  it("gives the warm-up every probe, plus a blended hit for each probe that can blend (ADR 0080, 0110)", () => {
    probe([0, 0, 0], [20, 20, 20], { blendDistance: 1 }); // the biggest: nothing bigger to blend towards
    probe([0, 0, 0], [4, 4, 4], { blendDistance: 1 }); // inside the big one: blends towards it
    probe([50, 0, 0], [4, 4, 4], { blendDistance: 1 }); // alone: nothing to blend towards
    sync();
    const hits = probes.warmHits();
    expect(hits.filter((h) => !h.blend)).toHaveLength(3);
    const blended = hits.filter((h) => h.blend);
    expect(blended).toHaveLength(1);
    expect(blended[0]!.texture).toBe(probes.lookup(1.5, 0, 0)!.texture);
    expect(blended[0]!.blend!.texture).toBe(probes.lookup(1.5, 0, 0)!.blend!.texture); // the neighbour a mesh there blends towards
    expect(blended[0]!.blend!.weight).toBeGreaterThan(0);
    expect(blended[0]!.blend!.weight).toBeLessThan(1); // so the copy defines MYCO_PROBE_BLEND
  });

  it("uses a baked map instead of capturing, and captures when it isn't in the project (ADR 0110)", () => {
    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (m: string) => warnings.push(m);
    try {
      probe([0, 0, 0], [10, 10, 10], { refresh: "baked", bakedMap: "probes/missing.env" });
      sync();
      expect(warnings.some((w) => w.includes("missing.env"))).toBe(true);
      expect(probes.state(0).captured).toBe(1); // captured instead
    } finally {
      console.warn = warn;
    }
  });

  it("forgets a probe whose component is gone", () => {
    const p = probe([0, 0, 0], [10, 10, 10]);
    sync();
    expect(probes.state(0).probes).toBe(1);
    GameObject.destroy(p.node);
    sync();
    expect(probes.state(0).probes).toBe(0);
  });

  it("frees a baked map with its probe when the component is gone", () => {
    Assets.addSource(Assets.fromObject({ "probes/room.env": "data:application/octet-stream;base64,AAAA" }));
    const p = probe([0, 0, 0], [10, 10, 10], { refresh: "baked", bakedMap: "probes/room.env" });
    const before = new Set(scene.textures);
    sync();
    const baked = scene.textures.filter((t) => !before.has(t));
    expect(baked.length).toBeGreaterThan(0); // the baked map, loading
    GameObject.destroy(p.node);
    sync();
    expect(scene.textures.filter((t) => baked.includes(t))).toEqual([]);
  });

  describe("capturing", () => {
    const frame = () => {
      sync();
      probes.capture(null);
    };

    it("gives materials a map it never draws the capture into: meshes in the box reflect it while they're drawn", () => {
      const drawn: unknown[] = [];
      const bind = babylon.bindFramebuffer.bind(babylon);
      let cubes: unknown[] = [];
      babylon.bindFramebuffer = (...args: Parameters<typeof bind>) => {
        cubes.push(args[0].texture);
        return bind(...args);
      };
      // What a mesh of the capture would sample, while each face draws.
      const mesh = CreateBox("box", {}, scene);
      mesh.onBeforeRenderObservable.add(() => drawn.push(cubes.at(-1)));
      new FreeCamera("camera", BabylonVector3.Zero(), scene);
      probe([0, 0, 0], [10, 10, 10]);
      engine.step(1 / 60);
      probes.sync(World.require(), () => [mesh], true);
      const sampled = probes.lookup(0, 0, 0)!.texture.getInternalTexture();
      cubes = [];
      probes.capture(null);
      expect(cubes.length).toBeGreaterThan(0);
      expect(cubes).toContain(sampled); // the capture reaches it, by a copy
      expect(drawn).not.toContain(sampled);
    });

    it("draws every probe's faces into one shared cube, so a mesh has one draw context per face, not per probe and face", () => {
      // On WebGPU each render pass gives each mesh a draw context, and each draw context a uniform buffer per effect:
      // a cube per probe made thousands of GPU buffers in a scene with ten probes.
      const bound: unknown[] = [];
      const bind = babylon.bindFramebuffer.bind(babylon);
      babylon.bindFramebuffer = (...args: Parameters<typeof bind>) => {
        bound.push(args[0]);
        return bind(...args);
      };
      const mesh = CreateBox("box", {}, scene);
      new FreeCamera("camera", BabylonVector3.Zero(), scene);
      probe([0, 0, 0], [10, 10, 10]);
      probe([30, 0, 0], [10, 10, 10]);
      engine.step(1 / 60);
      probes.sync(World.require(), () => [mesh], true);
      const sampled = [probes.lookup(0, 0, 0)!, probes.lookup(30, 0, 0)!].map((h) => (h.texture as RenderTargetTexture).renderTarget);
      bound.length = 0;
      probes.capture(null);
      expect(sampled[0]).toBeTruthy();
      expect(sampled[0]).not.toBe(sampled[1]); // each probe keeps a map of its own
      const drawn = new Set(bound.filter((t) => !sampled.includes(t as never)));
      expect(drawn.size).toBe(1);
    });

    it("leaves out of a capture the meshes too small to cover a few pixels of a face, but not one holding the probe (ADR 0697 §2)", async () => {
      const box = (name: string, size: number, x: number) => {
        const m = CreateBox(name, { size }, scene);
        m.position.x = x;
        m.computeWorldMatrix(true);
        const drawn = { count: 0 };
        m.onBeforeRenderObservable.add(() => drawn.count++);
        return { m, drawn };
      };
      const near = box("near", 1, 5); // about 44 px across a 256 face
      const speck = box("speck", 0.01, 20); // a tenth of a pixel
      const around = box("around", 0.01, 0); // tiny, but the probe is inside it
      new FreeCamera("camera", BabylonVector3.Zero(), scene);
      probe([0, 0, 0], [50, 50, 50]);
      engine.step(1 / 60);
      probes.sync(World.require(), () => [near.m, speck.m, around.m], true);
      for (let frame = 0; frame < 3; frame++) {
        await copierCompiled(); // and the boxes' material, which the first capture starts compiling
        probes.capture(null);
      }
      expect(near.drawn.count).toBeGreaterThan(0);
      expect(around.drawn.count).toBeGreaterThan(0);
      expect(speck.drawn.count).toBe(0);
    });

    it("draws its faces in linear HDR (image processing off) without marking the scene's materials dirty", async () => {
      const mesh = CreateBox("box", {}, scene);
      const applied: boolean[] = [];
      mesh.onBeforeRenderObservable.add(() => applied.push(scene.imageProcessingConfiguration.applyByPostProcess));
      new FreeCamera("camera", BabylonVector3.Zero(), scene);
      probe([0, 0, 0], [10, 10, 10]);
      engine.step(1 / 60);
      probes.sync(World.require(), () => [mesh], true);
      await copierCompiled();
      // What marks every material using the scene's image processing dirty.
      const dirty = vi.spyOn(scene.imageProcessingConfiguration.onUpdateParameters, "notifyObservers");
      const before = scene.imageProcessingConfiguration.applyByPostProcess;
      probes.capture(null);
      expect(applied.length).toBeGreaterThan(0);
      expect(applied.every(Boolean)).toBe(true);
      expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(before);
      // Every material dirty twice a face made each capture recompute every mesh's defines in every pass.
      expect(dirty).not.toHaveBeenCalled();
      dirty.mockRestore();
    });

    it("captures onLoad probes again when the environment changes, only where it's asked to (the editor's scene view)", () => {
      const p = probe([0, 0, 0], [10, 10, 10]);
      let captures = 0;
      const bind = babylon.bindFramebuffer.bind(babylon);
      babylon.bindFramebuffer = (...args: Parameters<typeof bind>) => {
        captures++;
        return bind(...args);
      };
      const settle = () => {
        for (let i = 0; i < 6; i++) frame();
        captures = 0;
      };
      settle();
      scene.environmentTexture = new BaseTexture(scene);
      frame();
      expect(captures).toBe(0);
      probes.followEnvironment = true;
      frame();
      expect(captures).toBeGreaterThan(0);
      settle();
      frame();
      expect(captures).toBe(0); // once per change
      p.refresh = "baked"; // without a map it captures, and its own capture is kept
      frame();
      expect(captures).toBe(0);
    });

    it("keeps a bake's capture going while a mesh it draws is still compiling its shaders, and stops once it has (ADR 0697)", async () => {
      const mesh = CreateBox("box", {}, scene);
      const material = new StandardMaterial("compiling", scene);
      let compiled = false;
      material.isReadyForSubMesh = () => compiled;
      mesh.material = material;
      new FreeCamera("camera", BabylonVector3.Zero(), scene);
      const p = probe([0, 0, 0], [10, 10, 10]);
      let binds = 0;
      const bind = babylon.bindFramebuffer.bind(babylon);
      babylon.bindFramebuffer = (...args: Parameters<typeof bind>) => {
        binds++;
        return bind(...args);
      };
      const step = () => {
        engine.step(1 / 60);
        probes.sync(World.require(), () => [mesh], true);
        probes.capture(null);
      };
      await copierCompiled();
      for (let i = 0; i < 5; i++) step(); // the load's capture: done after its frames, compiled or not
      void probes.bake(p).catch(() => undefined);
      for (let i = 0; i < 10; i++) step();
      binds = 0;
      step();
      expect(binds).toBeGreaterThan(0); // still capturing, ten frames on
      compiled = true;
      for (let i = 0; i < 5; i++) step();
      binds = 0;
      step();
      expect(binds).toBe(0);
    });

    it("refuses to bake a disabled probe, and says when no frame captured it in time", async () => {
      const p = probe([0, 0, 0], [10, 10, 10]);
      frame();
      p.enabled = false;
      frame();
      await expect(probes.bake(p)).rejects.toThrow(/disabled/);
      p.enabled = true;
      frame();
      vi.useFakeTimers();
      try {
        const bake = expect(probes.bake(p)).rejects.toThrow(/didn't capture in time/);
        await vi.advanceTimersByTimeAsync(61_000); // its wait for a capture, which a frame must draw
        await bake;
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
