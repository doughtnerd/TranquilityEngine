// Tasks K49 and D8b4: the reference harness's two fixtures of shadows by clusters on the null device, each project's own
// folder drawn by a `CoreSurface` as the player's frames draw it, and what the draw log says of the shadow maps.
// `clustershadows3d` is a cluster mesh under the sun: its bins in the cascades. `localshadows3d` has a point light and two
// spots over built-in meshes, none of which has clusters: not one draw of a bin; and with two of its spheres the other
// fixture's ball, a cluster mesh, the bulb's face and the spot's map draw it by its bins and not by its plain mesh.
// (A bin's draw is an indirect one, logged with no count: the arguments are the GPU's.) No shader runs here: how many
// triangles a map draws is `render-core`'s `clusters_local_cut.rs` to say, and the pictures the harness's, on a GPU.
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../../myco";
import { readProject } from "../../../../node/projectFolder";
import { parseGraphics } from "../../../core/graphics";
import type { ProjectSettingsInput } from "../../../core/settings";
import { bakeModelFile } from "../../../models";
import type { AssetSource } from "../../../scene/Assets";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

const TOOLS = new URL("../../../../../tools/render-core-frame/", import.meta.url);
const folderOf = (fixture: string): string => fileURLToPath(new URL(`fixtures/${fixture}/`, TOOLS));
const BALL = "models/ball.gltf";
/** The ball's indices: what a plain draw of it draws (3,968 triangles, `clustershadows3d.mjs`). */
const BALL_INDICES = 3968 * 3;

const data = (bytes: Uint8Array): string => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

/** The ball's files, as a build has them: its glTF and import settings, its baked mesh and its cluster pages. */
async function ball(): Promise<Map<string, unknown>> {
  const { assets } = await readProject(folderOf("clustershadows3d"));
  const files = new Map<string, unknown>([BALL, `${BALL}.meta.json`].map((path) => [path, assets.get(path)]));
  Assets.clearSources();
  Assets.addSource(assets);
  const { bytes, clusters } = await bakeModelFile(BALL);
  files.set(`${BALL}.mycomesh`, data(bytes));
  files.set(`${BALL}.mycoclusters`, data(clusters!));
  return files;
}

let end = (): void => {};
afterEach(() => {
  end();
  end = () => {};
  Graphics._configure(parseGraphics(undefined).graphics);
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What a frame drew into the cascades or into the local lights' maps: bins, plain draws of the ball, other draws. */
interface Cast {
  bins: number;
  ball: number;
  others: number;
}

/** The project `fixture` with `files` over its own, drawn by the core on `tier`. */
async function start(fixture: string, tier: string, files: ReadonlyMap<string, unknown>) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const canvas = { style: {}, tabIndex: 0, width: 1280, height: 720, clientWidth: 1280, clientHeight: 720, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  const folder = await readProject(folderOf(fixture));
  // as run.mjs serves it (`tools/render-core-frame/project.mjs`)
  const { harnessProject } = (await import(/* @vite-ignore */ new URL("project.mjs", TOOLS).href)) as { harnessProject(project: unknown, options: object): { project: ProjectSettingsInput } };
  const served = harnessProject(folder.settings, { tier: null });
  const assets: AssetSource = { has: (p) => files.has(p) || folder.assets.has(p), get: (p) => (files.has(p) ? files.get(p) : folder.assets.get(p)), paths: () => new Set([...folder.assets.paths!(), ...files.keys()]).values() };
  Assets.clearSources();
  Material._resetShared();
  const engine = await Engine.create({ headless: true, project: served.project, assets });
  Graphics.quality = tier;
  Graphics.virtualShadows = false; // the cascades and the local maps, whose draws are counted here
  expect(Graphics.tier.name).toBe(tier);
  let host!: CoreHost;
  const off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
  });
  Graphics.renderCore.frame = true;
  await SceneManager.load("scenes/main.scene.json");
  const world = engine.world;
  const dom = { clientWidth: 1280, clientHeight: 720, appendChild() {} } as unknown as HTMLElement;
  const surface = new CoreSurface(dom, world.settings, "runtime", { device: "null" });
  end = () => {
    surface.dispose();
    engine.dispose();
    off();
    Graphics.renderCore.frame = false;
  };
  expect(await surface.started).toBe(true);
  const cast = (draws: readonly CoreDraw[], range: string): Cast => {
    const out = { bins: 0, ball: 0, others: 0 };
    for (const d of draws) {
      if (!d.pipeline.startsWith(`${range}/`)) continue;
      if (!d.indexed && d.count === 0) out.bins++;
      else if (d.indexed && d.count === BALL_INDICES) out.ball++;
      else out.others++;
    }
    return out;
  };
  const frame = async (): Promise<{ sun: Cast; local: Cast }> => {
    engine.step(1 / 60);
    surface.sync(world);
    surface.render(world);
    await new Promise((done) => setTimeout(done, 1));
    const draws = surface.diagnostics().draws as readonly CoreDraw[];
    return { sun: cast(draws, "shadows"), local: cast(draws, "localShadows") };
  };
  return {
    node: (name: string): GameObject => world.activeScene!.children.find((n: GameObject) => n.name === name)!,
    frame,
    /** Frames until nothing is waited for and no kept map was drawn for a while: every frame's draws into the maps. */
    async settle(): Promise<{ sun: Cast; local: Cast }[]> {
      const seen = [];
      for (let quiet = 0; quiet < 12; ) {
        if (seen.length === 1500) throw new Error("the maps did not settle");
        const drawn = await frame();
        seen.push(drawn);
        const { bins, ball, others } = drawn.local;
        quiet = seen.length > 10 && host.diagnostics().pipelinesSettled && bins + ball + others === 0 ? quiet + 1 : 0;
      }
      return seen;
    },
  };
}

