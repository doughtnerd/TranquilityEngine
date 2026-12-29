// The reference harness's fixtures `plugin3d` and `lodfade3d` (task X7, ruling R157) on the null device: each project's own
// folder, read as `npm run export` reads it, its project.json as the harness serves it (`tools/render-core-frame/
// project.mjs`), its plugin and scripts running, its scene drawn by a `CoreSurface` as the player's frames draw it. What
// is read back is what each fixture's report rests on: that the World makes the rows of the kind it is for, and that the
// core drew them, refused nothing. No shader runs here: the pictures are the harness's to show, on a GPU.
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../../myco";
import { readProject } from "../../../../node/projectFolder";
import { planPluginCode, toRuntimePlugin } from "../../../../plugins/thirdParty";
import { runtimeActivator } from "../../../../plugins/runtimeContext";
import type { AssetSource } from "../../../scene/Assets";
import type { ProjectSettingsInput } from "../../../core/settings";
import type { World } from "../../../core/World";
import { parseGraphics } from "../../../core/graphics";
import { Graphics } from "../../Graphics";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, PASS_NAME_COLOUR, PASS_NAME_GEOMETRY, PASS_NAME_SHADOW_FIRST } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { FIRST_SHADER_ID } from "./shaderRegistry";
import "./parts";

const TOOLS = new URL("../../../../../tools/render-core-frame/", import.meta.url);
const folderOf = (fixture: string): string => fileURLToPath(new URL(`fixtures/${fixture}/`, TOOLS));
const SCENE = "scenes/main.scene.json";

/** A module of the harness, which is plain JavaScript. */
const harness = (path: string): Promise<Record<string, unknown>> => import(/* @vite-ignore */ new URL(path, TOOLS).href) as Promise<Record<string, unknown>>;

/** What a fixture is started with beside its folder. */
interface Start {
  /** The quality tier its frames are drawn on, of those its project.json has as the harness serves it. */
  readonly tier: string;
  /** The project's plugins left off. */
  readonly disabled?: readonly string[];
  /** Files over the folder's own (a build's). */
  readonly files?: ReadonlyMap<string, unknown>;
}

/** One fixture's World and the core's surface that draws it. */
class Fixture {
  host!: CoreHost;
  private engine: Engine | null = null;
  private surface: CoreSurface | null = null;
  private readonly offs: (() => void)[] = [];
  private draws: CoreDraw[] = [];

  get world(): World {
    return this.engine!.world;
  }

  async start(fixture: string, { tier, disabled = [], files = new Map() }: Start): Promise<this> {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = { style: {}, tabIndex: 0, width: 1280, height: 720, clientWidth: 1280, clientHeight: 720, remove() {} };
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
    const folder = await readProject(folderOf(fixture));
    // the project as run.mjs serves it: the World paused, the harness's tiers beside the project's unless its entry names one
    const { harnessProject, HARNESS_TIER_VALUES, HARNESS_SHADOW_TIER_VALUES } = await harness("project.mjs");
    const { FIXTURES } = await harness("fixtures/index.mjs");
    const own = (FIXTURES as Record<string, { tier?: string }>)[fixture]?.tier !== undefined;
    const served = (harnessProject as (project: unknown, options: object) => { project: ProjectSettingsInput })(folder.settings, own ? { tier: null } : { tier: HARNESS_TIER_VALUES, shadowTier: HARNESS_SHADOW_TIER_VALUES });
    const assets: AssetSource = { has: (p) => files.has(p) || folder.assets.has(p), get: (p) => (files.has(p) ? files.get(p) : folder.assets.get(p)), paths: () => new Set([...folder.assets.paths!(), ...files.keys()]).values() };
    Assets.clearSources();
    Material._resetShared();
    // its scripts and its plugins' runtime halves, as every host loads them
    const plan = await planPluginCode({ json: folder.json, code: folder.scripts, disabled }, {});
    expect(plan.problems).toEqual([]);
    for (const path of folder.scripts.keys()) if (path.startsWith("scripts/")) await import(/* @vite-ignore */ `${folder.root}/${path}`);
    for (const { manifest, runtime } of plan.runtime) {
      runtimeActivator.activate(toRuntimePlugin(manifest, runtime!, (await import(/* @vite-ignore */ `${folder.root}/${runtime}`)) as Record<string, unknown>));
      this.offs.push(() => runtimeActivator.deactivate(manifest.name));
    }
    this.engine = await Engine.create({ headless: true, project: served.project, assets });
    Graphics.quality = tier;
    expect(Graphics.tier.name).toBe(tier);
    this.offs.push(registerRowWriter(() => (context): RowWriter => {
      this.host = context.host;
      return { sync() {} };
    }));
    await SceneManager.load(SCENE);
    const dom = { clientWidth: 1280, clientHeight: 720, appendChild() {} } as unknown as HTMLElement;
    this.surface = new CoreSurface(dom, this.world.settings, "runtime", { device: "null" });
    expect(await this.surface.started).toBe(true);
    return this;
  }

