/**
 * The expected view rows of `plan_views` (task B16), written by the engine's own `planFrame()`
 * (`src/engine/render/framePlan.ts`) and `cameraView()` (`src/engine/render/visibility/views.ts`) over seeded cases.
 * `generate.mjs` bundles this file and writes what {@link vectors} returns to `vectors.txt`; the Rust test
 * `render-plan/tests/plan_frame.rs` reads it and must produce the same rows.
 *
 * Each case is given twice from one description: as `planFrame()`'s input (`FrameCamera`s whose `camera` is a camera
 * object `cameraView()` reads) and as the `ViewRequest` records and `FrameSettings` words the core reads. Every number
 * a request carries as an `f32` is chosen to be an `f32` already (and a camera's field of view in degrees so that the
 * engine's `fieldOfView × π / 180` is that `f32` exactly), so both sides read the same values.
 *
 * What is `planFrame()`'s and what is the core's own rule, line by line in `vectors.txt`:
 * - the views, their order, `clear`, `backdrop`, `rect`, the flags `UI_SCREEN`, `UI_PREVIEW`, `OVERLAY`,
 *   `EDITOR_CONTENT`, and which post settings a view takes: `planFrame()`'s output, mapped to rows;
 * - `post`: the id of the camera whose settings `planFrame()` resolved (checked by resolving each candidate as the
 *   host would, the scene view's change included, and requiring exactly one to equal `planFrame()`'s);
 * - `MAIN` (the first canvas view: `canvasCameras()[0]`) and `ORTHOGRAPHIC`: the renderer's reading of the plan;
 * - `width`, `height`: the core's drawn size (rectangle × target, rounded; the texture's; the preview's), which
 *   `cameraView()` is then given, so `view_projection` and `planes` are `cameraView()`'s for that size, to the bit;
 * - a limit case keeps `planFrame()`'s first rows (the core writes at most the view table's rows).
 *
 * Floats are written as the hexadecimal bits of their `f32` (8 digits), or of their `f64` (16 digits, the `tan` lines).
 */
import { defaultGraphics } from "../../../../src/engine/core/graphics";
import type { Camera } from "../../../../src/engine/render/components";
import { planFrame, type FrameCamera, type FrameInput, type PlannedView, type Rgb, type ViewRect } from "../../../../src/engine/render/framePlan";
import { resolvePostEffects, type PostSettings } from "../../../../src/engine/render/postEffects";
import { cameraView } from "../../../../src/engine/render/visibility/views";

const tier = defaultGraphics().tiers.find((t) => t.name === "High")!;

// The layout's values (`render-abi`, revision 6).
const VIEW_KIND = { camera: 0, texture: 1, scene: 2, preview: 3 } as const;
const REQUEST_FLAGS = { EDIT_MODE: 1 << 0, BACKGROUND: 1 << 1, POST: 1 << 2, PREVIEW_UI: 1 << 3 } as const;
const VIEW_FLAGS = { MAIN: 1 << 0, UI_SCREEN: 1 << 2, UI_PREVIEW: 1 << 3, OVERLAY: 1 << 4, EDITOR_CONTENT: 1 << 5, ORTHOGRAPHIC: 1 << 6 } as const;
const FRAME_FLAGS = { SCENE_VIEW: 1 << 4, OVERLAY: 1 << 5 } as const;
const FOG_AFFECTS_SKYBOX = 1 << 1;

const f32 = Math.fround;
const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);
/** An f32's bits, 8 hexadecimal digits. */
function hex(x: number): string {
  F32[0] = x;
  return U32[0]!.toString(16).padStart(8, "0");
}
function hex64(x: number): string {
  F64[0] = x;
  return U64[0]!.toString(16).padStart(16, "0");
}
const hexes = (xs: ArrayLike<number>): string => Array.from(xs, hex).join(" ");

