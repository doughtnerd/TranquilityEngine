// Scene format 5 → 6 (ADR 0657): a WaterSurface's `wakeMode` (ADR 0459) loads as `interaction`, through the scene loader.
import { describe, expect, it } from "vitest";
import { Assets, Engine, SceneManager, WaterSurface } from "../../myco";
import { CURRENT_FORMAT_VERSION, migrateSceneFile, type SceneFile } from "../scene/SceneLoader";
import { GameObject } from "../core/GameObject";

const V5 = "myco.scene@5";
const sea = (id: string, data: Record<string, unknown>) => ({ id, name: id, components: [{ type: "engine.WaterSurface", data }] });

const scene = (): SceneFile =>
  ({
    format: V5,
    nodes: [
      sea("off", { size: 50, wakeMode: "off" }),
      sea("trail", { wakeMode: "trail" }),
      sea("field", { wakeMode: "field" }),
      sea("kept", { wakeMode: "off", interaction: "low" }),
      sea("none", { size: 20 }),
      { id: "inst", name: "inst", prefab: "sea.prefab.json", overrides: [{ component: "engine.WaterSurface", field: "wakeMode", value: "off" }] },
      { id: "other", name: "other", components: [{ type: "engine.WaterWake", data: { wakeMode: "trail" } }] },
    ],
  }) as unknown as SceneFile;

const prefab = { format: V5, nodes: [sea("root", { wakeMode: "field" })] };

describe("WaterSurface wakeMode → interaction (format 6)", () => {
  it("maps off to off and trail or field to auto, wherever the field sits, and nothing else", () => {
    const out = migrateSceneFile(scene());
    expect(out.format).toBe(`myco.scene@${CURRENT_FORMAT_VERSION}`);
    const data = (id: string) => out.nodes.find((n) => n.id === id)!.components![0]!.data!;
    expect(data("off")).toEqual({ size: 50, interaction: "off" });
    expect(data("trail")).toEqual({ interaction: "auto" });
    expect(data("field")).toEqual({ interaction: "auto" });
    expect(data("kept")).toEqual({ interaction: "low" }); // an existing interaction wins
    expect(data("none")).toEqual({ size: 20 });
    expect(data("other")).toEqual({ wakeMode: "trail" }); // other components keep their fields
    expect(out.nodes.find((n) => n.id === "inst")!.overrides![0]).toEqual({ component: "engine.WaterSurface", field: "interaction", value: "off" });
    expect(migrateSceneFile(structuredClone(prefab) as unknown as SceneFile).nodes[0]!.components![0]!.data).toEqual({ interaction: "auto" });
  });

  it("loads a saved version 5 scene with the interaction its wake mode meant", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { ...scene(), nodes: scene().nodes.filter((n) => n.id !== "other") }, "sea.prefab.json": prefab }));
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const surface = (name: string) => GameObject.findObjectsOfType(WaterSurface).find((w) => w.node.name === name)!;
    expect(surface("off").interaction).toBe("off");
    expect(surface("trail").interaction).toBe("auto");
    expect(surface("field").interaction).toBe("auto");
    expect(surface("none").interaction).toBe("auto");
    expect(surface("inst").interaction).toBe("off"); // the instance's override of the prefab's
    engine.dispose();
  });
});
