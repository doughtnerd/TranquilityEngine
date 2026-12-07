// The tech demo's UI, music and cinematics (milestone M7a; docs/design/techdemo/plan.md §1.11, §1.12, §2.2 stations 0
// and 13, §2.3), headless through the public API: the Svelte screens register and mount from the scene, every string
// key the screens and scripts use exists in English, French and German, the timelines, the music playlist, the mixer's
// ducking and the input assets parse with no problems and name nodes and files that exist, the game goes from the
// loading screen to the title, the fly-through plays to its end and hands over to the finale, whose cue opens the
// credits, the StationSystem switches heavy parts and the caption by distance, and the settings are saved.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Input, SceneManager, Storage, Time, TimelineDirector, UIScreens, UIView } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { parseTimeline } from "../animation/timeline";
import { parsePlaylist } from "../audio/playlist/format";
import { parseAudioProject } from "../audio/project/format";
import { parseStringTable } from "../localisation/strings/format";
import { parseTranslation } from "../localisation/strings/translation";
import { serveSampleUI } from "./sampleUI";
// The built-in components the scene uses (the subtitles, the rebinding screen), as the editor serves them.
import "../../plugins/subtitles/builtinUI";
import "../../plugins/ui/builtinUI";
import "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";
import "../../../samples/techdemo/scripts/behaviors/PathSailer";
import "../../../samples/techdemo/scripts/behaviors/Glide";
import "../../../samples/techdemo/scripts/behaviors/CargoYard";
import "../../../samples/techdemo/scripts/behaviors/KnockSensor";
import "../../../samples/techdemo/scripts/behaviors/RopeLine";
import "../../../samples/techdemo/scripts/behaviors/Townsfolk";
import "../../../samples/techdemo/scripts/behaviors/Barker";
import "../../../samples/techdemo/scripts/behaviors/Flicker";
import { TourGame } from "../../../samples/techdemo/scripts/behaviors/TourGame";
import "../../../samples/techdemo/scripts/systems/stations";
import "../../../samples/techdemo/scripts/systems/presentation";
import { Caption, Station, Tour } from "../../../samples/techdemo/scripts/data";
import { BUSES, EFFECTS, SETTINGS_KEY, setEffect } from "../../../samples/techdemo/scripts/settings";

// Every script the sample's scene names registers here (each milestone adds some).
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name.startsWith(".") || name === "node_modules") return [];
    return statSync(full).isDirectory() ? files(full) : [relative(SAMPLE, full).split(sep).join("/")];
  });
const text = (path: string) => readFileSync(join(SAMPLE, path), "utf8");
const json = (path: string) => JSON.parse(text(path));
type SceneNode = { id: string; name: string; parent?: string; components?: { type: string; data: Record<string, unknown> }[]; active?: boolean };
const sceneNodes = () => json("scenes/main.scene.json").nodes as SceneNode[];
const component = (node: SceneNode, type: string) => node.components?.find((c) => c.type === type)?.data;

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  Input.inject.releaseAll();
  vi.restoreAllMocks();
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function startScene(): Promise<Engine> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const project = await readProject(SAMPLE);
  Assets.clearSources();
  Assets.addSource(project.assets);
  serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true }));
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  await SceneManager.load("scenes/main.scene.json");
  return engine;
}
/** Step until `done` (letting loads finish between frames), at most `frames` frames. */
async function stepUntil(engine: Engine, done: () => boolean, frames = 300): Promise<boolean> {
  for (let i = 0; i < frames; i++) {
    if (done()) return true;
    await settle();
    engine.step(1 / 60);
  }
  return done();
}
const game = () => GameObject.findObjectOfType(TourGame)!;
const stationNode = (index: number) => game().stations.find((s) => s?.getData(Station)?.index === index)!;
const caption = () => GameObject.findObjectsOfType(UIView).find((v) => v.component.endsWith("ui/Caption.svelte"))!.node.getData(Caption)!;