/** A camera of a case. */
interface Cam {
  name: string;
  depth?: number;
  rect?: ViewRect;
  /** A render texture: its id and size. */
  texture?: { id: number; width: number; height: number };
  background?: Rgb;
  /** Its post settings' id (distinct values each, so a resolved post names its camera). */
  post?: number;
  editMode?: boolean;
  /** Its node is in the editor's scene view (`VIEW_KIND_SCENE`); a writer's choice, which the planner carries. */
  sceneKind?: boolean;
  orthographic?: boolean;
  fovDegrees?: number;
  orthoSize?: number;
  near?: number;
  far?: number;
  position?: [number, number, number];
  /** Yaw about +Y, pitch about +X, roll about +Z, radians. */
  rotation?: [number, number, number];
  /** A scale on the node, which `cameraView()` normalises away. */
  scale?: [number, number, number];
  layerMask?: number;
}

interface Case {
  name: string;
  cameras: Cam[];
  canvas?: [number, number];
  clear?: Rgb;
  skyFog?: { color: Rgb; amount: number } | null;
  sceneView?: boolean;
  overlay?: boolean;
  preview?: { camera: string; rect: ViewRect; aspect: number; ui: boolean } | null;
  /** The view table's rows. */
  capacity?: number;
  /** Request indices written with a header that is not a `ViewRequest`'s. */
  bad?: number[];
  /** Extra requests past the cameras, to go over the per-call limit: the expected status is `BadArgument`. */
  tooMany?: boolean;
}

const rgb = (r: number, g: number, b: number): Rgb => [f32(r), f32(g), f32(b)];
const rect = (x: number, y: number, w: number, h: number): ViewRect => ({ x: f32(x), y: f32(y), width: f32(w), height: f32(h) });
const FULL = rect(0, 0, 1, 1);

function postSettings(id: number): PostSettings {
  return {
    enabled: true, toneMapping: "aces", exposure: 1 + id / 8, bloom: true, bloomIntensity: 1, bloomThreshold: 1, bloomRadius: 1,
    ambientOcclusion: false, aoIntensity: 1, aoRadius: 1, brightness: 0, contrast: 0, saturation: 0, hue: 0, lut: "", lutIntensity: 1,
    vignette: id % 2 === 1, vignetteDarkness: 0.5, vignetteOffset: 0.5, depthOfField: true, focusDistance: 10, focusRange: 5, bokehScale: 1,
    chromaticAberration: false, chromaticAberrationAmount: 0, motionBlur: true, motionBlurIntensity: 0.5, motionBlurSamples: 16,
    screenSpaceReflections: false, ssrIntensity: 1, ssrMaxDistance: 50, ssrThickness: 0.5, screenSpaceGI: false, ssgiIntensity: 1, ssgiRadius: 5,
  } as PostSettings;
}

/**
 * Degrees `d` near `degrees` with `(d × π) / 180` an f32 exactly (the request's `fov_y`), and that f32: the f32 nearest
 * `degrees` in radians, or the next ones out, until one is the engine's conversion of some double.
 */
function fovOf(degrees: number): { degrees: number; radians: number } {
  const nearest = f32((degrees * Math.PI) / 180);
  for (let j = 0; j < 64; j++) {
    for (const radians of [f32(nearest * (1 + j * 2 ** -23)), f32(nearest * (1 - j * 2 ** -23))]) {
      const d = (radians * 180) / Math.PI;
      const step = d * 2 ** -53;
      for (let k = 0; k < 256; k++) {
        for (const c of [d + k * step, d - k * step]) if ((c * Math.PI) / 180 === radians) return { degrees: c, radians };
      }
    }
  }
  throw new Error(`no degrees near ${degrees} give an f32 of radians exactly`);
}

/** A node's world matrix (column-major, f32): rotation yaw · pitch · roll, then scale, at `position`. */
function worldOf(cam: Cam): Float32Array {
  const [yaw, pitch, roll] = cam.rotation ?? [0, 0, 0];
  const [sx, sy, sz] = cam.scale ?? [1, 1, 1];
  const cy = Math.cos(yaw), sy_ = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  // R = Ry(yaw) · Rx(pitch) · Rz(roll), columns are the node's right, up and forward.
  const ry = [cy, 0, -sy_, 0, 1, 0, sy_, 0, cy];
  const rx = [1, 0, 0, 0, cp, sp, 0, -sp, cp];
  const rz = [cr, sr, 0, -sr, cr, 0, 0, 0, 1];
  const mul = (a: number[], b: number[]): number[] => {
    const o = new Array<number>(9).fill(0);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) o[c * 3 + r]! += a[k * 3 + r]! * b[c * 3 + k]!;
    return o;
  };
  const r = mul(mul(ry, rx), rz);
  const p = cam.position ?? [0, 0, 0];
  return new Float32Array([r[0]! * sx, r[1]! * sx, r[2]! * sx, 0, r[3]! * sy, r[4]! * sy, r[5]! * sy, 0, r[6]! * sz, r[7]! * sz, r[8]! * sz, 0, p[0], p[1], p[2], 1]);
}