  /** `n` of the engine's frames, each stepped and drawn; the draws of the last alone are kept. */
  async frames(n = 1): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.engine!.step(1 / 60);
      this.surface!.sync(this.world);
      this.surface!.render(this.world);
      await new Promise((done) => setTimeout(done, 1));
    }
    this.draws = [...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[])];
  }

  /** Frames until `ready`, and no pipeline is waited for. */
  async until(ready: () => boolean, bound = 600): Promise<void> {
    for (let i = 0; i < bound; i++) {
      await this.frames();
      if (i > 10 && ready() && this.host.diagnostics().pipelinesPending === 0) return;
    }
    throw new Error(`not ready in ${bound} frames`);
  }

  /** The last frame's draws of the pass named `name`, the colour pass's background fill aside. */
  drawn(name: number): CoreDraw[] {
    return this.draws.filter((d) => d.passName === name && (d.indexed || d.count !== 3));
  }

  /** The visible drawables, by their node's name: the material row each draws level 0 with. */
  materials(): Map<string, number> {
    const names = new Map(this.world.activeScene!.children.map((n: GameObject) => [n.entity, n.name]));
    const d = this.host.table(DRAWABLE), b = this.host.table(BATCH), out = new Map<string, number>();
    for (let row = 1; row < d.flags.length; row++) {
      if ((d.flags[row]! & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE)) !== (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE)) continue;
      const name = names.get(d.owner[row]!);
      if (name !== undefined) out.set(name, b.material[d.levelBatch[row * 8]! & HANDLE_INDEX_MASK]! & HANDLE_INDEX_MASK);
    }
    return out;
  }

  /** The scene's node named `name`. */
  node(name: string): GameObject {
    return this.world.activeScene!.children.find((n: GameObject) => n.name === name)!;
  }

  /** What the core refused, and what the console was told of it; empty when nothing was. */
  refused(): string[] {
    const d = this.host.diagnostics(), out: string[] = [];
    for (const count of ["pipelinesFailed", "errorsReported", "errorsLost", "dispatchesRefused", "hostRefusals"] as const) if (d[count] !== 0) out.push(`${count} ${d[count]}`);
    return [...out, ...vi.mocked(console.error).mock.calls.map((call) => call.join(" ")), ...this.warnings()];
  }

  /** The engine's warnings so far. */
  warnings(): string[] {
    return vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
  }

  end(): void {
    this.surface?.dispose();
    this.engine?.dispose();
    for (const off of this.offs.splice(0).reverse()) off();
    Graphics._configure(parseGraphics(undefined).graphics);
    Material._resetShared();
    Assets.clearSources();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}

let fixture: Fixture | null = null;
afterEach(() => {
  fixture?.end();
  fixture = null;
});

describe("plugin3d: a surface a project plugin brings, drawn by the core", () => {
  it("gives each of the plugin's spheres a row of its registered shader with its own values, and draws them in the geometry pass, the colour pass and the sun's maps", async () => {
    const f = (fixture = await new Fixture().start("plugin3d", { tier: "HarnessShadows" }));
    await f.until(() => f.materials().size === 5);
    await f.frames(4);
    const rows = f.materials(), m = f.host.table(MATERIAL);
    const shader = (name: string): number => m.shader[rows.get(name)!]!;
    // the built-in surfaces draw with a built-in shader, the plugin's with its own: one shader, a block of values each
    for (const name of ["floor", "plain"]) expect(shader(name), name).toBeLessThan(FIRST_SHADER_ID);
    const foils = ["smooth", "rippled", "mirrored"];
    expect(shader("smooth")).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(new Set(foils.map(shader)).size).toBe(1);
    const blocks = foils.map((name) => Array.from(m.values.subarray(rows.get(name)! * 4, rows.get(name)! * 4 + 3)));
    expect(blocks.every(([buffer, , bytes]) => buffer !== 0 && bytes! > 0)).toBe(true);
    expect(new Set(blocks.map((b) => b.join(":"))).size).toBe(3);
    // four spheres and the floor in the views; the four spheres in the sun's maps (the floor casts nothing)
    for (const pass of [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR]) expect(f.drawn(pass).length, `pass ${pass}`).toBe(5);
    f.node("plain").transform!.position.y += 0.01; // (the sun's maps are kept while nothing moves)
    await f.frames();
    expect(f.drawn(PASS_NAME_SHADOW_FIRST).length).toBeGreaterThanOrEqual(4);
    expect(f.refused()).toEqual([]);
  }, 60_000);

  it("does not load its scene without the plugin: no run of the harness can pass by drawing something else", async () => {
    fixture = new Fixture();
    await expect(fixture.start("plugin3d", { tier: "HarnessShadows", disabled: ["fixture.foil"] })).rejects.toThrow("fixture.Foil");
  }, 60_000);
});