const NOTHING: Cast = { bins: 0, ball: 0, others: 0 };

describe("the harness's cluster shadows on the core frame (tasks D8b4 and K49)", () => {
  it("clustershadows3d: the cascades draw the balls by their bins and no plain ball, and are kept from then", async () => {
    const f = await start("clustershadows3d", "High", await ball());
    const seen = await f.settle();
    const last = seen.map((drawn) => drawn.sun).filter((sun) => sun.bins + sun.ball + sun.others > 0).at(-1)!;
    // (the floor casts nothing; a mirrored ball is a bin of its own beside the two others')
    expect(last).toMatchObject({ ball: 0, others: 0 });
    expect(last.bins).toBeGreaterThan(0);
    expect(last.bins % 2).toBe(0);
    expect(seen.at(-1)).toEqual({ sun: NOTHING, local: NOTHING });
  }, 120_000);

  it("localshadows3d: with no cluster mesh, the maps are drawn once, by plain meshes alone", async () => {
    const f = await start("localshadows3d", "LocalShadows", new Map());
    const drawn = (await f.settle()).map(({ local }) => local).filter(({ bins, ball, others }) => bins + ball + others > 0);
    expect(drawn).toEqual([{ bins: 0, ball: 0, others: expect.any(Number) }]);
  }, 120_000);

  it("localshadows3d with a cluster mesh by the bulb and one under the hard spot: each map drawn has their bin and no plain ball", async () => {
    const f = await start("localshadows3d", "LocalShadows", await ball());
    for (const name of ["caster-nx", "mover-hard"]) f.node(name).getComponent(MeshRenderer)!.mesh = `asset:${BALL}`;
    const seen = await f.settle();
    // plain while the clusters' kernels and pages are not there
    expect(seen.some(({ local }) => local.ball > 0 && local.bins === 0)).toBe(true);
    // A light that moves has its maps drawn again, and no other's: a view and a draw of the balls' one bin for each of
    // the bulb's faces, and for a spot's map (whichever balls stand in it: the cut of the view leaves out the rest).
    for (const [name, views] of [["Bulb", 6], ["Hard", 1], ["Soft", 1]] as const) {
      f.node(name).transform!.position.x += 0.01;
      const { local } = await f.frame();
      expect({ name, bins: local.bins, ball: local.ball }).toEqual({ name, bins: views, ball: 0 });
      expect(local.others, name).toBeGreaterThan(0);
      expect((await f.frame()).local, name).toEqual(NOTHING);
    }
    // and a camera that moves has none drawn
    f.node("camera").transform!.position.x += 0.5;
    for (let i = 0; i < 3; i++) expect((await f.frame()).local).toEqual(NOTHING);
  }, 120_000);
});