/** What `cameraView()` reads of a camera, from one case camera: identity for `planFrame()` too. */
interface FakeCamera {
  name: string;
  targetTexture: string;
  projection: "perspective" | "orthographic";
  fieldOfView: number;
  near: number;
  far: number;
  occlusionCulling: boolean;
  gameObject: { id: string; transform: object; world: { worldMatrix(e: number): Float32Array }; entity: number };
  _effectiveOrthographicSize(heightPx?: number): number;
}

function fakeCamera(cam: Cam, entity: number): FakeCamera {
  const matrix = worldOf(cam);
  const orthoSize = f32(cam.orthoSize ?? 5);
  return {
    name: cam.name,
    targetTexture: cam.texture ? `t${cam.texture.id}.rendertexture.json` : "",
    projection: cam.orthographic ? "orthographic" : "perspective",
    fieldOfView: fovOf(cam.fovDegrees ?? 60).degrees,
    near: f32(cam.near ?? 0.1),
    far: f32(cam.far ?? 1000),
    occlusionCulling: true,
    gameObject: { id: `node${entity}`, transform: {}, world: { worldMatrix: () => matrix }, entity: 0 },
    _effectiveOrthographicSize: () => orthoSize,
  };
}

/** The key hash a case gives camera `i`, and the preview's. */
const keyOf = (i: number): number => (0x1000_0000 + i * 7919) >>> 0;
const PREVIEW_KEY = 0x7777_0001;

