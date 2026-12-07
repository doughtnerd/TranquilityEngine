// The tech demo's arcade (docs/design/techdemo/plan.md §2.2 row 8, §1.10; M6): the Harbour Runner prefab and the
// cabinet carry the 2D components the row lists, the level authored in LDtk imports through the engine's importer to
// exactly the committed tileset and prefabs, the render texture, CRT shader, tilesets, clips, sounds and input assets
// parse with no problems, and in the running scene the mini-game sleeps until the free-fly camera comes near the
// cabinet, then Enter hands the controls over: the runner moves under the arrow keys, crates settle under gravity on the
// imported tile collision, gulls fly and flap their skinned wings, and Escape gives the camera back.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Animator, Assets, Engine, GameObject, Input, RigidBody2D, SceneManager, SpriteRenderer } from "../../myco";
import { readProject } from "../../node/projectFolder";
import { settingsIssues } from "../core/settings";
import { parseRenderTexture } from "../render/renderTexture";
import { parseShaderAsset } from "../scene/shaderAsset";
import { compileShaderAsset } from "../render/shaderGraph/shaderAsset";
import { parseMaterial } from "../scene/material";
import { parseImportSettings } from "../scene/importSettings";
import { parseAnimSource } from "../animation/animSource";
import { parseGenerator } from "../audio/generators/format";
import { actionSetProblems } from "../input/actionAssets";
import { parseTileset } from "../../plugins/tilemaps/runtime/tileset";
import { parseLdtkProject } from "../../plugins/tilemaps/editor/import/ldtk";
import { intGridKey, writeNative } from "../../plugins/tilemaps/editor/import/nativeWriter";
import { parseInputContext } from "../../editor/inputContextModel";
import { FreeFlyCamera } from "../../../samples/techdemo/scripts/behaviors/FreeFlyCamera";
import { serveSampleUI } from "./sampleUI";
import { TourGame } from "../../../samples/techdemo/scripts/behaviors/TourGame";
import { ArcadeCabinet } from "../../../samples/techdemo/scripts/behaviors/ArcadeCabinet";
import { HarbourRunner } from "../../../samples/techdemo/scripts/behaviors/HarbourRunner";
import { ArcadeGull } from "../../../samples/techdemo/scripts/behaviors/ArcadeGull";
import "../../../samples/techdemo/scripts/behaviors/ArcadeFlicker";
import "../../../samples/techdemo/scripts/behaviors/Glide";
import "../../../samples/techdemo/scripts/behaviors/PathSailer";
import "../../../samples/techdemo/scripts/behaviors/CargoYard";
import "../../../samples/techdemo/scripts/behaviors/KnockSensor";
import "../../../samples/techdemo/scripts/behaviors/RopeLine";
import "../../../samples/techdemo/scripts/behaviors/Townsfolk";
import "../../../samples/techdemo/scripts/behaviors/Barker";
import "../../../samples/techdemo/scripts/behaviors/Flicker";

// Every script the sample's scene names registers here (each milestone adds some).
import.meta.glob("../../../samples/techdemo/scripts/**/*.ts", { eager: true });

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));
const text = (path: string) => readFileSync(join(SAMPLE, path), "utf8");
const json = (path: string) => JSON.parse(text(path));
const textOrNull = (path: string): string | null => {
  try {
    return text(path);
  } catch {
    return null;
  }
};

const GAME = "prefabs/arcade/harbour_runner.prefab.json";
const CABINET = "prefabs/arcade/cabinet.prefab.json";
const LEVEL = "levels/harbour-runner/Quay.prefab.json";
const LDTK = "levels/harbour-runner.ldtk";

type Comp = { type: string; data?: Record<string, unknown> };
type PrefabNode = { id: string; prefab?: string; components?: Comp[]; overrides?: { addComponent?: Comp }[] };
/** A prefab's components by type, over all its nodes, with components its instances add by override. */
function components(path: string): Map<string, Record<string, unknown>[]> {
  const out = new Map<string, Record<string, unknown>[]>();
  const put = (c: Comp) => out.set(c.type, [...(out.get(c.type) ?? []), c.data ?? {}]);
  for (const node of json(path).nodes as PrefabNode[]) {
    for (const c of node.components ?? []) put(c);
    for (const o of node.overrides ?? []) if (o.addComponent) put(o.addComponent);
  }
  return out;
}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
  Input.inject.releaseAll();
  vi.restoreAllMocks();
});

