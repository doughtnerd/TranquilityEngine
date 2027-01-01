/**
 * What the `coreReach*.test.ts` files share (task FX14): a World whose one subject is seen by a camera and casts into
 * the sun's maps, a spot light's map and a point light's six faces, drawn by a `CoreSurface` over the core's
 * null-device build with the engine's parts, so each kind and each surface makes its pipelines and layouts in every
 * pass that draws it. The null device holds a layout, a group, a pipeline's descriptor and what crosses its stages to
 * WebGPU's rules (`native/render/crates/render-null/src/rules.rs`); it compiles no shader, so a fault in a shader's
 * text, or a binding its layout lacks, is not seen here (naga sees those: `render-shader/tests`).
 * {@link CoreReach.refused} reads a refused pipeline where the product does: the core's diagnostics
 * (`CoreHost.diagnostics`), the shader registry's count, and what the console was told. {@link CoreReach.drawn} is the draw log's
 * (`diagnostics().draws`): a draw whose group was refused is only missing from it, which nothing says, so each case asks
 * for both.
 *
 * The World holds nothing to draw but the subject, so every draw but the colour pass's background fill is its own.
 */
import { expect, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_COLOUR, PASS_NAME_GEOMETRY, PASS_NAME_SHADOW_FIRST, PASS_NAME_VIRTUAL_SHADOWS } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { shaderRegistry } from "./shaderRegistry";
import "./parts";

/**
 * The passes that draw a kind's records; the lights' are named by their place, the order {@link CoreReach.start} makes them
 * in. `pages`: the virtual shadow maps', which take the place of the lights' own on the tier `Paged`.
 */
export const PASSES = { geometry: PASS_NAME_GEOMETRY, colour: PASS_NAME_COLOUR, sun: PASS_NAME_SHADOW_FIRST, spot: PASS_NAME_SHADOW_FIRST + 1, point: PASS_NAME_SHADOW_FIRST + 2, pages: PASS_NAME_VIRTUAL_SHADOWS } as const;
export type Pass = keyof typeof PASSES;
export const VIEWS: readonly Pass[] = ["geometry", "colour"];
/** The passes that draw a caster on `tier`. */
export const castersOf = (tier: string): readonly Pass[] => (tier === "Paged" ? ["pages"] : ["sun", "spot", "point"]);
/** The engine's High by its two ways to a shadow: the lights' own maps, and the virtual maps' pages. */
export const BOTH_WAYS = ["High", "Paged"] as const;
/** Every pass that draws a caster seen by the camera on `tier`. */
export const everyOf = (tier: string): readonly Pass[] => [...VIEWS, ...castersOf(tier)];

/** The low bits of a scene pass's key, and of a caster's (`DrawLog.ts`: a key's variant echo). */
export const SCENE = { CUTOUT: 1 << 2, TWO_SIDED: 1 << 3, BASE_MAP: 1 << 4, NORMAL_MAP: 1 << 5, METAL_ROUGHNESS_MAP: 1 << 6, EMISSIVE_MAP: 1 << 7, VERTEX_COLOR: 1 << 8, GREEN_DOWN: 1 << 9 } as const;
export const CASTER = { CUTOUT: 1 << 1, FADE: 1 << 3, TURN: 1 << 4, DOUBLE_SIDED: 1 << 6, MIRRORED: 1 << 7, SPLIT: 1 << 9 } as const;

type Files = Record<string, unknown>;

/** `bytes` in base64, for a data URL. (No `Buffer`: the engine's files are built without Node's types.) */
function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]!);
  return btoa(text);
}

/** A 4 × 4 image whose alpha is a chequer, as a file of the project. */
export async function image(): Promise<string> {
  const data = Uint8Array.from({ length: 64 }, (_, i) => (i % 4 === 3 ? ((i >> 2) + (i >> 4)) % 2 * 255 : 40 + i));
  return `data:image/png;base64,${base64(await encodePng({ width: 4, height: 4, channels: 4, depth: 8, data }))}`;
}

/** The file of a material: `fields` over the format's defaults. */
export const material = (fields: Files): Files => ({ format: "myco.material@1", ...fields });