function caseText(c: Case): string {
  const [cw, ch] = c.canvas ?? [1920, 1080];
  const clear = c.clear ?? rgb(0.1, 0.2, 0.3);
  const skyFog = c.skyFog ? { color: c.skyFog.color.map(f32) as unknown as Rgb, amount: f32(c.skyFog.amount) } : null;
  const fakes = c.cameras.map((cam, i) => fakeCamera(cam, i + 1));
  // A request the core cannot read is no camera of planFrame's.
  const listed = c.cameras.map((_, i) => !c.bad?.includes(i));
  const frameCameras: FrameCamera[] = c.cameras.flatMap((cam, i): FrameCamera[] => (listed[i] ? [{
    camera: fakes[i] as unknown as Camera,
    depth: f32(cam.depth ?? 0),
    rect: cam.rect ?? FULL,
    target: fakes[i]!.targetTexture,
    background: cam.background ?? null,
    post: cam.post === undefined ? null : postSettings(cam.post),
    editMode: cam.editMode ?? false,
  }] : []));
  const previewIndex = c.preview ? c.cameras.findIndex((cam) => cam.name === c.preview!.camera) : -1;
  const previewCamera = c.preview ? (previewIndex >= 0 ? (fakes[previewIndex] as unknown as Camera) : ({ name: "ghost" } as unknown as Camera)) : null;
  const input: FrameInput = {
    cameras: frameCameras,
    clearColor: clear,
    skyFog,
    tier,
    sceneView: c.sceneView ?? false,
    overlay: c.overlay ?? false,
    preview: c.preview ? { camera: previewCamera!, rect: c.preview.rect, aspect: f32(c.preview.aspect), ui: c.preview.ui } : null,
  };
  const plan = planFrame(input);

  const lines: string[] = [`case ${c.name}`, `capacity ${c.capacity ?? 32}`];
  const fogFlags = skyFog ? FOG_AFFECTS_SKYBOX : 0;
  const frameFlags = (c.sceneView ? FRAME_FLAGS.SCENE_VIEW : 0) | (c.overlay ? FRAME_FLAGS.OVERLAY : 0);
  lines.push(
    `frame flags ${frameFlags} clear ${hexes([...clear, 0])} fog_flags ${fogFlags} fog_color ${hexes(skyFog ? [...skyFog.color, 0] : [0, 0, 0, 0])} fog_amount ${hex(skyFog ? skyFog.amount : 0)}`,
  );

  // The requests: one a camera, in the cameras' order, then the preview's.
  const requestLine = (i: number, r: { key: number; owner: number; target: number; post: number; layer: number; kind: number; projection: number; flags: number; tw: number; th: number; depth: number; aspect: number; fov: number; ortho: number; near: number; far: number; rect: ViewRect; background: Rgb; world: Float32Array }): string =>
    `request ${c.bad?.includes(i) ? "bad" : "ok"} key ${r.key} owner ${r.owner} target ${r.target} post ${r.post} layer ${r.layer >>> 0} kind ${r.kind} projection ${r.projection} flags ${r.flags} tw ${r.tw} th ${r.th} depth ${hex(r.depth)} aspect ${hex(r.aspect)} fov ${hex(r.fov)} ortho ${hex(r.ortho)} near ${hex(r.near)} far ${hex(r.far)} rect ${hexes([r.rect.x, r.rect.y, r.rect.width, r.rect.height])} background ${hexes([...r.background, 0])} world ${hexes(r.world)}`;
  const cameraRequest = (i: number) => {
    const cam = c.cameras[i]!, fake = fakes[i]!;
    const flags = (cam.editMode ? REQUEST_FLAGS.EDIT_MODE : 0) | (cam.background ? REQUEST_FLAGS.BACKGROUND : 0) | (cam.post !== undefined ? REQUEST_FLAGS.POST : 0);
    return {
      key: keyOf(i), owner: i + 1, target: cam.texture?.id ?? 0, post: cam.post ?? 0, layer: cam.layerMask ?? -1,
      kind: cam.texture ? VIEW_KIND.texture : cam.sceneKind ? VIEW_KIND.scene : VIEW_KIND.camera,
      projection: cam.orthographic ? 1 : 0, flags, tw: cam.texture?.width ?? cw, th: cam.texture?.height ?? ch,
      depth: f32(cam.depth ?? 0), aspect: 0, fov: fovOf(cam.fovDegrees ?? 60).radians, ortho: f32(cam.orthoSize ?? 5),
      near: fake.near, far: fake.far, rect: cam.rect ?? FULL, background: cam.background ?? rgb(0, 0, 0), world: fake.gameObject.world.worldMatrix(0),
    };
  };
  const requests = c.cameras.map((_, i) => cameraRequest(i));
  if (c.preview) {
    const base = previewIndex >= 0 ? cameraRequest(previewIndex) : { ...cameraRequest(0), owner: 999 };
    requests.push({ ...base, key: PREVIEW_KEY, target: 0, kind: VIEW_KIND.preview, flags: c.preview.ui ? REQUEST_FLAGS.PREVIEW_UI : 0, tw: cw, th: ch, aspect: f32(c.preview.aspect), rect: c.preview.rect });
  }
  if (c.tooMany) while (requests.length <= 32) requests.push({ ...cameraRequest(0), key: keyOf(requests.length) });
  requests.forEach((r, i) => lines.push(requestLine(i, r)));

  if (c.tooMany) {
    lines.push("expect status bad_argument");
    lines.push("end");
    return lines.join("\n");
  }

  const capacity = Math.min(c.capacity ?? 32, 32);
  const rows = plan.slice(0, capacity);
  const refused = c.bad?.length ?? 0;
  lines.push(`expect status ok views ${rows.length} left_out ${plan.length - rows.length} refused ${refused}`);
  const canvasViews = plan.filter((v) => v.output.kind === "canvas");
  for (const v of rows) lines.push(viewLine(c, v, fakes, canvasViews, cw, ch));
  lines.push("end");
  return lines.join("\n");
}