describe("tech demo UI, music and cinematics (M7a)", () => {
  it("has a Svelte component for every view the scene names, and every string key its screens and scripts use in English, French and German", () => {
    const all = files(SAMPLE);
    const views = sceneNodes().flatMap((nd) => {
      const v = component(nd, "engine.UIView");
      return v ? [String(v.component).replace(/^asset:/, "")] : [];
    });
    expect(views).toEqual(expect.arrayContaining(["ui/Title.svelte", "ui/Loading.svelte", "ui/Pause.svelte", "ui/Settings.svelte", "ui/Caption.svelte", "ui/Credits.svelte", "ui/Stats.svelte", "ui/Plaque.svelte"]));
    for (const v of views) expect(all, v).toContain(v);

    // The keys: every literal key in the components and scripts, the keys they build from lists, every station's.
    const sources = all.filter((f) => (f.startsWith("ui/") && f.endsWith(".svelte")) || (f.startsWith("scripts/") && f.endsWith(".ts")));
    const used = new Set<string>();
    for (const f of sources) for (const m of text(f).matchAll(/["'`]((?:ui|station)\.[A-Za-z0-9.]+)["'`]/g)) used.add(m[1]!);
    for (const tab of ["graphics", "audio", "language", "controls", "accessibility"]) used.add(`ui.settings.tab.${tab}`);
    for (const size of ["small", "medium", "large", "extraLarge"]) used.add(`ui.settings.subtitles.size.${size}`);
    for (const bus of BUSES) used.add(`ui.settings.bus.${bus}`);
    for (const e of EFFECTS) used.add(e.label);
    const mapper = sceneNodes().map((nd) => component(nd, "engine.UIControlMapper")).find(Boolean)!;
    for (const action of String(mapper.actions).split(",").map((a) => a.trim())) used.add(`ui.controls.action.${action}`);
    for (const nd of sceneNodes()) {
      const s = component(nd, "techdemo.Station");
      if (s) used.add(String(s.name)), used.add(String(s.features));
    }
    for (const i of [0, 13]) used.add(`station.${i}.name`), used.add(`station.${i}.features`);
    expect(used.size).toBeGreaterThan(80);

    const tables = all.filter((f) => /^strings\/[^.]+\.strings\.json$/.test(f));
    const keys = { en: new Set<string>(), fr: new Set<string>(), de: new Set<string>() };
    for (const t of tables) {
      const { table, problems } = parseStringTable(json(t), t);
      expect(problems, t).toEqual([]);
      for (const e of table.strings) keys.en.add(e.key);
      for (const code of ["fr", "de"] as const) {
        const path = t.replace(/\.strings\.json$/, `.${code}.strings.json`);
        const { translation } = parseTranslation(json(path), path);
        for (const [key, entry] of Object.entries(translation.strings)) if (entry?.text) keys[code].add(key);
      }
    }
    for (const code of ["en", "fr", "de"] as const) expect([...used].filter((k) => !keys[code].has(k)), code).toEqual([]);
    // The credits name the CC BY figure (plan §4).
    expect(text("ui/creditList.ts")).toMatch(/Rigged Figure[^\n]*CC BY 4\.0[^\n]*attribution: true/);
  });

  it("parses its timelines, music, ducking and input with no problems, and everything they name exists", () => {
    const all = files(SAMPLE);
    const nodes = sceneNodes();
    const project = json("project.json");
    for (const [path, directorId] of [["cinematics/flythrough.timeline.json", "u-flythrough"], ["cinematics/finale.timeline.json", "u-finale"]] as const) {
      const { value, problems } = parseTimeline(json(path), path);
      expect(problems, path).toEqual([]);
      const director = nodes.find((nd) => nd.id === directorId)!;
      const data = component(director, "engine.TimelineDirector")!;
      expect(String(data.timeline).replace(/^asset:/, "")).toBe(path);
      expect(data.playOnStart).toBe(false);
      const bound = (data.bindingTracks as string[] | undefined) ?? [];
      const children = new Set(nodes.filter((nd) => nd.parent === directorId).map((nd) => nd.name));
      for (const track of value.tracks) {
        const nodePath = "target" in track ? track.target.nodePath : "";
        if (nodePath) expect(children.has(nodePath) || bound.includes(nodePath), `${path}: ${nodePath}`).toBe(true);
        if (track.kind === "audio") for (const k of track.keys) expect(all, `${path}: ${k.audio}`).toContain(k.audio.replace(/^asset:/, ""));
      }
      const kinds = new Set(value.tracks.map((t) => t.kind));
      for (const k of ["vec3", "quat", "activation", "audio", "marker"]) expect(kinds.has(k as never), `${path}: ${k}`).toBe(true);
    }
    // The fly-through: about three minutes, two shot cameras cut by activation, DoF focus keyed, a caption cue per station.
    const fly = parseTimeline(json("cinematics/flythrough.timeline.json")).value;
    expect(fly.duration).toBeGreaterThan(150);
    expect(fly.tracks.filter((t) => t.kind === "float" && t.target.field === "focusDistance").length).toBe(2);
    const stations = nodes.filter((nd) => component(nd, "techdemo.Station")).map((nd) => component(nd, "techdemo.Station")!.index);
    expect(stations).toEqual([1, 2, 3, 4, 5, 6, 7, 10, 11]);
    const cues = nodes.filter((nd) => nd.parent === "u-flythrough" && component(nd, "techdemo.CaptionCue")).map((nd) => component(nd, "techdemo.CaptionCue")!.station);
    expect(cues).toEqual(stations);
    // The finale keys the sun's intensity and the exposure, never the sun's direction.
    const finale = parseTimeline(json("cinematics/finale.timeline.json")).value;
    const sunTracks = finale.tracks.filter((t) => "target" in t && t.target.nodePath === "Sun");
    expect(sunTracks.map((t) => ("target" in t ? t.target.field : ""))).toEqual(["intensity"]);
    expect(finale.tracks.some((t) => "target" in t && t.target.field === "exposureCompensation")).toBe(true);
    expect(finale.tracks.filter((t) => t.kind === "activation" && t.target.nodePath.startsWith("Lanterns ")).length).toBe(4);

    // The music: a Switch on Area with the four segments; every sample in the project.
    for (const path of all.filter((f) => f.startsWith("music/") && f.endsWith(".playlist.json"))) {
      const { playlist, problems } = parsePlaylist(json(path), path);
      expect(problems, path).toEqual([]);
      expect(playlist.output, path).toBe("Music");
      for (const m of text(path).matchAll(/"sample": "([^"]+)"/g)) expect(all, `${path}: ${m[1]}`).toContain(m[1]!);
    }
    const harbour = parsePlaylist(json("music/harbour.playlist.json")).playlist;
    expect(harbour.type).toBe("switch");
    expect(Object.keys(harbour.switch!.map)).toEqual(["exterior", "market", "tavern", "finale"]);
    // The Voice bus ducks Music and Ambience.
    const audio = parseAudioProject(json("audio.json"));
    expect(audio.problems).toEqual([]);
    expect(audio.project.ducking.filter((d) => d.trigger === "Voice").map((d) => d.target).sort()).toEqual(["Ambience", "Music"]);

    // Input: the tour's action set is the project's; every mapping of its contexts names one of its actions.
    expect(project.input.actionSets).toContain("input/tour.actions.json");
    const actions = new Set(project.input.actionSets.flatMap((s: string) => json(s).actions.map((a: { name: string }) => a.name)));
    for (const ctx of ["input/freeroam.input.json", "input/cinematic.input.json"]) for (const m of json(ctx).mappings) expect(actions.has(m.action), `${ctx}: ${m.action}`).toBe(true);
    for (const action of String(nodes.map((nd) => component(nd, "engine.UIControlMapper")).find(Boolean)!.actions).split(",")) expect(actions.has(action.trim()), action).toBe(true);
  });

  it("goes from the loading screen to the title; the fly-through plays to its end, hands over to the finale, and the finale's cue opens the credits", async () => {
    const warn = vi.spyOn(console, "warn");
    const engine = await startScene();
    expect(await stepUntil(engine, () => UIScreens.current?.name === "title")).toBe(true);
    expect(game().current).toBe("title");
    expect(game().titleCamera!.active).toBe(true);
    expect(GameObject.findObjectsOfType(UIView).some((v) => v.route === "title")).toBe(true);

    // Watch the tour: the first shot camera draws and station 1's caption cue shows its caption.
    game().watchTour();
    expect(UIScreens.current?.name ?? null).toBeNull();
    const director = game().flythrough!.getComponent(TimelineDirector)!;
    const shotA = game().flythrough!.find("Shot A")!;
    expect(await stepUntil(engine, () => shotA.active && caption().shown, 240)).toBe(true);
    expect(caption().index).toBe(1);
    expect(caption().name).toBe("station.1.name");
    expect(game().node.getData(Tour)!.mode).toBe("tour");

    // Near the end: the director finishes, the finale takes over.
    const duration = parseTimeline(json("cinematics/flythrough.timeline.json")).value.duration;
    director.playhead = duration - 0.5;
    expect(await stepUntil(engine, () => game().current === "finale", 240)).toBe(true);
    expect(game().flythrough!.active).toBe(false);
    expect(game().finale!.active).toBe(true);

    // Near the finale's end: the lanterns are lit and the credits cue opens the credits.
    const finale = game().finale!.getComponent(TimelineDirector)!;
    expect(await stepUntil(engine, () => finale.playhead > 0, 120)).toBe(true);
    finale.playhead = 40;
    expect(await stepUntil(engine, () => UIScreens.current?.name === "credits", 240)).toBe(true);
    expect(game().finale!.find("Lanterns 4")!.active).toBe(true);
    expect(await stepUntil(engine, () => game().current === "credits", 10)).toBe(true);
    // Back from the credits: the title, the sun as it was.
    game().toTitle();
    engine.step(1 / 60);
    expect(UIScreens.current?.name).toBe("title");
    expect(game().finale!.active).toBe(false);
    const headlessLodNote = /asks for LOD levels, which only the editor generates and game builds bake/;
    expect(warn.mock.calls.map((c) => c.join(" ")).filter((m) => !headlessLodNote.test(m))).toEqual([]);
  }, 240_000);

  it("switches each station's heavy parts and the caption by the viewer's distance, and saves the settings and the last station", async () => {
    const engine = await startScene();
    engine.step(1 / 60);
    game().explore();
    const market = stationNode(6).getData(Station)!;
    const vendors = Array.from({ length: market.heavy.length }, (_, i) => market.heavy[i]).filter((h) => h != null);
    expect(vendors.length).toBe(4);

    // Far from the market (the clifftop meadow): its heavy parts are off, the meadow's caption shows.
    game().teleport(10);
    await stepUntil(engine, () => false, 3);
    expect(market.heavyOn).toBe(false);
    for (const v of vendors) expect(v!.active, v!.name).toBe(false);
    expect(caption().shown).toBe(true);
    expect(caption().index).toBe(10);
    expect(game().node.getData(Tour)!.music).toBe("exterior");

    // At the market: on again, the market's caption and music.
    game().teleport(6);
    await stepUntil(engine, () => false, 3);
    expect(market.heavyOn).toBe(true);
    for (const v of vendors) expect(v!.active, v!.name).toBe(true);
    expect(stationNode(6).getData(Station)!.near).toBe(true);
    expect(caption().index).toBe(6);
    expect(game().node.getData(Tour)!.music).toBe("market");

    // The pause menu holds the game.
    expect(UIScreens.push("pause")).toBe(true);
    engine.step(1 / 60);
    expect(Time.timeScale).toBe(0);
    game().resume();
    engine.step(1 / 60);
    expect(Time.timeScale).toBe(1);

    // Settings and the last station are saved through Storage.
    setEffect("bloom", false);
    await stepUntil(engine, () => false, 5);
    const saved = (await Storage.load(SETTINGS_KEY, "settings")) as { effects: Record<string, boolean>; lastStation: number };
    expect(saved.effects.bloom).toBe(false);
    expect(saved.lastStation).toBe(6);
    setEffect("bloom", true);
  }, 240_000);
});