const node = (id: string, type: string, extra: Files = {}): Files => ({ id, type, position: [0, 0], ...extra });
/** A shader graph's file: `edges` as "from>to", `inputs` the output node's. */
export const graph = (nodes: readonly Files[], edges: readonly string[], extra: Files = {}, inputs: Files = {}): Files => ({
  format: "myco.shadergraph@1",
  nodes: [node("output", "output", { inputs }), ...nodes],
  edges: edges.map((e) => ({ from: e.split(">")[0], to: e.split(">")[1] })),
  ...extra,
});
/** A graph with all a graph brings of its own: a value, a texture (`a.png`), vertices pushed along their normals; `clipped`: cut out by the texture, two-sided. */
export const waves = (clipped: boolean): Files =>
  graph(
    [node("Gain", "property", { settings: { property: "Gain" } }), node("Map", "property", { settings: { property: "Map" } }), node("map", "sampleTexture"), node("n", "normal", { settings: { space: "object" } }), node("push", "multiply")],
    ["Map.out>map.texture", "map.rgb>output.baseColor", "n.out>push.a", "Gain.out>push.b", "push.out>output.vertexOffset", ...(clipped ? ["map.a>output.alpha"] : [])],
    { properties: [{ name: "Gain", type: "float", value: 0.1 }, { name: "Map", type: "texture", value: "a.png" }], ...(clipped ? { doubleSided: true } : {}) },
    clipped ? { alphaClip: 0.4 } : {},
  );

/**
 * A glTF of one upright quad, 1 m wide, with every stream `having` names beside its positions, normals and UV set. Its
 * own surface is two-sided; with `map` (an image's URL) it is a cutout by that image, which is its normal map too.
 */
export function quad(having: readonly ("tangents" | "uv2" | "colours")[] = [], map?: string): string {
  const four = (values: readonly number[]): number[] => [0, 1, 2, 3].flatMap(() => [...values]);
  const streams = [
    { name: "POSITION", type: "VEC3", values: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0] },
    { name: "NORMAL", type: "VEC3", values: four([0, 0, 1]) },
    { name: "TEXCOORD_0", type: "VEC2", values: [0, 1, 1, 1, 1, 0, 0, 0] },
    ...(having.includes("tangents") ? [{ name: "TANGENT", type: "VEC4", values: four([1, 0, 0, 1]) }] : []),
    ...(having.includes("uv2") ? [{ name: "TEXCOORD_1", type: "VEC2", values: [0, 0, 1, 0, 1, 1, 0, 1] }] : []),
    ...(having.includes("colours") ? [{ name: "COLOR_0", type: "VEC4", values: four([1, 0.5, 0.25, 1]) }] : []),
  ];
  const parts = [...streams.map((s) => new Uint8Array(new Float32Array(s.values).buffer)), new Uint8Array(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer)];
  const bin = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) bin.set(p, (offset += p.length) - p.length);
  offset = 0;
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Quad", mesh: 0 }],
    meshes: [{ name: "Quad", primitives: [{ attributes: Object.fromEntries(streams.map((s, i) => [s.name, i])), indices: streams.length, material: 0 }] }],
    materials: [{ name: "Quad", doubleSided: true, ...(map === undefined ? {} : { alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0 } }) }],
    ...(map === undefined ? {} : { textures: [{ source: 0 }], images: [{ uri: map }] }),
    accessors: [
      ...streams.map((s, i) => ({ bufferView: i, componentType: 5126, count: 4, type: s.type, ...(i === 0 ? { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] } : {}) })),
      { bufferView: streams.length, componentType: 5123, count: 6, type: "SCALAR" },
    ],
    bufferViews: parts.map((p) => ({ buffer: 0, byteOffset: (offset += p.length) - p.length, byteLength: p.length })),
    buffers: [{ uri: `data:application/octet-stream;base64,${base64(bin)}`, byteLength: bin.length }],
  };
  return `data:model/gltf+json;base64,${base64(new TextEncoder().encode(JSON.stringify(gltf)))}`;
}