async function startScene(): Promise<Engine> {
  const project = await readProject(SAMPLE);
  Assets.clearSources();
  Assets.addSource(project.assets);
  serveSampleUI(import.meta.glob("../../../samples/techdemo/ui/*.svelte", { eager: true })); // the M7a screens and plaques
  const engine = await Engine.create({ headless: true, project: project.settings });
  engines.push(engine);
  await SceneManager.load("scenes/main.scene.json");
  return engine;
}
/** Lets loads (clips, the animation module) finish between steps. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const steps = async (engine: Engine, n: number) => {
  for (let i = 0; i < n; i++) {
    engine.step(1 / 60);
    await settle();
  }
};
const tap = (engine: Engine, key: string) => {
  Input.inject.keyDown(key);
  engine.step(1 / 60);
  Input.inject.keyUp(key);
  engine.step(1 / 60);
};

describe("tech demo arcade (station 8)", () => {
  it("gives Harbour Runner and the cabinet every 2D component plan §2.2 row 8 lists", () => {
    const game = components(GAME);
    const level = components(LEVEL);
    for (const type of ["engine.Camera", "engine.Tilemap", "engine.SpriteRenderer", "engine.Light2D", "engine.ShadowCaster2D", "engine.CompositeShadowCaster2D", "engine.RigidBody2D", "engine.BoxCollider2D", "engine.CharacterController2D", "engine.Skeleton2D", "engine.Animator", "engine.Decal2D", "techdemo.HarbourRunner", "techdemo.ArcadeGull"])
      expect(game.has(type), type).toBe(true);
    expect(game.get("engine.Camera")![0]).toMatchObject({ projection: "orthographic", pixelPerfect: true, targetTexture: "asset:textures/arcade/arcade.rendertexture.json" });
    expect(new Set(game.get("engine.Light2D")!.map((l) => l.type ?? "point"))).toEqual(new Set(["global", "point", "freeform", "sprite"]));
    expect(game.get("engine.Light2D")!.some((l) => l.shadows === true && l.normalMaps === "accurate")).toBe(true);
    expect(game.get("engine.ShadowCaster2D")!.some((c) => c.shape === "collider")).toBe(true); // on the imported tile walls
    expect(game.get("engine.Tilemap")!.flatMap((t) => (t.layers as { parallax?: number[] }[]).map((l) => l.parallax?.[0] ?? 1))).toContain(0.3);
    expect(game.get("engine.Animator")!.map((a) => a.defaultClip)).toEqual(expect.arrayContaining(["asset:textures/arcade/harbour_sprites.png#Flip/idle", "asset:clips/arcade_gull_flap.anim.json"]));
    // The imported level: its tiles, the IntGrid collision (solid and one-way) and the LDtk entities.
    for (const type of ["engine.Tilemap", "engine.ShapeCollider2D", "engine.MapObject"]) expect(level.has(type), type).toBe(true);
    const cabinet = components(CABINET);
    expect(cabinet.get("engine.InputContext")![0]).toMatchObject({ context: "input/arcade.input.json" });
    expect(cabinet.get("engine.MeshRenderer")!.map((m) => m.material)).toContain("asset:materials/arcade_crt.material.json");
    expect(cabinet.has("techdemo.ArcadeCabinet")).toBe(true);
  });

  it("imports the LDtk level through the engine's importer to exactly the committed tilesets and prefabs", async () => {
    const source = await parseLdtkProject(text(LDTK), LDTK, async (p) => textOrNull(p));
    let next = 1;
    const uuid = () => `a7c0de00-0000-4000-9000-${(next++).toString(16).padStart(12, "0")}`;
    const result = writeNative(source, { folder: "levels", intGridCollision: { [intGridKey("Collision", 1)]: "full", [intGridKey("Collision", 2)]: "oneWay" } }, textOrNull, uuid);
    expect(result.warnings).toEqual([]);
    const written = result.files.filter((f) => !f.path.endsWith(".meta.json"));
    expect(written.map((f) => f.path).sort()).toEqual(["levels/HarbourTiles.tileset.json", "levels/harbour-runner.intgrid.tileset.json", LEVEL, "levels/harbour-runner/World.world.prefab.json"].sort());
    for (const f of written) {
      const out = JSON.parse(f.text);
      // The tool gives the level its arcade sorting layers (the importer writes "Default": build log, M6).
      if (f.path === LEVEL)
        for (const node of out.nodes as PrefabNode[]) for (const c of node.components ?? []) if (c.type === "engine.Tilemap") for (const l of c.data!.layers as { name: string; sortingLayer: string }[]) l.sortingLayer = l.name === "Decor" ? "ArcadeActors" : "ArcadeWorld";
      expect(out, f.path).toEqual(json(f.path));
    }
    for (const path of ["levels/HarbourTiles.tileset.json", "levels/harbour-runner.intgrid.tileset.json"]) expect(parseTileset(json(path), path).problems).toEqual([]);
    const sea = parseTileset(json("levels/harbour.tileset.json")).tileset;
    expect(sea.tiles.filter((t) => t.animation).length).toBeGreaterThanOrEqual(3); // animated water
    expect(sea.tiles.filter((t) => t.terrain === "Sea" && t.pattern?.startsWith("1")).length).toBe(2); // weighted variants
  });

  it("parses its render texture, CRT shader, materials, sprite sheets, clip, sounds, input and project settings with no problems", () => {
    expect(parseRenderTexture(json("textures/arcade/arcade.rendertexture.json"))).toEqual({ settings: expect.objectContaining({ width: 480, height: 270, filter: "point" }), problems: [] });
    const { shader, problems } = parseShaderAsset(json("shaders/crt.shader.json"));
    expect(problems).toEqual([]);
    const compiled = compileShaderAsset(shader, { wgsl: text("shaders/crt.wgsl"), glsl: text("shaders/crt.glsl") }, ["shaders/crt.wgsl", "shaders/crt.glsl"]);
    expect(compiled.problems).toEqual([]);
    for (const m of ["arcade_crt", "arcade_sprite_unlit", "arcade_body", "arcade_side", "arcade_marquee"]) expect(parseMaterial(json(`materials/${m}.material.json`), m).problems, m).toEqual([]);
    for (const sheet of ["harbour_tiles", "harbour_sprites", "backdrop", "lamp_cookie", "text", "marquee"]) {
      const { settings, problems } = parseImportSettings(json(`textures/arcade/${sheet}.png.meta.json`), sheet);
      expect(problems, sheet).toEqual([]);
      if (sheet === "harbour_sprites") {
        expect(settings.secondaryTextures?.normalMap).toBeTruthy();
        expect(settings.sprites?.find((s) => s.name === "gull_body")?.skin?.bones.length).toBe(3);
        expect(settings.sprites?.find((s) => s.name === "run_0")?.outline?.length).toBeGreaterThan(0);
      }
    }
    expect(parseAnimSource(json("clips/arcade_gull_flap.anim.json")).problems).toEqual([]);
    for (const s of ["jump", "coin", "hit", "splash", "start", "land"]) expect(parseGenerator(json(`audio/arcade/${s}.generator.json`)).problems, s).toEqual([]);
    expect(actionSetProblems(json("input/arcade.actions.json"))).toEqual([]);
    const context = parseInputContext(json("input/arcade.input.json"), "input/arcade.input.json");
    expect(context.problems).toEqual([]);
    const actions = json("input/arcade.actions.json").actions.map((a: { name: string }) => a.name);
    for (const m of context.value.mappings) expect(actions).toContain(m.action);
    expect(settingsIssues(json("project.json")).problems).toEqual([]);
  });

  it("wakes Harbour Runner near the cabinet; Enter hands over the controls, the runner runs, crates settle, gulls flap, Escape leaves", async () => {
    const warn = vi.spyOn(console, "warn");
    const engine = await startScene();
    const cabinet = GameObject.findObjectOfType(ArcadeCabinet)!;
    const game = cabinet.game!.getComponent(HarbourRunner)!;
    const fly = GameObject.findObjectOfType(FreeFlyCamera)!;
    await steps(engine, 5);
    expect(game.node.activeInHierarchy).toBe(false); // asleep: the camera starts far away
    GameObject.findObjectOfType(TourGame)!.explore(); // skip the title (M7a): free roam

    // Stand the free-fly camera in front of the cabinet, looking at it.
    const at = cabinet.node.transform!.worldPosition;
    fly.yaw = 0;
    fly.pitch = -5;
    fly.transform.position = [at.x, at.y + 1.6, at.z - 1.2];
    await steps(engine, 3);
    expect(game.node.activeInHierarchy).toBe(true);

    // Attract mode: the game runs itself while nobody plays.
    const runner = game.runner!;
    const crate = game.crates.find((c) => c?.name && c.transform!.position.y > 6)!; // the top crate of the first stack
    const crateY = crate.transform!.position.y;
    const gull = GameObject.findObjectOfType(ArcadeGull)!;
    const gullX = gull.transform.position.x;
    const wing = gull.node.getComponent(Animator)!;
    await steps(engine, 2);
    const wingBefore = wing.bone("wing_near").localRotation.clone();
    await steps(engine, 20);
    expect(game.playing).toBe(false);
    expect(Math.abs(gull.transform.position.x - gullX)).toBeGreaterThan(0.3);
    expect(wing.bone("wing_near").localRotation.equals(wingBefore)).toBe(false);
    await steps(engine, 60);
    // The top crate sits down on the one below, which sits on the imported tile collision: nothing falls through.
    const settled = crate.transform!.position.y;
    expect(settled).toBeLessThan(crateY - 0.05);
    expect(settled).toBeGreaterThan(6);
    expect(crate.getComponent(RigidBody2D)!.velocity.y).toBeCloseTo(0, 0);

    // Enter: the camera sits down at the screen and the controls go to the game, from a fresh run.
    tap(engine, "enter");
    expect(cabinet.playing).toBe(true);
    expect(game.playing).toBe(true);
    expect(fly.enabled).toBe(false);
    await steps(engine, 20);
    const startX = runner.transform!.position.x;
    await steps(engine, 20);
    expect(Math.abs(runner.transform!.position.x - startX)).toBeLessThan(0.05); // no input: the runner stands
    const idleSprite = runner.getComponent(SpriteRenderer)!.sprite;
    Input.inject.keyDown("arrowright");
    await steps(engine, 45);
    expect(runner.transform!.position.x).toBeGreaterThan(startX + 3);
    expect(runner.getComponent(SpriteRenderer)!.flipX).toBe(false);
    expect(runner.getComponent(SpriteRenderer)!.sprite).not.toBe(idleSprite); // the run flipbook
    Input.inject.keyUp("arrowright");
    Input.inject.keyDown("arrowleft");
    await steps(engine, 20);
    expect(runner.getComponent(SpriteRenderer)!.flipX).toBe(true);
    Input.inject.keyUp("arrowleft");

    // Escape gives the free-fly camera back; the game goes back to attract mode.
    tap(engine, "escape");
    expect(cabinet.playing).toBe(false);
    expect(game.playing).toBe(false);
    expect(fly.enabled).toBe(true);

    // Walking away puts it back to sleep.
    fly.transform.position = [at.x + 60, at.y + 20, at.z - 60];
    await steps(engine, 3);
    expect(game.node.activeInHierarchy).toBe(false);
    // Expected headless notes: no generated LOD levels, and no compiled Svelte UI for the subtitles' view (both M2–M5).
    const headlessNotes = /asks for LOD levels, which only the editor generates and game builds bake|UIView on "Subtitles": there's no component/;
    expect(warn.mock.calls.map((c) => c.join(" ")).filter((m) => !headlessNotes.test(m))).toEqual([]);
  }, 120_000);
});
