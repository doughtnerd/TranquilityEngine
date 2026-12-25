// ADR 0827, ADR 0829 (the proof's tasks P3 and P3b): with a switch of `Graphics.renderCore` on, the game's renderer
// keeps a row in the render core's memory for every renderer mesh, whether or not a view ever drew it, with the batch
// of every LOD level, and writes the rows that changed each frame through the log of written rows; with every switch
// off there is no host and the core is not started. A game renderer made by `BabylonRenderer.create`, its engine a
// NullEngine from the engine factory, on the committed module. Batches are thin, and listed per view, in a World that
// runs the visibility stage, which a World with an `LODGroup` does.
//
// What a frame wrote is read where a feed of the same scene reads it: a feed offered for the renderer's scene, which
// the host runs after the renderer's own; in `write` the frame's rows are written and `plan` has not emptied the log.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, LODGroup, MeshRenderer, SceneManager } from "../../myco";
import { _startWorldService } from "../core/worldServices";
import { memoryLodCache, setLodHost } from "../models/lod/cache";
import { generateLods } from "../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../scene/lod/types";
import { loadMeshes, type ModelMesh } from "../scene/models";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../render/visibility/service";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { coreFramePlannedAt, coreMeshRowsOf, coreViewRowsOf, offerCoreFeed } from "../render/babylon/coreFeeds";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MESH, PASS, PASS_KIND_CASTERS, PASS_KIND_VIEW, SUBMESH, VIEW, VIEW_INPUTS } from "../render/core/abi";
import type { CoreHost, PlanResult } from "../render/core/CoreHost";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});
// NullEngine can't decode the studio room's HDR: a room that never gets ready (the scene goes unlit, which is all here).
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs): a model the import pipeline gives levels. */
function bumpyObj(rows = 16, columns = 24): string {
  const lines = ["o Rock"];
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

const ROCK = "asset:models/rock.obj";

/** What a feed offered for a renderer's scene saw of the core's frames. */
interface Watch {
  /** The host that last ran the feed; null before any, and after it was told the host is gone. */
  host: CoreHost | null;
  /** How many frames of the core ran the feed. */
  frames: number;
  /** The drawable rows in the log when each frame's rows had been written. */
  logged: number[][];
  /** The last frame's summary, as the feed was given it. */
  summary: PlanResult | null;
  stop(): void;
}

describe("Graphics.renderCore: the renderer meshes in the render core's memory (ADR 0829)", () => {
  let engine: Engine;
  let renderers: BabylonRenderer[] = [];
  let renderer: BabylonRenderer;
  let mover: GameObject;
  let unseen: MeshRenderer;
  let rock: ModelMesh;
  let watches: Watch[] = [];

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    [rock] = await loadMeshes(ROCK);
  });
  afterEach(() => {
    Graphics.renderCore.extraction = false;
    Graphics.renderCore.cascades = false;
    for (const w of watches.splice(0)) w.stop();
    for (const r of renderers.splice(0)) r.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  const makeRenderer = async (): Promise<BabylonRenderer> => {
    const made = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
    renderers.push(made);
    return made;
  };

  /**
   * A camera at the origin looking along +Z; two cubes in an LOD group in front of it; and a rock in a group of three
   * levels behind it, which no view ever sees. The visibility stage runs.
   */
  const scene = async (): Promise<VisibilityService> => {
    GameObject.create("eye").addBehavior(Camera, { projection: "perspective" });
    const group = GameObject.create("group");
    group.transform!.position.set(0, 0, 8);
    group.addComponent(LODGroup);
    const still = GameObject.create("still", { parent: group });
    still.transform!.position.set(-2, 0, 0);
    still.addComponent(MeshRenderer, { mesh: "builtin:cube" });
    mover = GameObject.create("mover", { parent: group });
    mover.transform!.position.set(2, 0, 0);
    mover.addComponent(MeshRenderer, { mesh: "builtin:cube" });
    const behind = GameObject.create("behind");
    behind.transform!.position.set(0, 0, -50);
    const levels = behind.addComponent(LODGroup);
    levels.levels = [0.5, 0.2, 0.05];
    levels.size = 1;
    unseen = GameObject.create("unseen", { parent: behind }).addBehavior(MeshRenderer, { mesh: ROCK });
    return (await _startWorldService(World.require(), VISIBILITY_SERVICE_ID)) as VisibilityService;
  };

  const frame = (of: BabylonRenderer = renderer) => {
    engine.step(1 / 60);
    of.sync(World.require());
    of.render(World.require());
  };

  /** Watches the core's frames of `of`'s scene from now on, as a feed of that scene. */
  const watch = (of: BabylonRenderer = renderer): Watch => {
    const seen: Watch = { host: null, frames: 0, logged: [], summary: null, stop: () => undefined };
    seen.stop = offerCoreFeed(of.scene, {
      part: null,
      prepare(host) {
        seen.host = host;
        seen.frames++;
      },
      write(host) {
        const log = host.memory.log(DRAWABLE.id);
        seen.logged.push([...log.subarray(1, 1 + log[0]!)]);
      },
      apply(_host, summary) {
        seen.summary = summary;
      },
      detach() {
        seen.host = null;
      },
    });
    watches.push(seen);
    return seen;
  };

  /** The live drawable rows a renderer's node owns. */
  const rowsOf = (host: CoreHost, node: GameObject): number[] => {
    const d = host.table(DRAWABLE);
    const out: number[] = [];
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === node.entity && d.flags[row]! & DRAWABLE_FLAGS.LIVE) out.push(row);
    return out;
  };

  it("with every switch off there is no host and nothing of the core is loaded, whatever is drawn", async () => {
    renderer = await makeRenderer();
    const seen = watch();
    await scene();
    frame();
    frame();
    expect(seen.frames).toBe(0);
    expect(coreMeshRowsOf(renderer.scene)).toBeNull();
    expect(coreViewRowsOf(renderer.scene)).toBeNull();
    expect(Graphics.frameStats.drawListsMs).toBeGreaterThanOrEqual(0);
  });

  it("keeps a row for every renderer mesh, one no view ever saw too, with the batch of every level; and the frame's view, inputs and passes", async () => {
    Graphics.renderCore.extraction = true;
    renderer = await makeRenderer();
    const seen = watch();
    const service = await scene();
    frame();
    frame();
    const host = seen.host!;
    expect(host !== null).toBe(true);
    const rows = coreMeshRowsOf(renderer.scene)!, views = coreViewRowsOf(renderer.scene)!;

    // a row a renderer mesh: three renderers of one mesh each
    const live = host.diagnostics().rowsLive;
    expect(live[DRAWABLE.id]).toBe(3);
    expect(live[BATCH.id]).toBeGreaterThanOrEqual(1 + rock.lods!.levels.length);
    expect(live[MESH.id]).toBeGreaterThanOrEqual(1 + rock.lods!.levels.length);
    expect(live[SUBMESH.id]).toBeGreaterThanOrEqual(live[MESH.id]!);
    expect(live[MATERIAL.id]).toBeGreaterThanOrEqual(1);

    // the rock behind the camera: the main view's result hides it, and it was never drawn
    const slot = service.slotOf(unseen);
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(service.main!.hidden[slot]).not.toBe(0);
    const [row] = rowsOf(host, unseen.node);
    const d = host.table(DRAWABLE);
    expect(d.flags[row!]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.PER_OBJECT)).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
    expect(d.visSlot[row!]).toBe(slot);
    expect(d.world[row! * 16 + 14]).toBe(-50);
    const count = rock.lods!.levels.length;
    expect(count).toBeGreaterThanOrEqual(3);
    const levels = [...d.levelBatch.subarray(row! * 8, row! * 8 + 8)];
    for (let k = 0; k < 8; k++) {
      const at = Math.min(k, count - 1);
      expect(levels[k], `level ${k}`).not.toBe(0);
      expect(levels[k]).toBe(levels[at]);
      expect(rows.batchKey(levels[k]!)!.src === (at === 0 ? rock : rock.lods!.levels[at]!.mesh), `level ${k}'s mesh`).toBe(true);
    }
    expect(new Set(levels.slice(0, count)).size).toBe(count);
    expect([...d.casterBatch.subarray(row! * 8, row! * 8 + 8)]).toEqual(levels);
    expect(d.mesh[row!]).toBe(rows.meshRow(rock));

    // the frame's view and passes: the camera's view, its pass and the casters'
    expect([seen.summary!.viewCount, seen.summary!.passCount, seen.summary!.refused]).toEqual([1, 2, false]);
    const main = service.main!;
    expect(views.viewRowOf(main.view.key)).toBe(0);
    expect([...host.table(VIEW).planes.subarray(0, 24)]).toEqual([...main.view.planes]);
    const p = host.table(PASS);
    expect([p.kind[0], p.kind[1], p.view[0], p.view[1]]).toEqual([PASS_KIND_VIEW, PASS_KIND_CASTERS, 0, 0]);
    expect(views.passRowOf(main.view.key)).toBe(0);
    const n = service.slots;
    expect([...host.table(VIEW_INPUTS).levels.subarray(0, n)]).toEqual([...main.levels.subarray(0, n)]);
    expect([...host.table(VIEW_INPUTS).hidden.subarray(0, n)]).toEqual([...main.hidden.subarray(0, n)]);
    expect([...host.table(VIEW_INPUTS).casterLevels.subarray(0, n)]).toEqual([...main.casterLevels.subarray(0, n)]);

    expect(host.diagnostics().staleWrites).toBe(0);
    expect(host.diagnostics().logOverflows).toBe(0);
    expect(host.diagnostics().createRefused).toBe(0);
  });

  it("writes a frame's moved renderers through the log, the still ones not at all", async () => {
    Graphics.renderCore.extraction = true;
    renderer = await makeRenderer();
    const seen = watch();
    await scene();
    frame();
    frame();
    const host = seen.host!;
    const movers = rowsOf(host, mover);
    expect(movers.length).toBe(1);
    const x = (row: number) => host.table(DRAWABLE).world[row * 16 + 12]!;
    const prevX = (row: number) => host.table(DRAWABLE).prevWorld[row * 16 + 12]!;
    expect(x(movers[0]!)).toBe(2);

    // a frame in which nothing moves writes no row
    seen.logged.length = 0;
    frame();
    expect(seen.logged[0]).toEqual([]);

    // a node moves: its row is in that frame's log, and no other
    mover.transform!.position.set(3, 0, 0);
    frame();
    expect(seen.logged[1]).toEqual(movers);
    expect(x(movers[0]!)).toBe(3);
    expect(prevX(movers[0]!)).toBe(2); // the frame before's matrix, kept by the core

    // and the frame after, nothing again; the core has caught prev_world up
    frame();
    expect(seen.logged[2]).toEqual([]);
    expect(prevX(movers[0]!)).toBe(3);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it("frees a destroyed renderer's rows, and drops the host when the switch goes off", async () => {
    Graphics.renderCore.extraction = true;
    renderer = await makeRenderer();
    const seen = watch();
    await scene();
    frame();
    frame();
    const host = seen.host!;
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(3);
    const gone = mover.getComponent(MeshRenderer)!;
    GameObject.destroy(mover);
    renderer.release(gone); // as the engine tells its renderer of a destroyed component
    frame();
    frame(); // the core frees a row at the `plan` after it was given back
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);
    expect(rowsOf(host, mover)).toEqual([]);

    Graphics.renderCore.extraction = false;
    const ran = seen.frames;
    frame();
    frame();
    expect(seen.host).toBeNull(); // the feeds were told the host is gone
    expect(seen.frames).toBe(ran);

    // on again: a new host, which starts from the renderers there are
    Graphics.renderCore.extraction = true;
    await vi.waitFor(() => {
      frame();
      expect(seen.host !== null).toBe(true);
    });
    frame();
    expect(seen.host === host).toBe(false); // by identity: a disposed host's views are detached, and not for comparing
    expect(seen.host!.diagnostics().rowsLive[DRAWABLE.id]).toBe(2);
    expect(rowsOf(seen.host!, unseen.node).length).toBe(1);
  });

  it("gives the core to a second renderer when the one that has it is disposed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Graphics.renderCore.extraction = true;
    renderer = await makeRenderer();
    const first = watch();
    const other = await makeRenderer();
    const second = watch(other);
    await scene();
    frame();
    frame(other);
    frame(other);
    expect(first.host !== null).toBe(true);
    expect(second.frames).toBe(0); // the page's one core is the first renderer's
    expect(warn.mock.calls.filter(([message]) => String(message).includes("another renderer of this page has the render core")).length).toBe(1);

    renderer.dispose();
    expect(first.host).toBeNull();
    await vi.waitFor(() => {
      frame(other);
      expect(second.host !== null).toBe(true);
    });
    frame(other);
    expect(second.host!.diagnostics().rowsLive[DRAWABLE.id]).toBe(3);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("could not start")).length).toBe(0);
  });

  // `cascades` asks a renderer to draw the cascades on the core's device, and whether its engine draws on that device
  // was decided when the engine was made (ADR 0829). One made with the switch off can't, so the switch alone gives it no
  // use for the page's one core: it leaves it to the World that can (the editor's scene view, beside a game made with
  // the switch on).
  it("takes no core for the cascades switch alone when its engine doesn't draw on the core's device, and takes it for a switch it can serve", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderer = await makeRenderer(); // a NullEngine: no device shared with the core
    const seen = watch();
    await scene();
    Graphics.renderCore.cascades = true;
    for (let i = 0; i < 30; i++) {
      frame();
      await new Promise((resolve) => setTimeout(resolve, 10)); // a host, if one were asked for, would be made by now
    }
    expect(seen.host).toBeNull();
    expect(seen.frames).toBe(0);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("render core"))).toEqual([]);

    Graphics.renderCore.extraction = true;
    await vi.waitFor(() => {
      frame();
      expect(seen.host !== null).toBe(true);
    });
    warn.mockRestore();
  });

  // The host's first frame makes and writes every row, and is run by the renderer after the feature listed the frame
  // itself: the batch feed learns of the host in that frame, and a frame the core lists first gives its moving
  // instances no motion (it planned no frame before), where the feature's lists give them theirs. From the next frame
  // the core lists every frame, and a scene that does not change writes no row.
  it("makes and writes thousands of renderers' rows once, in the host's first frame, and lists from the core from the next; a second host after the switch went off does the same", async () => {
    const field = GameObject.create("field");
    const N = 3000;
    for (let i = 0; i < N; i++) {
      const cube = GameObject.create(`cube${i}`, { parent: field });
      cube.transform!.position.set((i % 60) * 2 - 60, 0, 20 + Math.floor(i / 60) * 2);
      cube.addComponent(MeshRenderer, { mesh: "builtin:cube" });
    }
    await scene();
    const rows = N + 3;
    renderer = await makeRenderer();
    frame(); // the renderers are synced and drawn once with every switch off
    /** Per core frame: the drawable rows its feeds wrote, and whether the mesh feature ran it to draw from its lists. */
    const frames: { written: number; listed: boolean }[] = [];
    const stop = offerCoreFeed(renderer.scene, {
      part: null,
      prepare() {},
      write(host) {
        frames.push({ written: host.memory.log(DRAWABLE.id)[0]!, listed: false });
      },
      apply(_host, summary) {
        // the mesh feature ran this frame itself (`listInCore`): the frame's lists are drawn from the core's
        frames[frames.length - 1]!.listed = coreFramePlannedAt(renderer.scene) === summary.frame;
      },
      detach() {},
    });
    watches.push({ host: null, frames: 0, logged: [], summary: null, stop });

    for (let host = 0; host < 2; host++) {
      Graphics.renderCore.extraction = true;
      frames.length = 0;
      // the switch's first frame asks for the host, which is made between frames
      await vi.waitFor(() => {
        frame();
        expect(frames.length).toBeGreaterThan(0);
      });
      for (let i = 0; i < 4; i++) frame();
      expect(frames, `host ${host + 1}: every row written once in its first frame; the core's lists from the next, and nothing written after`).toEqual([
        { written: rows, listed: false },
        ...Array.from({ length: 4 }, () => ({ written: 0, listed: true })),
      ]);
      // every switch off: the host goes, and the feature lists its frames itself
      Graphics.renderCore.extraction = false;
      frame();
      frame();
    }
  });

  it("counts the core's frame in the draw lists' time while a switch is on, and nothing of it when off", async () => {
    renderer = await makeRenderer();
    const seen = watch();
    await scene();
    // the product's own clock, stepped 1 ms a read, so a timed stretch is exactly the reads inside it
    let reads = 0;
    vi.spyOn(performance, "now").mockImplementation(() => ++reads);
    const stats = Graphics.frameStats;
    const steady = (): number => {
      for (let i = 0; i < 4; i++) renderer.render(World.require());
      const value = stats.drawListsMs;
      renderer.render(World.require());
      expect(stats.drawListsMs).toBe(value);
      return value;
    };
    const off = steady();
    expect(off).toBeGreaterThan(0);

    Graphics.renderCore.extraction = true;
    await vi.waitFor(() => {
      renderer.render(World.require());
      expect(seen.host !== null).toBe(true);
    });
    const on = steady();
    expect(on).toBeGreaterThan(off); // the feeds' writes, `frame_begin` and `plan` are inside it
    expect(on).toBeLessThanOrEqual(stats.prepareMs + stats.passesMs);

    Graphics.renderCore.extraction = false;
    renderer.render(World.require());
    expect(steady()).toBe(off);
  });
});
