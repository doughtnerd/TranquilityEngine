// The tech demo's M7b stations (docs/design/techdemo/plan.md §2.2 rows 9 and 12): the lighthouse on the north headland
// (a physical lens with transmission and iridescence turning with two volumetric spot beams, a fog volume at the cliff,
// wind particles, camera shake in the wind) and the harbour master's office (a world-space board that changes the link
// of a regatta raced in a server World and watched through a client World over loopback). Their prefabs and data carry
// what the plan lists, and headless, through the public API: the three Worlds boot, the server's boats sail, the client
// sees them within its latency (predicting the one it owns), the board's latency toggle reconnects the client with the
// slower link, the lens and its beams turn, and the wind takes the camera.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Camera, CameraShake, Engine, Fog, GameObject, Graphics, Input, Light, SceneManager, UIText, UIView } from "../../myco";
import { serveSampleUI } from "./sampleUI";
import { TourGame } from "../../../samples/techdemo/scripts/behaviors/TourGame";
import { readProject } from "../../node/projectFolder";
import { settingsIssues } from "../core/settings";
import { assertValidBootstrap } from "../core/bootstrap";
import { parseMaterial } from "../scene/material";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import { parseStringTable } from "../localisation/strings/format";
import { parseTranslation } from "../localisation/strings/translation";
import { MIRROR_STRIDE, REGATTA_MARKS, regattaMirror } from "../../../samples/techdemo/scripts/systems/regatta";
import { HarbourBoard, REGATTA_LINKS } from "../../../samples/techdemo/scripts/behaviors/HarbourBoard";
import { LighthouseLens } from "../../../samples/techdemo/scripts/behaviors/LighthouseLens";
import { RegattaView } from "../../../samples/techdemo/scripts/behaviors/RegattaView";
import { WindZone } from "../../../samples/techdemo/scripts/behaviors/WindZone";
import { IndoorFog } from "../../../samples/techdemo/scripts/behaviors/IndoorFog";
// The rest of the scene's behaviors, so it loads as in a build.
import "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";
import "../../../samples/techdemo/scripts/behaviors/PathSailer";
import "../../../samples/techdemo/scripts/behaviors/Glide";
import "../../../samples/techdemo/scripts/behaviors/CargoYard";
import "../../../samples/techdemo/scripts/behaviors/KnockSensor";
import "../../../samples/techdemo/scripts/behaviors/RopeLine";
import "../../../samples/techdemo/scripts/behaviors/Townsfolk";
import "../../../samples/techdemo/scripts/behaviors/Barker";
import "../../../samples/techdemo/scripts/behaviors/Flicker";

// Every script the sample's scene names registers here (each milestone adds some).
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(join(SAMPLE, path), "utf8"));

type Comp = { type: string; data?: Record<string, unknown> };
type Node = { id: string; name?: string; parent?: string; components?: Comp[] };
/** A prefab's or scene's components by type, over all its nodes. */
function componentsOf(path: string): Map<string, Record<string, unknown>[]> {
  const out = new Map<string, Record<string, unknown>[]>();
  for (const node of json(path).nodes as Node[]) for (const c of node.components ?? []) out.set(c.type, [...(out.get(c.type) ?? []), c.data ?? {}]);
  return out;
}
const one = (path: string, type: string) => componentsOf(path).get(type) ?? [];

// Headless, the regatta's loopback link and the Worlds' clocks run on one virtual clock that each step advances.
let clock = 0;
const DT = 1 / 60;
const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  Input.inject.releaseAll();
  vi.restoreAllMocks();
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function start(): Promise<Engine> {
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const project = await readProject(SAMPLE);
  Assets.clearSources();
  Assets.addSource(project.assets);
  serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  await SceneManager.load("scenes/main.scene.json");
  return engine;
}
async function step(engine: Engine, frames: number): Promise<void> {
  for (let i = 0; i < frames; i++) {
    clock += DT * 1000;
    engine.step(DT);
    if (i % 10 === 0) await settle(); // let loads (the regatta scene in its Worlds) finish
  }
}
const lane = (buf: Float64Array, l: number) => ({ x: buf[l * MIRROR_STRIDE]!, z: buf[l * MIRROR_STRIDE + 1]! });