function viewLine(c: Case, v: PlannedView, fakes: FakeCamera[], canvasViews: PlannedView[], cw: number, ch: number): string {
  const i = fakes.indexOf(v.camera as unknown as FakeCamera);
  const cam = c.cameras[i]!, fake = fakes[i]!;
  const ortho = !!cam.orthographic;
  const o = v.output;
  let width: number, height: number, rectOut: ViewRect, kind: number, key: number;
  if (o.kind === "canvas") {
    width = Math.round(o.rect.width * cw);
    height = Math.round(o.rect.height * ch);
    rectOut = o.rect;
    kind = cam.sceneKind ? VIEW_KIND.scene : VIEW_KIND.camera;
    key = keyOf(i);
  } else if (o.kind === "texture") {
    width = cam.texture!.width;
    height = cam.texture!.height;
    rectOut = FULL;
    kind = VIEW_KIND.texture;
    key = keyOf(i);
  } else {
    height = Math.round(o.rect.height * ch);
    width = ortho && o.aspect > 0 ? Math.round(height * o.aspect) : Math.round(o.rect.width * cw);
    rectOut = o.rect;
    kind = VIEW_KIND.preview;
    key = PREVIEW_KEY;
  }
  width = Math.min(width, 65535);
  height = Math.min(height, 65535);
  let flags = ortho ? VIEW_FLAGS.ORTHOGRAPHIC : 0;
  if (o.kind === "canvas" && canvasViews[0] === v) flags |= VIEW_FLAGS.MAIN;
  if (v.ui === "screen") flags |= VIEW_FLAGS.UI_SCREEN;
  if (v.ui === "preview") flags |= VIEW_FLAGS.UI_PREVIEW;
  if (v.overlay) flags |= VIEW_FLAGS.OVERLAY;
  if (v.editorContent) flags |= VIEW_FLAGS.EDITOR_CONTENT;

  // Which post settings planFrame resolved: exactly one candidate, resolved as the host does, equals its output.
  const first = canvasViews[0] === v;
  const candidates = [0, ...new Set(c.cameras.filter((x) => x.post !== undefined).map((x) => x.post!))];
  const resolve = (id: number): string => {
    if (id === 0) return JSON.stringify(resolvePostEffects(null, tier, ortho));
    // The host's rule: a SCENE_VIEW frame's first canvas row whose own request has no POST takes the scene post's change.
    const borrowed = !!c.sceneView && o.kind === "canvas" && first && cam.post === undefined;
    const s = postSettings(id);
    return JSON.stringify(resolvePostEffects(borrowed ? { ...s, enabled: true, depthOfField: false, motionBlur: false } : s, tier, ortho));
  };
  const want = JSON.stringify(v.post);
  const matches = candidates.filter((id) => resolve(id) === want);
  if (matches.length !== 1) throw new Error(`${c.name}: the post of ${cam.name} matches ${matches.length} candidates`);

  const view = cameraView(fake as unknown as Camera, width, height);
  const colour = (x: Rgb | null): string => hexes(x ? [x[0], x[1], x[2], 1] : [0, 0, 0, 0]);
  return [
    `view key ${key} kind ${kind} flags ${flags} width ${width} height ${height}`,
    `near ${hex(fake.near)} far ${hex(fake.far)} fov ${hex(fovOf(cam.fovDegrees ?? 60).radians)}`,
    `rect ${hexes([rectOut.x, rectOut.y, rectOut.width, rectOut.height])} clear ${colour(v.clear)} backdrop ${colour(v.backdrop)} post ${matches[0]}`,
    `layer ${(cam.layerMask ?? -1) >>> 0} vp ${hexes(view.viewProjection)} planes ${hexes(view.planes)}`,
  ].join(" ");
}

