// ADR 0827, ADR 0829 (the proof's task P3): with `Graphics.renderCore.extraction` on, the game's renderer keeps a row
// in the render core's memory for every mesh drawable and writes the rows that changed each frame through the log of
// written rows; with every switch off there is no host and the core is not started. A game renderer made by
// `BabylonRenderer.create`, its engine a NullEngine from the engine factory, on the committed module. Drawables are
// thin, and listed per view, in a World that runs the visibility stage, which a World with an `LODGroup` does.
//
// What a frame wrote is read where a feed of the same scene reads it: in `write`, after the renderer's own rows and
// before `plan` empties the log.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, LODGroup, MeshRenderer, SceneManager } from "../../myco";
import { _startWorldService } from "../core/worldServices";
import { VISIBILITY_SERVICE_ID } from "../render/visibility/service";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MESH, SUBMESH } from "../render/core/abi";
import { CoreHost } from "../render/core/CoreHost";
import { offerFeed } from "../render/core/feeds";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});
// NullEngine can't decode the studio room's HDR: a room that never gets ready (the scene goes unlit, which is all here).
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));

describe("Graphics.renderCore.extraction: the mesh drawables in the render core's memory (ADR 0829)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  let mover: GameObject;
  /** The drawable rows in the log when each frame's rows had been written. */
  let logged: number[][] = [];
  let stopReading = (): void => undefined;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    logged = [];
  });
  afterEach(() => {
    Graphics.renderCore.extraction = false;
    stopReading();
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
    vi.restoreAllMocks();
  });

  /** A camera and two cubes in an LOD group, with the visibility stage running. */
  const scene = async () => {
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
    await _startWorldService(World.require(), VISIBILITY_SERVICE_ID);
  };

  const frame = () => {
    engine.step(1 / 60);
    renderer.sync(World.require());
    renderer.render(World.require());
  };

  /** Reads the log of each frame from now on, as a feed of the renderer's scene. */
  const readLogs = () => {
    stopReading = offerFeed(renderer.scene, {
      part: null,
      prepare() {},
      write(host) {
        const log = host.memory.log(DRAWABLE.id);
        logged.push([...log.subarray(1, 1 + log[0]!)]);
      },
      apply() {},
      detach() {},
    });
  };

  /** The x of a drawable row's world matrix, and of the frame before's. */
  const x = (row: number) => CoreHost.current!.memory.views(DRAWABLE).world[row * 16 + 12]!;
  const prevX = (row: number) => CoreHost.current!.memory.views(DRAWABLE).prevWorld[row * 16 + 12]!;

  it("with the switch off there is no host, whatever is drawn", async () => {
    renderer = await BabylonRenderer.create({} as HTMLCanvasElement, World.require().settings);
    await scene();
    frame();
    frame();
    expect(CoreHost.current === null).toBe(true);
  });

  it("keeps a live row for every mesh drawable, and writes a frame's moved drawables through the log, the still ones not at all", async () => {
    Graphics.renderCore.extraction = true;
    renderer = await BabylonRenderer.create({} as HTMLCanvasElement, World.require().settings);
    const host = CoreHost.current!;
    expect(host !== null).toBe(true);
    expect(host.owner === renderer.scene).toBe(true);
    readLogs();
    await scene();

    // the first frame: every drawable is new, so every row is written
    frame();
    const made = logged[0]!;
    expect(made.length).toBeGreaterThanOrEqual(2);
    let live = host.diagnostics().rowsLive;
    const drawables = live[DRAWABLE.id]!;
    expect(drawables).toBe(made.length);
    expect(live[BATCH.id]).toBeGreaterThanOrEqual(1);
    expect(live[MESH.id]).toBeGreaterThanOrEqual(1);
    expect(live[SUBMESH.id]).toBeGreaterThanOrEqual(1);
    expect(live[MATERIAL.id]).toBeGreaterThanOrEqual(1);
    // what a row says: live, at its node's place, in a batch at one level
    const d = host.memory.views(DRAWABLE);
    for (const row of made) {
      expect(d.flags[row]! & DRAWABLE_FLAGS.LIVE).toBe(DRAWABLE_FLAGS.LIVE);
      expect([-2, 2]).toContain(x(row));
      expect(d.world[row * 16 + 14]).toBe(8);
      expect([...d.levelBatch.subarray(row * 8, row * 8 + 8)].filter((batch) => batch !== 0).length).toBe(1);
    }
    const movers = made.filter((row) => x(row) === 2);
    const stills = made.filter((row) => x(row) === -2);
    expect(movers.length).toBeGreaterThanOrEqual(1);
    expect(stills.length).toBeGreaterThanOrEqual(1);

    // a frame in which nothing moves writes no row
    frame();
    expect(logged[1]).toEqual([]);

    // a node moves: its rows are in that frame's log, and no other
    mover.transform!.position.set(3, 0, 0);
    frame();
    expect([...logged[2]!].sort()).toEqual([...movers].sort());
    for (const row of movers) {
      expect(x(row)).toBe(3);
      expect(prevX(row)).toBe(2); // the frame before's matrix, kept by the core
    }
    for (const row of stills) expect(x(row)).toBe(-2);

    // and the frame after, nothing again; the core has caught prev_world up
    frame();
    expect(logged[3]).toEqual([]);
    for (const row of movers) expect(prevX(row)).toBe(3);

    live = host.diagnostics().rowsLive;
    expect(live[DRAWABLE.id]).toBe(drawables);
    expect(host.diagnostics().staleWrites).toBe(0);
    expect(host.diagnostics().logOverflows).toBe(0);
    expect(host.createRefused).toBe(0);
  });

  it("frees a destroyed renderer's rows, and drops the host when the switch goes off", async () => {
    Graphics.renderCore.extraction = true;
    renderer = await BabylonRenderer.create({} as HTMLCanvasElement, World.require().settings);
    const host = CoreHost.current!;
    await scene();
    frame();
    const before = host.diagnostics().rowsLive[DRAWABLE.id]!;
    GameObject.destroy(mover);
    // the renderer gives a removed renderer's drawables back some frames later, and the core frees a row at `plan`
    for (let i = 0; i < 30 && host.diagnostics().rowsLive[DRAWABLE.id]! === before; i++) frame();
    const after = host.diagnostics().rowsLive[DRAWABLE.id]!;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(1);

    Graphics.renderCore.extraction = false;
    frame();
    expect(CoreHost.current === null).toBe(true);

    // on again: a new host, which starts from the drawables there are
    Graphics.renderCore.extraction = true;
    await vi.waitFor(() => {
      frame();
      expect(CoreHost.current !== null).toBe(true);
    });
    frame();
    expect(CoreHost.current === host).toBe(false); // by identity: a disposed host's views are detached, and not for comparing
    expect(CoreHost.current!.diagnostics().rowsLive[DRAWABLE.id]).toBe(after);
  });
});
