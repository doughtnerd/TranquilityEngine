// The core frame's global illumination (task D8c3 of milestone CM4): what the tier, the scene and the device say to the
// core of it, frame by frame, and which lights then have a row. Driven through a surface on the null device, with the
// writers registered as `parts.ts`' lines do. What the core makes of it is `render-core/tests/global_illumination_frame.rs`'.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Environment } from "../../components";
import { giRules } from "../../gi/giRules";
import { MeshRenderer } from "../../meshRenderer";
import { GI_GATHER_ADAPTIVE_PROBES, GI_GATHER_SCREEN_PROBES, GI_GATHER_WORLD_PROBES, GI_REFLECTION_RAYS_FULL, GI_REFLECTION_RAYS_OFF, GI_REFLECTION_RAYS_QUARTER, GLOBAL_ILLUMINATION, PASS_NAME_GLOBAL_ILLUMINATION, TIER_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { DrawLog } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { distanceFieldRows } from "./distanceFieldRows";
import { globalIlluminationRows } from "./globalIlluminationRows";
import { registerRowWriter } from "./hooks";
import { worldRows } from "./worldRows";

vi.mock("./parts", () => ({}));

/** The tier's bit, and of the record the field's size, the probes' rays, how a view is gathered and its reflections. */
interface Said {
  lit: boolean;
  field: number;
  rays: number;
  gather: number;
  reflections: number;
}
const NOTHING: Said = { lit: false, field: 0, rays: 0, gather: 0, reflections: 0 };

let world: World, surface: CoreSurface, said: Said, host: CoreHost, warned: string[];
const removers: (() => void)[] = [];

beforeEach(async () => {
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((text: unknown) => void warned.push(String(text)));
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource({ has: (path) => path === "s.json", get: () => ({ format: "myco.scene@1", nodes: [] }) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const f = GLOBAL_ILLUMINATION.fields;
  removers.push(
    registerRowWriter(() => worldRows),
    registerRowWriter(() => distanceFieldRows),
    registerRowWriter(() => globalIlluminationRows),
    registerRowWriter(() => (context) => ((host = context.host), {
      sync() {},
      prepare(_, settings) {
        const { data, length } = settings.records!, lit = ((settings.tierFlags ?? 0) & TIER_FLAGS.GLOBAL_ILLUMINATION) !== 0;
        said = length === 0 ? { ...NOTHING, lit } : {
          lit,
          field: data.getUint16(f.fieldSize.offset, true),
          rays: data.getUint16(f.probeRays.offset, true),
          gather: data.getUint8(f.gather.offset),
          reflections: data.getUint8(f.reflectionRays.offset),
        };
      },
    })),
  );
  world = World.require();
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  GameObject.create("camera").addBehavior(Camera, { projection: "perspective" } as never);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Graphics.quality = "High";
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function frame(): Said {
  surface.sync(world);
  surface.render(world);
  return said;
}

/** The tier's values with some of its own; with no many lights, whose field would be there without it. */
function tier(values: Partial<typeof Graphics.tier>): void {
  const own = { ...Graphics.tier, manyLights: "off" as const, antialias: "taa" as const, ...values };
  vi.spyOn(Graphics, "tier", "get").mockReturnValue(own);
}

/** A device that gives a stage so many storage buffers. */
function device(buffers: number): void {
  vi.spyOn(host, "deviceLimit").mockImplementation((name) => (name === "maxStorageBuffersPerShaderStage" ? buffers : 0));
}

describe("the core frame's global illumination (task D8c3)", () => {
  it("says what the tier runs", () => {
    tier({ globalIllumination: "low", tracedReflections: "off" });
    expect(frame()).toEqual({ lit: true, field: 128, rays: 32, gather: GI_GATHER_WORLD_PROBES, reflections: GI_REFLECTION_RAYS_OFF });
    tier({ globalIllumination: "medium", tracedReflections: "medium" });
    expect(frame()).toEqual({ lit: true, field: 192, rays: 32, gather: GI_GATHER_SCREEN_PROBES, reflections: GI_REFLECTION_RAYS_QUARTER });
    tier({ globalIllumination: "high", tracedReflections: "high" });
    expect(frame()).toEqual({ lit: true, field: 256, rays: 64, gather: GI_GATHER_ADAPTIVE_PROBES, reflections: GI_REFLECTION_RAYS_FULL });
    // off, and the frame after is told so: the host keeps nothing of it
    tier({ globalIllumination: "off", tracedReflections: "high" });
    expect(frame()).toEqual(NOTHING);
  });

  it("has the core light the World and gather the view, in the frame the engine draws", () => {
    tier({ globalIllumination: "medium", tracedReflections: "medium" });
    GameObject.create("cube").addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    const draws = new DrawLog(host);
    const laid = (): number => (draws.last() ?? []).filter((draw) => draw.passName === PASS_NAME_GLOBAL_ILLUMINATION).length;
    for (let i = 0; i < 400 && laid() === 0; i++) {
      world.advanceClock(1 / 60);
      frame();
    }
    expect(laid()).toBe(1);
    expect(host.diagnostics().pipelinesFailed).toBe(0);
  }, 60_000);

  it("lights the World alone, and gathers no view, where temporal antialiasing does not finish a view's noise", () => {
    tier({ globalIllumination: "high", tracedReflections: "high", antialias: "msaa" });
    expect(frame()).toEqual({ lit: true, field: 256, rays: 64, gather: GI_GATHER_WORLD_PROBES, reflections: GI_REFLECTION_RAYS_OFF });
  });

  it("leaves a scene that keeps its bake to it, and the field to the many lights", () => {
    const environment = GameObject.create("environment").addBehavior(Environment, { indirectLighting: "baked" } as never) as unknown as Environment;
    tier({ globalIllumination: "medium", tracedReflections: "medium" });
    expect(frame()).toEqual(NOTHING);
    tier({ globalIllumination: "medium", tracedReflections: "medium", manyLights: "medium" });
    expect(frame()).toEqual({ ...NOTHING, field: 128 });
    environment.enabled = false;
    expect(frame().lit).toBe(true);
    expect(warned.filter((text) => text.includes("globalIllumination"))).toEqual([]);
  });

  it("is off on a device that gives a stage fewer storage buffers than its kernels have, and says so once", () => {
    tier({ globalIllumination: "high", tracedReflections: "high" });
    device(8);
    for (let i = 0; i < 3; i++) expect(frame()).toEqual(NOTHING);
    expect(warned.filter((text) => text.includes("globalIllumination")).length).toBe(1);
    expect(warned.join()).toContain("needs 9 storage buffers a shader stage, and the device allows 8");
    device(9);
    expect(frame().lit).toBe(true);
    // (a device that says nothing of it, as one in a worker: the core finds out)
    device(0);
    expect(frame().lit).toBe(true);
  });

  it("asks for as many storage buffers as the kernels the core runs have at most", () => {
    const text = readFileSync("native/render/crates/render-core/src/kernels/gi.rs", "utf8");
    const most = Math.max(...text.split("Kernel = Kernel").map((pass) => pass.split("Bind::Storage").filter((rest) => /^Read(Write)?\b/.test(rest)).length));
    tier({ globalIllumination: "low", tracedReflections: "off" });
    device(most - 1);
    expect(frame().lit).toBe(false);
    device(most);
    expect(frame().lit).toBe(true);
  });

  it("has the sizes of `giRules`, which both renderers run at", () => {
    for (const setting of ["low", "medium", "high"] as const) {
      tier({ globalIllumination: setting, tracedReflections: setting });
      const rules = giRules(setting, setting, { webgpu: true, manyLights: false, indirectLighting: "auto" });
      expect(frame()).toMatchObject({ field: rules.field!.fieldSize, rays: rules.world!.probeRays });
    }
  });

  it("allocates nothing in a steady frame", async () => {
    tier({ globalIllumination: "medium", tracedReflections: "medium" });
    for (let i = 0; i < 20; i++) frame();
    expect(await steadyAllocations(/globalIlluminationRows\.ts/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});