const CASES: Case[] = [
  { name: "one-camera", cameras: [{ name: "main", position: [0, 1.5, -10] }] },
  { name: "no-camera", cameras: [] },
  { name: "edit-mode-only", cameras: [{ name: "e", editMode: true }], preview: { camera: "e", rect: rect(0.7, 0.05, 0.25, 0.25), aspect: 1.5, ui: true } },
  {
    name: "cameras-with-rects-and-orders",
    cameras: [
      { name: "c", depth: 2, rect: rect(0.5, 0.5, 0.5, 0.5), position: [3, 2, -4], rotation: [0.4, -0.2, 0] },
      { name: "a", depth: 1, rect: rect(0, 0, 0.5, 1), position: [-1, 1, -6], rotation: [-0.3, 0.1, 0.05] },
      { name: "b", depth: 1, rect: rect(0.5, 0, 0.5, 0.5), background: rgb(0.9, 0.1, 0.2), position: [0, 10, 0], rotation: [0, 1.4, 0] },
      { name: "z", depth: -1, position: [0, 0, -20], fovDegrees: 45 },
      { name: "minimap", depth: 5, rect: rect(0.7, 0.7, 0.3, 0.3), orthographic: true, orthoSize: 20, position: [0, 50, 0], rotation: [0, Math.PI / 2, 0], post: 3 },
    ],
  },
  {
    name: "overlay-and-scene-view",
    sceneView: true,
    overlay: true,
    cameras: [
      { name: "editor", editMode: true, post: 7, position: [5, 5, 5], rotation: [-2.3, 0.6, 0] },
      { name: "scene", sceneKind: true, position: [8, 6, -8], rotation: [-0.8, 0.5, 0], fovDegrees: 50 },
      { name: "second", depth: 1, rect: rect(0, 0, 0.25, 0.25), position: [0, 2, 0] },
    ],
  },
  {
    name: "scene-view-own-post-and-background",
    sceneView: true,
    skyFog: { color: [0.8, 0.85, 0.9], amount: 0.375 },
    cameras: [
      { name: "a", post: 2, position: [0, 3, -7] },
      { name: "b", depth: 1, background: rgb(0, 0, 0.25), position: [1, 3, -7] },
    ],
  },
  { name: "scene-view-backdrop", sceneView: true, cameras: [{ name: "a", sceneKind: true, position: [2, 2, -2], rotation: [-0.7, 0.6, 0] }] },
  {
    name: "render-textures",
    skyFog: { color: [1, 1, 1], amount: 0.5 },
    cameras: [
      { name: "t2", depth: 3, texture: { id: 12, width: 512, height: 256 }, position: [0, 4, 0], rotation: [0, Math.PI / 2, 0], post: 4 },
      { name: "main", depth: 0, position: [0, 1, -5] },
      { name: "t1", depth: -2, texture: { id: 11, width: 256, height: 256 }, background: rgb(0.2, 0.4, 0.6), orthographic: true, orthoSize: 3, position: [0, 0, -3] },
      { name: "te", editMode: true, depth: 0, texture: { id: 13, width: 1024, height: 128 }, position: [9, 0, 0], rotation: [-Math.PI / 2, 0, 0] },
    ],
  },
  {
    name: "preview-orthographic-with-aspect",
    cameras: [
      { name: "main", position: [0, 1, -5] },
      { name: "t", texture: { id: 21, width: 128, height: 128 }, position: [0, 9, 0], rotation: [0, 1.5, 0] },
      { name: "p", editMode: true, orthographic: true, orthoSize: 4.5, background: rgb(0, 0, 0), post: 5, position: [2, 2, -9] },
    ],
    skyFog: { color: [0.5, 0.5, 0.5], amount: 0.25 },
    preview: { camera: "p", rect: rect(0.7, 0.05, 0.25, 0.25), aspect: 1.5, ui: true },
  },
  {
    name: "preview-perspective-no-ui",
    cameras: [
      { name: "main", position: [0, 1, -5] },
      { name: "p", editMode: true, fovDegrees: 75, position: [4, 1, -2], rotation: [-0.5, 0, 0] },
    ],
    preview: { camera: "p", rect: rect(0.6, 0.6, 0.3, 0.2), aspect: 1.25, ui: false },
  },
  { name: "preview-of-a-camera-that-draws", cameras: [{ name: "a", position: [0, 0, -1] }], preview: { camera: "a", rect: rect(0.7, 0.05, 0.25, 0.25), aspect: 1, ui: true } },
  { name: "preview-of-a-camera-not-listed", cameras: [{ name: "a", position: [0, 0, -1] }], preview: { camera: "ghost", rect: rect(0.7, 0.05, 0.25, 0.25), aspect: 1, ui: true } },
  { name: "preview-with-nothing-planned", cameras: [{ name: "p", editMode: true }], preview: { camera: "p", rect: rect(0.7, 0.05, 0.25, 0.25), aspect: 1, ui: true } },
  {
    name: "layer-masks",
    cameras: [
      { name: "world", layerMask: 0x7fff_fffe, position: [0, 1, -5] },
      { name: "ui", depth: 1, layerMask: 1 << 5, orthographic: true, orthoSize: 1, position: [0, 0, -1] },
      { name: "editor", depth: 2, layerMask: 1 << 31, position: [0, 3, -3] },
    ],
  },
  {
    name: "limits-capacity",
    capacity: 5,
    cameras: Array.from({ length: 12 }, (_, i): Cam => ({ name: `c${i}`, depth: (i * 7) % 5, rect: rect((i % 4) / 4, Math.floor(i / 4) / 3, 0.25, 1 / 3), position: [i, 1, -5] })),
  },
  {
    name: "limits-thirty-one",
    cameras: Array.from({ length: 31 }, (_, i): Cam => ({ name: `c${i}`, depth: 30 - i, texture: i % 3 === 0 ? { id: 100 + i, width: 64, height: 64 } : undefined, position: [0, i, -5] })),
  },
  { name: "limits-too-many-requests", cameras: [{ name: "a" }], tooMany: true },
  {
    name: "a-record-that-is-not-a-request",
    bad: [1],
    cameras: [
      { name: "a", position: [0, 0, -3] },
      { name: "bad", depth: -5, position: [0, 0, -3] },
      { name: "b", depth: 1, position: [1, 0, -3] },
    ],
  },
  {
    name: "two-dimensions",
    canvas: [1280, 720],
    cameras: [
      { name: "pixel", orthographic: true, orthoSize: 5.625, near: 0.3, far: 100, position: [12.5, -3.25, -10] },
      { name: "hud", depth: 1, orthographic: true, orthoSize: 360, rect: rect(0, 0, 1, 1), background: rgb(0, 0, 0), position: [0, 0, -50] },
    ],
  },
  {
    name: "three-dimensions",
    canvas: [2560, 1440],
    cameras: [
      { name: "wide", fovDegrees: 120, near: 0.05, far: 5000, position: [1000.5, 250.25, -3000.75], rotation: [2.5, -0.4, 0.2], scale: [2, 2, 2] },
      { name: "tele", depth: 1, fovDegrees: 15, rect: rect(0.75, 0, 0.25, 0.25), position: [-4, 1.7, 8], rotation: [3.1, 0.05, -0.1], scale: [1, 3, 0.5] },
      { name: "eighty", depth: 2, fovDegrees: 80, rect: rect(0, 0.75, 0.25, 0.25), position: [0, 0, 0], rotation: [0.0001, 0, 0] },
      { name: "almost-flat", depth: 3, fovDegrees: 170, rect: rect(0.4, 0.4, 0.2, 0.2), near: 1, far: 2, position: [0, 0, 0] },
    ],
  },
];