describe("tech demo stations 9 and 12 (M7b)", () => {
  it("gives the lighthouse a physical lens with transmission and iridescence, turning volumetric spot beams, cliff fog, wind particles and a wind zone", () => {
    const prefab = "prefabs/lighthouse/lighthouse.prefab.json";
    const beams = one(prefab, "engine.Light").filter((l) => l.type === "spot");
    expect(beams.length).toBe(2);
    for (const b of beams) {
      expect(b.volumetricIntensity as number).toBeGreaterThan(0);
      expect(b.castShadows).toBe(true);
      expect(b.shadowQuality).toBe("pcss");
    }
    // The beams are children of the turning carriage, so they sweep with the lens.
    const nodes = json(prefab).nodes as Node[];
    const carriage = nodes.find((n) => n.components?.some((c) => c.type === "techdemo.LighthouseLens"))!;
    expect(carriage).toBeDefined();
    const under = (n: Node): boolean => n.parent === carriage.id || (!!n.parent && under(nodes.find((m) => m.id === n.parent)!));
    for (const n of nodes.filter((n) => n.components?.some((c) => c.type === "engine.Light" && c.data?.type === "spot"))) expect(under(n), n.id).toBe(true);

    const lens = parseMaterial(json("materials/lh_lens.material.json"));
    expect(lens.problems).toEqual([]);
    expect(lens.settings.shader).toBe("physical");
    expect(lens.settings.transmission).toBeGreaterThan(0.5);
    expect(lens.settings.iridescence).toBeGreaterThan(0);
    for (const m of new Set(one(prefab, "engine.MeshRenderer").map((r) => (r.material as string).replace(/^asset:/, "")))) expect(parseMaterial(json(m)).problems, m).toEqual([]);

    expect(one(prefab, "engine.FogVolume").length).toBe(1);
    const wind = one(prefab, "engine.ParticleSystem");
    expect(wind.length).toBe(1);
    const graph = wind[0]!.effect as string;
    expect(parseParticleGraph(json(graph.replace(/^asset:/, ""))).problems).toEqual([]);
    expect(one(prefab, "techdemo.WindZone").length).toBe(1);
  });

  it("gives the office a world-space board with its input context, and the regatta replicated boats in a group and a far mark with interest", () => {
    const office = "prefabs/office/office.prefab.json";
    const [ui] = one(office, "engine.UIView");
    expect(ui).toMatchObject({ component: "asset:ui/HarbourBoard.svelte", mode: "world" });
    expect(one(office, "techdemo.HarbourBoard").length).toBe(1);
    const [context] = one(office, "engine.InputContext");
    const input = json((context!.context as string).replace(/^asset:/, ""));
    expect(new Set(input.mappings.map((m: { action: string }) => m.action))).toEqual(new Set(["toggleLatency", "toggleLoss", "rebindLatency"]));
    for (const m of new Set(one(office, "engine.MeshRenderer").map((r) => (r.material as string).replace(/^asset:/, "")))) expect(parseMaterial(json(m)).problems, m).toEqual([]);

    const regatta = json("scenes/regatta.scene.json").nodes as Node[];
    const data = (n: Node, type: string) => n.components?.find((c) => c.type === type)?.data;
    const boats = regatta.filter((n) => data(n, "techdemo.RegattaBoat"));
    expect(boats.map((b) => [data(b, "techdemo.RegattaBoat")!.lane, data(b, "net.Replicated")!.mode, data(b, "net.Replicated")!.group])).toEqual([
      [0, "predicted", "regatta"],
      [1, "interpolated", "regatta"],
    ]);
    const marks = regatta.filter((n) => data(n, "techdemo.RegattaMark"));
    expect(marks.map((m) => (data(m, "engine.Transform")!.position as number[]).filter((_, i) => i !== 1))).toEqual(REGATTA_MARKS.map((m) => [...m]));
    expect(data(marks.at(-1)!, "net.Replicated")!.relevantDistance as number).toBeGreaterThan(0);
  });

  it("declares Main, RegattaServer and RegattaClient, the board's client templates and their links, and translates both stations' strings", () => {
    const project = json("project.json");
    expect(settingsIssues(project).problems).toEqual([]);
    expect(() => assertValidBootstrap(project.bootstrap)).not.toThrow();
    expect(project.bootstrap.worlds.map((w: { name: string }) => w.name)).toEqual(["Main", "RegattaServer", "RegattaClient"]);
    expect(project.input.actionSets).toContain("input/office.actions.json");
    for (const link of Object.values(REGATTA_LINKS)) {
      expect(project.bootstrap.templates[link.world], link.world).toBeDefined();
      const declared = project.bootstrap.links.find((l: { from: string }) => l.from === link.world);
      expect(declared, link.world).toMatchObject({ to: "RegattaServer", transport: "loopback", options: { latencyMs: link.latencyMs, jitterMs: link.jitterMs, loss: link.loss } });
    }
    for (const stem of ["lighthouse", "office"]) {
      const { table, problems } = parseStringTable(json(`strings/${stem}.strings.json`), stem);
      expect(problems).toEqual([]);
      expect(table.strings.every((e) => e.key.startsWith(`${stem}.`))).toBe(true);
      for (const code of ["fr", "de"]) {
        const { translation, problems: tp } = parseTranslation(json(`strings/${stem}.${code}.strings.json`), code);
        expect(tp).toEqual([]);
        expect(table.strings.filter((e) => !translation.strings[e.key]?.text).map((e) => e.key)).toEqual([]);
      }
    }
  });

  it("races the regatta in the server World and shows it through the client World within its latency; the board's toggle reconnects with 220 ms", async () => {
    const engine = await start();
    expect(Engine.findWorld("Main")).not.toBeNull();
    expect(Engine.findWorld("RegattaServer")?.tags).toContain("server");
    expect(Engine.findWorld("RegattaClient")?.tags).toContain("client");
    await step(engine, 30);
    const from = lane(regattaMirror.server, 0);
    await step(engine, 240); // 4 s
    const to = lane(regattaMirror.server, 0);
    expect(Math.hypot(to.x - from.x, to.z - from.z)).toBeGreaterThan(8); // about 4 m/s
    expect(regattaMirror.connected).toBe(1);
    expect([...regattaMirror.clientSeen]).toEqual([1, 1]);
    expect(regattaMirror.predicted[0]).toBe(1); // the client owns the blue boat and predicts it
    expect(regattaMirror.predicted[1]).toBe(0); // the red boat is interpolated
    // Within the latency (20 ms each way) plus the interpolation buffer, at ~4.5 m/s.
    for (const l of [0, 1]) {
      const s = lane(regattaMirror.server, l), c = lane(regattaMirror.client, l);
      expect(Math.hypot(s.x - c.x, s.z - c.z), `lane ${l}`).toBeLessThan(3);
    }
    // The bay's display boats follow the client World.
    const blue = GameObject.findObjectOfType(RegattaView)!.blueBoat!;
    await step(engine, 2);
    expect(Math.hypot(blue.transform!.position.x - regattaMirror.client[0]!, blue.transform!.position.z - regattaMirror.client[1]!)).toBeLessThan(1);
    const calmRtt = regattaMirror.rtt;
    expect(calmRtt).toBeLessThan(150);

    const board = GameObject.findObjectOfType(HarbourBoard)!;
    // The board (a world-space Svelte view) says what the link is, in English by default.
    const ui = board.node.getComponent(UIView)!;
    expect(ui.mode).toBe("world");
    await ui.ready;
    await step(engine, 20);
    const text = (q: string) => ui.query(q)!.as(UIText).text;
    expect(text("#title")).toBe("Harbour Master · Regatta");
    expect(text("#board .row .setting")).toBe("Latency: 20 ms (± 0 ms)");
    const switching = board.toggleLatency();
    await step(engine, 5);
    await switching;
    expect(board.link).toBe("lag");
    expect(Engine.findWorld("RegattaClient")).toBeNull();
    expect(Engine.findWorld(REGATTA_LINKS.lag.world)?.tags).toContain("client");
    await step(engine, 300); // 5 s: connect, be handed the blue boat, measure the round trip
    expect(regattaMirror.connected).toBe(1);
    expect([...regattaMirror.clientSeen]).toEqual([1, 1]);
    expect(regattaMirror.predicted[0]).toBe(1);
    expect(regattaMirror.rtt).toBeGreaterThan(350); // 2 × 220 ms, ± jitter
    expect(text("#board .row .setting")).toBe("Latency: 220 ms (± 30 ms)");
    // The interpolated red boat now trails the server by the latency and the buffer: further behind than before.
    const s = lane(regattaMirror.server, 1), c = lane(regattaMirror.client, 1);
    expect(Math.hypot(s.x - c.x, s.z - c.z)).toBeGreaterThan(0.5);
  }, 120_000);

  it("turns the lens and its beams, and the wind on the headland takes the camera", async () => {
    const engine = await start();
    await step(engine, 5);
    const lens = GameObject.findObjectOfType(LighthouseLens)!;
    const turnsWith = (node: GameObject | null): boolean => !!node && (node === lens.node || turnsWith(node.parent));
    const beam = GameObject.findObjectsOfType(Light).find((l) => l.type === "spot" && l.volumetricIntensity > 0 && turnsWith(l.node))!;
    expect(beam).toBeDefined();
    const a0 = lens.angle, q0 = beam.node.transform!.worldRotation.clone();
    await step(engine, 60); // 1 s of a 12 s turn: 30°
    expect(lens.angle - a0).toBeCloseTo(30, 0);
    const q1 = beam.node.transform!.worldRotation;
    expect(Math.abs(q0.x * q1.x + q0.y * q1.y + q0.z * q1.z + q0.w * q1.w)).toBeLessThan(0.995);

    GameObject.findObjectOfType(TourGame)!.explore(); // skip the title (M7a): the free camera draws
    await step(engine, 1);
    const camera = Camera.main!;
    const shake = camera.node.getComponent(CameraShake)!;
    expect(shake.noise).toBe("none");
    const zone = GameObject.findObjectOfType(WindZone)!.transform.worldPosition;
    camera.node.transform!.position.set(zone.x + 10, zone.y + 6, zone.z);
    await step(engine, 120);
    expect(shake.noise).toBe("handheld");
    expect(shake.amplitudeGain).toBeGreaterThan(0.3);
    camera.node.transform!.position.set(zone.x + 200, zone.y, zone.z);
    await step(engine, 120);
    expect(shake.noise).toBe("none");

    // Where the fog is analytic (Low: no volumetric fog), the tavern keeps the outdoor fog out while the camera is inside
    // it, and gives it back outside. Where it's volumetric, the walls shadow it and the fog stays (ADR 0812).
    const fog = GameObject.findObjectOfType(Fog)!;
    expect(fog.volumetric).toBe(true);
    const outdoor = [fog.density, fog.heightFogDensity];
    const room = GameObject.findObjectOfType(IndoorFog)!.transform.worldPosition;
    const quality = Graphics.quality;
    Graphics.quality = "Low";
    camera.node.transform!.position.set(room.x, room.y, room.z);
    await step(engine, 2);
    expect(fog.density).toBeCloseTo(outdoor[0]! * 0.05, 6);
    expect(fog.heightFogDensity).toBeCloseTo(outdoor[1]! * 0.05, 6);
    Graphics.quality = "High";
    await step(engine, 2);
    expect([fog.density, fog.heightFogDensity]).toEqual(outdoor);
    // The zone sets the Fogs when its thinning changes, and looks again every half second while the camera is inside:
    // a Fog that turns analytic then is thinned at the next look.
    fog.volumetric = false;
    await step(engine, 40);
    expect(fog.density).toBeCloseTo(outdoor[0]! * 0.05, 6);
    fog.volumetric = true;
    await step(engine, 40);
    expect([fog.density, fog.heightFogDensity]).toEqual(outdoor);
    Graphics.quality = "Low";
    await step(engine, 2);
    camera.node.transform!.position.set(room.x + 40, room.y, room.z);
    await step(engine, 2);
    expect([fog.density, fog.heightFogDensity]).toEqual(outdoor);
    Graphics.quality = quality;
  }, 120_000);
});
