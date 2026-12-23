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