/** A renderer of `mesh` at `x`, half a metre up at the World's middle (of `parent`, when it has one), with `props` of its own. */
export function renderer(mesh: string, props: Files = {}, x = 0, parent: GameObject | null = null): MeshRenderer {
  const node = GameObject.create(mesh, { parent });
  node.transform!.position.set(x, 0.5, 0);
  return node.addBehavior(MeshRenderer, { mesh, ...props } as never) as MeshRenderer;
}

const defaults = parseGraphics(undefined).graphics;

/** One started surface and what it drew. */
export class CoreReach {
  world!: World;
  host!: CoreHost;
  private engine!: Engine;
  private surface: CoreSurface | null = null;
  private readonly offs: (() => void)[] = [];
  private readonly tier = Graphics.quality;
  private seen: CoreDraw[] = [];
  /** How often the last frames of {@link settle} left a material's row out for a block or a texture not there. */
  private leftOut = 0;

  /**
   * A World on tier `tier` (a tier of the engine's whose lights have shadow maps of their own, no virtual ones; or `Paged`:
   * High as the engine has it, its shadows in the virtual maps' pages; `Plain`: High with one cascade, whose sun has a
   * plain map; or `Shadowless`: High with no shadows) over a project of `files`: the camera, the lights
   * unless `lights` is false, a first frame, then `place`'s subject.
   */
  async start(tier: string, files: Files, place: () => void | Promise<void>, lights = true): Promise<this> {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
    // (the page's decoder asks that the platform has one; `image`'s PNG, with its alpha, is decoded by the engine's own codec)
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no platform decoder in Node")));
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.scene.json": { format: "myco.scene@1", nodes: [] }, ...files }));
    Material._resetShared();
    this.engine = await Engine.create({ headless: true });
    // (after the engine is made, which sets the project's own tiers and default)
    const high = defaults.tiers.find((t) => t.name === "High")!;
    Graphics._configure({ ...defaults, tiers: [...defaults.tiers.map((t) => ({ ...t, virtualShadows: false })), { ...high, name: "Paged" }, { ...high, name: "Plain", shadowCascades: 1, virtualShadows: false }, { ...high, name: "Shadowless", shadows: "off", virtualShadows: false }] });
    expect(Graphics._apply(tier)).toBe(true);
    await SceneManager.load("s.scene.json");
    this.offs.push(registerRowWriter(() => (context): RowWriter => {
      this.host = context.host;
      return { sync() {} };
    }));
    const camera = GameObject.create("camera");
    camera.transform!.position.set(0, 0.5, -5);
    camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    if (lights) this.lights();
    this.world = World.require();
    const dom = { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
    this.surface = new CoreSurface(dom, this.world.settings, "runtime", { device: "null" });
    expect(await this.surface.started).toBe(true);
    await this.frames(1);
    await place();
    await this.redraw();
    return this;
  }

  /** The three lights that cast, in the order their passes are named by. */
  private lights(): void {
    const light = (name: string, position: readonly [number, number, number], angles: readonly [number, number, number], props: Files): void => {
      const node = GameObject.create(name);
      node.transform!.position.set(...position);
      node.transform!.eulerAngles = [...angles];
      node.addBehavior(Light, { castShadows: true, ...props } as never);
    };
    light("sun", [0, 0, 0], [0.9, -0.5, 0], { type: "directional", sun: true });
    light("spot", [0, 4, 0], [Math.PI / 2, 0, 0], { type: "spot", spotAngle: 90, range: 8 });
    light("point", [0, 1.5, -2], [0, 0, 0], { type: "point", range: 8 });
  }

  /** `n` frames; their draws are kept with those before. */
  async frames(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.world.advanceClock(1 / 60);
      this.surface!.sync(this.world);
      this.surface!.render(this.world);
      await new Promise((done) => setTimeout(done, 1));
      this.seen.push(...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[]));
    }
  }

  /**
   * One frame as a game's loop makes it: the engine stepped by `seconds` of real time (its real clock moves by them,
   * the World's own by them at its time scale), then drawn. {@link frames} moves the World's clock alone.
   */
  async stepped(seconds: number): Promise<void> {
    this.engine.step(seconds);
    this.surface!.sync(this.world);
    this.surface!.render(this.world);
    await new Promise((done) => setTimeout(done, 1));
    this.seen.push(...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[]));
  }

  /**
   * `n` frames of the World drawn and not stepped, as the engine draws one whose surface is getting ready for changed
   * graphics settings (`World._idleFrame`), and one that is held or activating: `Time.frameCount` stands still.
   */
  async idle(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      this.world._idleFrame(1 / 60, this.surface!, true);
      await new Promise((done) => setTimeout(done, 1));
      this.seen.push(...((this.surface!.diagnostics().draws ?? []) as readonly CoreDraw[]));
    }
  }

  /** Frames until nothing is left to make: the subject's files read, its pipelines made, and drawn with them. */
  async settle(): Promise<void> {
    for (let i = 0, quiet = 0; i < 200 && (i < 24 || quiet < 8); i++) {
      await this.frames(1);
      quiet = this.host.diagnostics().pipelinesSettled ? quiet + 1 : 0;
    }
    expect(this.host.diagnostics().pipelinesSettled).toBe(true);
    // (the registry counts a row each frame it waits for a texture of its own; settled, none may wait any longer)
    const registry = shaderRegistry(this.host), before = registry.refusals();
    await this.frames(2);
    this.leftOut = registry.refusals() - before;
  }

  /**
   * Settles, forgets the draws so far (a cutout is drawn solid until its texture is there), and has every shadow map
   * drawn again (each light moves a little: a map is kept while nothing changes): what is drawn from here on is the
   * subject as it is.
   */
  async redraw(): Promise<void> {
    await this.settle();
    this.forget();
    for (const light of GameObject.findObjectsOfType(Light)) {
      const transform = light.node.transform!, { x, y, z } = transform.position;
      if (light.type === "directional") transform.rotateX(0.01);
      else transform.position.set(x + 0.01, y, z);
    }
    await this.settle();
  }

  /** Forgets the draws so far. */
  forget(): void {
    this.seen = [];
  }

  /** The subject's draws so far in `pass`. */
  drawn(pass: Pass): readonly CoreDraw[] {
    // (not the colour pass's background, nor the pages' clearing and composing, whose keys are of no kind's table)
    const fill = (d: CoreDraw): boolean => (pass === "colour" && !d.indexed && d.count === 3) || (pass === "pages" && (d.pipelineKey & 0xffffff) <= 0x3ff);
    return this.seen.filter((d) => d.passName === PASSES[pass] && !fill(d));
  }

  /** Which of the passes drew the subject, in {@link PASSES}' order. */
  reached(): Pass[] {
    return (Object.keys(PASSES) as Pass[]).filter((pass) => this.drawn(pass).length > 0);
  }

  /** The pipelines `pass` drew the subject with (their keys). */
  pipelines(pass: Pass): number[] {
    return [...new Set(this.drawn(pass).map((d) => d.pipelineKey))];
  }

  /** Whether some pipeline `pass` drew the subject with has all of `bits` ({@link SCENE}'s or {@link CASTER}'s). */
  drewWith(pass: Pass, bits: number): boolean {
    return this.pipelines(pass).some((key) => (key & bits) === bits);
  }

  /** Everything the core says was refused, by where it says it; empty when nothing was. */
  refused(): string[] {
    const d = this.host.diagnostics(), out: string[] = [];
    for (const count of ["errorsReported", "errorsLost", "dispatchesRefused", "hostRefusals"] as const) if (d[count] !== 0) out.push(`${count} ${d[count]}`);
    if (this.leftOut !== 0) out.push(`material rows still left out: ${this.leftOut}`);
    for (const call of vi.mocked(console.error).mock.calls) out.push(String(call[0]));
    for (const call of vi.mocked(console.warn).mock.calls) if (/render core reported|threw or trapped|refused|not registered|cannot|can't|could not/.test(String(call[0]))) out.push(String(call[0]));
    return out;
  }

  /** Disposes the surface and puts everything {@link start} set back. */
  end(): void {
    this.surface?.dispose();
    for (const off of this.offs.splice(0)) off();
    Graphics._configure(defaults);
    Graphics._apply(this.tier);
    Material._resetShared();
    Assets.clearSources();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}