/** The vectors' text: every case, then `tan` lines (x and `Math.tan(x)`, as f64 bits) over a camera's range. */
export function vectors(): string {
  const parts = [
    "# Written by native/render/testdata/views/generate.mjs from src/engine/render/framePlan.ts (planFrame) and",
    "# src/engine/render/visibility/views.ts (cameraView). Do not edit: run `node native/render/testdata/views/generate.mjs`.",
  ];
  for (const c of CASES) parts.push(caseText(c));
  const tans: string[] = [];
  for (let k = 0; k < 4000; k++) {
    const x = -2.35 + (4.7 * k) / 3999;
    tans.push(`tan ${hex64(x)} ${hex64(Math.tan(x))}`);
  }
  for (const deg of [1, 30, 45, 60, 77.3, 90, 100, 120, 150, 170, 179.9]) {
    const x = fovOf(deg).radians / 2;
    tans.push(`tan ${hex64(x)} ${hex64(Math.tan(x))}`);
  }
  tans.push(`tan ${hex64(1e-30)} ${hex64(Math.tan(1e-30))}`, `tan ${hex64(Math.PI / 2)} ${hex64(Math.tan(Math.PI / 2))}`, `tan ${hex64(-Math.PI / 2)} ${hex64(Math.tan(-Math.PI / 2))}`);
  parts.push(tans.join("\n"));
  return parts.join("\n") + "\n";
}
