// The core frame's occlusion rows (task D11c of milestone CM4): what a World's cameras and the tier say to the core of
// ambient occlusion and contact shadows, frame by frame. Driven through a surface on the null device, with this writer
// registered as `parts.ts`' line registers it, beside the World's own rows, so the view a record names is held against
// the rows the core planned. What the core makes of it is `render-core/tests/kinds_occlusion.rs`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { PostProcessing } from "../../components";
import { AMBIENT_OCCLUSION, TIER_FLAGS, VIEW_PARAMS } from "../abi";
import type { FrameInputs } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter } from "./hooks";
import { occlusionRows } from "./occlusionRows";
import { worldRows } from "./worldRows";

vi.mock("./parts", () => ({}));

interface Said {
  tier: number;
  /** Each record: the depth of the camera the view it names was planned for, and its fields. */
  records: { depth: number; view: number; intensity: number; radius: number; ratio: number; samples: number }[];
}

let world: World, surface: CoreSurface, said: Said;
const removers: (() => void)[] = [];

function read(settings: FrameInputs): Said["records"] {
  const { data, length } = settings.records!, f = AMBIENT_OCCLUSION.fields, out: Said["records"] = [];
  for (let at = 0; at < length; at += Math.ceil(AMBIENT_OCCLUSION.stride / 8) * 8) {
    expect([data.getUint16(at, true), data.getUint16(at + 2, true)]).toEqual([AMBIENT_OCCLUSION.opcode, AMBIENT_OCCLUSION.version]);
    const float = (field: { offset: number }): number => data.getFloat32(at + field.offset, true);
    out.push({ depth: NaN, view: data.getUint32(at + f.view.offset, true), intensity: float(f.intensity), radius: float(f.radius), ratio: float(f.ratio), samples: data.getUint16(at + f.samples.offset, true) });
  }
  return out;
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource({ has: (path) => path === "s.json", get: () => ({ format: "myco.scene@1", nodes: [] }) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  removers.push(
    registerRowWriter(() => worldRows),
    registerRowWriter(() => occlusionRows),
    registerRowWriter(() => ({ host }) => ({
      sync() {},
      prepare(_, settings) {
        said = { tier: settings.tierFlags ?? 0, records: read(settings) };
      },
      apply() {
        const views = host.table(VIEW_PARAMS);
        for (const record of said.records) record.depth = depths.get(views.owner[record.view]!) ?? NaN;
      },
    })),
  );
  world = World.require();
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  depths.clear();
  Graphics.quality = "High";
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const depths = new Map<number, number>();

function camera(depth: number, post: Partial<PostProcessing> | null, values: Partial<Camera> = {}): { camera: Camera; post: PostProcessing | null } {
  const node = GameObject.create(`camera ${depth}`);
  depths.set(node.entity, depth);
  const made = node.addBehavior(Camera, { projection: "perspective", depth, ...values } as never) as unknown as Camera;
  return { camera: made, post: post && (node.addBehavior(PostProcessing, post as never) as unknown as PostProcessing) };
}

function frame(): Said {
  surface.sync(world);
  surface.render(world);
  return said;
}

const { AMBIENT_OCCLUSION: OCCLUSION, CONTACT_SHADOWS: CONTACT } = TIER_FLAGS;

describe("the core frame's occlusion rows (task D11c)", () => {
  it("writes a camera's occlusion as its component and the tier have it", () => {
    const { post } = camera(0, { ambientOcclusion: true });
    // the component's defaults, and the High tier's 16 samples at half the size
    expect(frame().records).toEqual([{ depth: 0, view: 0, intensity: 2, radius: 1, ratio: 0.5, samples: 16 }]);
    expect(said.tier & (OCCLUSION | CONTACT)).toBe(OCCLUSION | CONTACT);
    Object.assign(post!, { aoIntensity: 0.5, aoRadius: 0.25 });
    expect(frame().records).toMatchObject([{ intensity: 0.5, radius: 0.25 }]);
    Graphics.quality = "Ultra";
    expect(frame().records).toMatchObject([{ samples: 32 }]);
  });

  it("writes none for a camera without it: no component, one that is off, or a switch that is", () => {
    camera(0, null);
    camera(1, { ambientOcclusion: false });
    camera(2, { ambientOcclusion: true, enabled: false });
    expect(frame().records).toEqual([]);
    expect(said.tier & OCCLUSION).toBe(OCCLUSION);
  });

  it("names each view by the row the core plans it in, whatever order the cameras were made in", () => {
    // equal depths keep the World's order; a render texture's camera and one that is off have no row
    camera(5, { ambientOcclusion: true, aoRadius: 5 });
    camera(3, { ambientOcclusion: true }, { targetTexture: "screen.rt" });
    camera(-2, { ambientOcclusion: true, aoRadius: 2 });
    camera(0.1, null);
    camera(-7, { ambientOcclusion: true }).camera.enabled = false;
    camera(0.1, { ambientOcclusion: true, aoRadius: 1 });
    const { records } = frame();
    expect(records.map((r) => [r.radius, r.view, r.depth])).toEqual([[5, 3, 5], [2, 0, -2], [1, 2, 0.1]]);
  });

  it("says nothing on a tier that runs neither", () => {
    camera(0, { ambientOcclusion: true });
    Graphics.quality = "Low";
    const tier = Graphics.tier;
    expect([tier.ambientOcclusion, tier.contactShadows]).toEqual(["off", false]);
    expect(frame().records).toEqual([]);
    expect(said.tier & (OCCLUSION | CONTACT)).toBe(0);
  });

  it("allocates nothing in a steady frame", async () => {
    camera(1, { ambientOcclusion: true });
    camera(0, { ambientOcclusion: true });
    for (let i = 0; i < 20; i++) frame();
    expect(await steadyAllocations(/occlusionRows\.ts|frameCameras/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});
