// The vectors the core's schedule of the virtual shadow maps is held to (CM4, task D8b2;
// `render-core/src/passes/virtual_shadows/vectors.rs` reads them): what the real TypeScript puts into its buffers over
// frames of seeded scenes, and what `VsmPoolPressure` answers.
//
// The real `createVirtualShadows` runs on a device that keeps its buffers' bytes, driven as `virtualShadowTask.ts` drives
// it: `VsmViewLocals` and `VsmLocalMaps`, then `setMaps`, `encodeFrame` and `markView`. **The core's rows run from the
// top of a view, Babylon's from the bottom**, so a view here is given with its y ray the other way up, and its lights'
// rectangles turned over and moved to where the view stands in its targets (`turned`). Nothing else is changed.
//
// The text, a line each (floats as their f32 bits, integers in decimal, a word of a buffer as hex):
//
//   scene <name> <tier 0 medium, 1 high, 2 ultra>
//   frame <origin x y z> <shadow distance> <dirty boxes> <1: they overflowed>
//   sun <direction> <casters' box>                            only when there is one
//   light <id> <1: point> <position> <direction> <angle> <range> <softness> <normal bias> <line 0 auto 1 first 2 never> <1: sampled>
//   view <id> <rect> <targets> <height> <near> <far> <view matrix> <projection> <view-projection> [<froxels: 3 ints, start, end, doubling>]
//   maps | lights | params (<word> <value>)*                   the words that are not the frame before's
//   pressure (<requested> <failures> <bias>)*
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../../../../src/engine/render/gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../../../../src/engine/render/gpuKernels/webgpu";
import { packContactShadowView } from "../../../../src/engine/render/lights/contactShadowMarch";
import { VIRTUAL_SHADOW_TIERS } from "../../../../src/engine/render/lights/virtualShadowRules";
import { createVirtualShadows, type VsmFroxels, type VsmViewSlot } from "../../../../src/engine/render/vsm/index";
import { PARAMS } from "../../../../src/engine/render/vsm/layout";
import { VsmLocalLights, VsmLocalMaps, VsmViewLocals } from "../../../../src/engine/render/vsm/locals";
import { LOCAL_POSE } from "../../../../src/engine/render/vsm/pageMath";
import { VsmPoolPressure } from "../../../../src/engine/render/vsm/pressure";
import { bits, bitsList, checkOrWrite, Sequence } from "../harness";

const TIERS = ["medium", "high", "ultra"] as const;
const DIRTY_ROOM = 4;

interface Fake extends GpuBuffer {
  label: string;
  bytes: Uint8Array;
}

/** A device whose buffers keep what is written, and commands that write at once. */
function fake() {
  const buffers = new Map<string, Fake>();
  const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} };
  const encoder = { beginComputePass: () => pass, copyBufferToBuffer() {}, copyBufferToTexture() {}, clearBuffer() {}, finish: () => ({}) } as unknown as GpuEncoder;
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => {
      const b = { label, size, bytes: new Uint8Array(size), destroy() {}, mapAsync: () => new Promise(() => {}), getMappedRange: () => new ArrayBuffer(size), unmap() {} } as unknown as Fake;
      buffers.set(label, b);
      return b;
    },
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: unknown) => d,
    createPipelineLayout: (d: unknown) => d,
    createComputePipeline: (d: unknown) => d,
    createBindGroup: (d: unknown) => d,
    createCommandEncoder: () => encoder,
    queue: { writeBuffer() {}, submit() {} },
    lost: new Promise(() => {}),
  } as unknown as GpuDevice;
  const commands: GpuCommands = {
    record: (work) => work(encoder),
    write: (b, offset, bytes) => void (b as Fake).bytes.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset),
    submitted: (done) => done(),
  };
  const words = (label: string): Uint32Array => new Uint32Array(buffers.get(label)!.bytes.buffer as ArrayBuffer);
  return { device, commands, encoder, words };
}

type Vec = [number, number, number];
interface Light {
  id: number;
  point: boolean;
  position: Vec;
  direction: Vec;
  angle: number;
  range: number;
  softness: number;
  normalBias: number;
  line: number;
  sampled: boolean;
}
interface Camera {
  id: number;
  eye: Vec;
  yaw: number;
  pitch: number;
  fov: number;
  orthographic: boolean;
  near: number;
  far: number;
  rect: [number, number, number, number];
  targets: [number, number];
  scale: number;
  froxels: VsmFroxels | null;
}
interface World {
  origin: Vec;
  distance: number;
  sun: Vec | null;
  casters: number[];
  lights: Light[];
  cameras: Camera[];
  dirty: number;
}

const f = Math.fround;
const unit = (v: number[]): Vec => {
  const l = Math.hypot(...v);
  return v.map((x) => f(x / l)) as Vec;
};

/** A left-handed camera's matrices, column-major, as 32-bit floats. */
function matrices(c: Camera) {
  const forward = [Math.sin(c.yaw) * Math.cos(c.pitch), -Math.sin(c.pitch), Math.cos(c.yaw) * Math.cos(c.pitch)];
  const right = [Math.cos(c.yaw), 0, -Math.sin(c.yaw)];
  const up = [forward[1]! * right[2]! - forward[2]! * right[1]!, forward[2]! * right[0]! - forward[0]! * right[2]!, forward[0]! * right[1]! - forward[1]! * right[0]!];
  const dot = (a: number[]) => a[0]! * c.eye[0] + a[1]! * c.eye[1] + a[2]! * c.eye[2];
  const view = [right[0]!, up[0]!, forward[0]!, 0, right[1]!, up[1]!, forward[1]!, 0, right[2]!, up[2]!, forward[2]!, 0, -dot(right), -dot(up), -dot(forward), 1].map(f);
  const aspect = c.rect[2] / c.rect[3];
  const s = c.orthographic ? 1 / 20 : 1 / Math.tan(c.fov / 2);
  const d = 1 / (c.far - c.near);
  const projection = (c.orthographic ? [s / aspect, 0, 0, 0, 0, s, 0, 0, 0, 0, d, 0, 0, 0, -c.near * d, 1] : [s / aspect, 0, 0, 0, 0, s, 0, 0, 0.01, -0.02, c.far * d, 1, 0, 0, -c.near * c.far * d, 0]).map(f);
  const viewProjection = Array.from({ length: 16 }, (_, at) => {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += projection[k * 4 + (at % 4)]! * view[Math.floor(at / 4) * 4 + k]!;
    return f(sum);
  });
  // the inverse of a turn and a move
  const toWorld = [view[0]!, view[4]!, view[8]!, 0, view[1]!, view[5]!, view[9]!, 0, view[2]!, view[6]!, view[10]!, 0, 0, 0, 0, 1];
  for (let k = 0; k < 3; k++) toWorld[12 + k] = f(-(view[k * 4]! * view[12]! + view[k * 4 + 1]! * view[13]! + view[k * 4 + 2]! * view[14]!));
  return { view, projection, viewProjection, toWorld };
}

/** A slot's rectangle from the bottom of a view, as it is from the top of its targets. */
function turned(rect: ArrayLike<number>, [x, y, , height]: Camera["rect"], sampled: boolean): number[] {
  if (sampled) return [0, 0, 0, 0];
  return [x + rect[0]!, y + height - rect[3]!, x + rect[2]!, y + height - rect[1]!];
}

/** A scene's frames: `step` changes the world before each. */
function scene(name: string, tier: number, world: World, frames: number, step: (frame: number, world: World) => void): string[] {
  const out = [`scene ${name} ${tier}`];
  const gpu = fake();
  const settings = VIRTUAL_SHADOW_TIERS[TIERS[tier]!];
  const shadows = createVirtualShadows(gpu.device, gpu.commands, {
    tier: settings,
    capacities: { localLights: 16, casters: 64, dirty: DIRTY_ROOM, bins: 8, views: 4, tiles: 1 << 19 },
    renderOrigin: () => ({ x: world.origin[0], y: world.origin[1], z: world.origin[2] }),
  });
  const lights = new VsmLocalLights();
  const maps = new VsmLocalMaps();
  const locals = new Map<number, VsmViewLocals>();
  const ids = new Map<number, number>();
  const before = { maps: new Uint32Array(0), lights: new Uint32Array(0), params: new Uint32Array(0) };
  let at: Vec = [0, 0, 0];
  for (let n = 0; n < frames; n++) {
    step(n, world);
    lights.clear();
    for (const light of world.lights) {
      const i = lights.add(light.id, light.point ? "point" : "spot");
      lights.poses.set([...light.position, ...light.direction, light.angle, light.range], i * LOCAL_POSE.WORDS);
      lights.softness[i] = light.softness;
      lights.normalBias[i] = light.normalBias;
      lights.methods[i] = light.line;
      lights.sampled[i] = light.sampled ? 1 : 0;
    }
    const cameras = world.cameras.map((c) => ({ c, m: matrices(c) }));
    for (const { c, m } of cameras) {
      if (!locals.has(c.id)) {
        locals.set(c.id, new VsmViewLocals(settings.slots));
        ids.set(c.id, shadows.addView()!);
      }
      const v = m.view;
      locals.get(c.id)!.update(lights, m.viewProjection, [v[2]!, v[6]!, v[10]!, v[14]!, f(c.near), f(c.far)], m.toWorld.slice(12, 15));
    }
    maps.rebase(world.origin[0] - at[0], world.origin[1] - at[1], world.origin[2] - at[2]);
    at = [...world.origin];
    maps.begin();
    for (const { c } of cameras) {
      const own = locals.get(c.id)!;
      for (let s = 0; s < own.slotCount; s++) {
        const i = own.slots[s]!.light < 0 ? -1 : lights.indexOf(own.slots[s]!.light);
        if (i < 0) continue;
        for (let k = 0; k < LOCAL_POSE.WORDS; k++) maps.pose[k] = lights.poses[i * LOCAL_POSE.WORDS + k]!;
        maps.normalBias[0] = lights.normalBias[i]!;
        maps.add(lights.ids[i]!, lights.points[i] ? "point" : "spot");
      }
    }
    maps.end();
    for (let b = 0; b < world.dirty; b++) shadows.dirtyBox([b, 0, 0, b + 1, 1, 1], 0, false);
    shadows.setMaps({
      sun: world.sun ? { direction: world.sun, bounds: world.casters, invalidate: false } : null,
      locals: maps.states,
      localCount: maps.count,
      shadowDistance: world.distance,
      centre: cameras[0]!.m.toWorld.slice(12, 15),
    } as Parameters<typeof shadows.setMaps>[0]);
    shadows.encodeFrame(gpu.encoder);
    const dirty = gpu.words("vsm params")[PARAMS.DIRTY]!;
    out.push(`frame ${world.origin.join(" ")} ${bits(world.distance)} ${dirty} ${world.dirty > DIRTY_ROOM ? 1 : 0}`);
    if (world.sun) out.push(`sun ${bitsList(world.sun)} ${bitsList(world.casters)}`);
    for (const l of world.lights) out.push(`light ${l.id} ${l.point ? 1 : 0} ${bitsList([...l.position, ...l.direction, l.angle, l.range, l.softness, l.normalBias])} ${l.line} ${l.sampled ? 1 : 0}`);
    for (const { c, m } of cameras) {
      const own = locals.get(c.id)!;
      const [, , width, height] = c.rect;
      own.texels(width, height);
      const slots: VsmViewSlot[] = [];
      for (let s = 0; s < own.slotCount; s++) {
        const slot = own.slots[s]!;
        const light = world.lights.find((l) => l.id === slot.light);
        slots.push({ ...slot, rect: turned(slot.rect, c.rect, light?.sampled ?? false) });
      }
      const packed = packContactShadowView({ view: m.view, projection: m.projection, rightHanded: false, near: c.near, far: c.far, width, height }, { count: 0, data: [] } as never, new Float32Array(44));
      const allocated = f(height / f(c.scale));
      const pixel = 2 / (Math.abs(m.projection[5]!) * Math.max(1, allocated));
      shadows.markView(gpu.encoder, ids.get(c.id)!, {
        depth: gpu,
        depthWidth: c.targets[0],
        depthHeight: c.targets[1],
        viewport: c.rect,
        toWorld: m.toWorld,
        rayX: packed.slice(0, 4),
        rayY: [packed[4]!, -packed[5]!, packed[6]!, -packed[7]!],
        eye: m.toWorld.slice(12, 15),
        footprint: c.orthographic ? 0 : pixel,
        footprintBase: c.orthographic ? pixel : 0,
        far: c.far,
        minSize: 0,
        slots,
        slotCount: own.slotCount,
        froxels: c.froxels,
      });
      const g = c.froxels;
      const fog = g ? ` ${g.columns} ${g.rows} ${g.slices} ${bitsList([g.start, g.end, g.distribution])}` : "";
      out.push(`view ${c.id} ${c.rect.join(" ")} ${c.targets.join(" ")} ${bitsList([allocated, c.near, c.far])} ${bitsList([...m.view, ...m.projection, ...m.viewProjection])}${fog}`);
    }
    for (const what of ["maps", "lights", "params"] as const) {
      const now = gpu.words(`vsm ${what}`);
      const changes: string[] = [];
      for (let w = 0; w < now.length; w++) if (now[w] !== (before[what][w] ?? 0)) changes.push(`${w} ${now[w]!.toString(16)}`);
      before[what] = now.slice();
      out.push([what, ...changes].join(" "));
    }
  }
  return out;
}

function spread(r: Sequence, lights: number, points: number): Light[] {
  return Array.from({ length: lights }, (_, i) => ({
    id: i + 2,
    point: i < points,
    position: [r.in(-30, 30), r.in(0, 6), r.in(-30, 30)],
    direction: unit([r.in(-1, 1), r.in(-1, -0.1), r.in(-1, 1)]),
    angle: r.in(0.3, 2.2),
    range: r.in(4, 18),
    softness: i % 3 ? r.in(0, 0.4) : 0,
    normalBias: r.in(0, 0.05),
    line: 0,
    sampled: false,
  }));
}

function camera(id: number, rect: Camera["rect"], over: Partial<Camera> = {}): Camera {
  return { id, eye: [f(1.5), f(1.7), f(-12.25)], yaw: 0.2, pitch: 0.1, fov: 1, orthographic: false, near: f(0.1), far: 400, rect, targets: [1280, 720], scale: 1, froxels: null, ...over };
}

const SUN = unit([0.4, -1, 0.3]);
const CASTERS = [-40, -2, -40, 40, 12, 40];
const world = (over: Partial<World>): World => ({ origin: [0, 0, 0], distance: 150, sun: SUN, casters: CASTERS, lights: [], cameras: [camera(1, [0, 0, 1280, 720])], dirty: 0, ...over });

it("writes the virtual shadow maps' vectors", () => {
  const out: string[] = [];
  const r = new Sequence(8221);

  // a still camera, one that walks over the finest levels' pages, one that is somewhere else at once
  out.push(...scene("the camera", 1, world({}), 10, (n, w) => {
    const eye = w.cameras[0]!.eye;
    if (n >= 3) eye[0] = f(eye[0] + 0.05);
    if (n === 8) w.cameras[0]!.eye = [f(310.5), f(2.25), f(-95)];
  }));
  // the sun: still, creeping past the finest levels' bands, jumping, off, gone, back
  out.push(...scene("the sun", 0, world({}), 48, (n, w) => {
    const turn = n < 2 ? 0 : n < 34 ? (n - 2) * 0.0004 : 0.3;
    w.sun = n >= 38 && n < 42 ? null : unit([Math.sin(0.4 + turn), -1, 0.3]);
  }));
  // straight down, where the light has no way up of the world's
  out.push(...scene("noon", 2, world({ sun: [0, -1, 0] }), 2, () => {}));
  // the casters' box: grows past its room, shrinks well inside it, is not known
  out.push(...scene("the casters", 1, world({}), 9, (n, w) => {
    if (n === 2) w.casters = [-40, -2, -40, 70, 30, 60];
    if (n === 4) w.casters = [-400, -2, -400, 400, 90, 400];
    if (n === 6) w.casters = [-5, 0, -5, 5, 3, 5];
    if (n === 8) w.casters = [1, 1, 1, -1, -1, -1];
  }));
  // the render origin moves, near and then further than a level's anchor may stand off
  out.push(...scene("the origin", 1, world({ lights: spread(r, 3, 1) }), 10, (n, w) => {
    const by: Vec | null = n === 3 ? [1024, 0, -512] : n === 6 ? [6144, 256, 1024] : null;
    if (!by) return;
    for (let k = 0; k < 3; k++) {
      w.origin[k] += by[k]!;
      w.cameras[0]!.eye[k] = f(w.cameras[0]!.eye[k]! - by[k]!);
      w.casters[k] -= by[k]!;
      w.casters[3 + k] -= by[k]!;
      for (const light of w.lights) light.position[k] = f(light.position[k]! - by[k]!);
    }
  }));
  // a light that moves, is resized, turns, widens, changes its kind, goes and comes back; more boxes than there is room for
  out.push(...scene("the lights", 1, world({ casters: [...CASTERS], lights: spread(r, 5, 2) }), 18, (n, w) => {
    const [a, b, c] = [w.lights[0]!, w.lights[1]!, w.lights[2]!];
    if (n === 2) a.position[1] = f(a.position[1] + 0.25);
    if (n === 3) b.range = f(b.range * 1.5);
    if (n === 4 && c) c.direction = unit([0.2, -1, 0.4]);
    if (n === 5 && c) c.angle = f(1.1);
    if (n === 6 && c) c.point = true;
    if (n === 8) w.lights.splice(0, 1);
    if (n === 11) w.lights.push({ ...a, position: [...a.position] });
    if (n === 12) w.lights[0]!.normalBias = f(0.07);
    w.dirty = n === 14 ? 3 : n === 15 ? DIRTY_ROOM + 2 : 0;
    if (n === 16) w.lights.length = 0;
  }));
  // more lights than slots, two cameras side by side, one of them walking; some first in line, some never, some sampled
  const crowd = spread(r, 34, 5);
  crowd.forEach((light, i) => {
    light.line = i % 11 === 3 ? 1 : i % 11 === 7 ? 2 : 0;
    light.sampled = i % 9 === 4;
  });
  const half = (id: number, x: number, over: Partial<Camera>) => camera(id, [x, 0, 640, 720], over);
  const fog = { columns: 80, rows: 90, slices: 128, start: f(0.1), end: 60, distribution: 32 };
  out.push(...scene("two cameras", 1, world({ lights: crowd, cameras: [half(1, 0, { eye: [f(0.37), f(3.1), f(-34.21)] as Vec }), half(2, 640, { eye: [f(-0.73), f(3.3), f(34.13)] as Vec, yaw: 3, froxels: fog })] }), 24, (n, w) => {
    w.cameras[0]!.eye[2] = f(-34.21 + n * 1.47);
    w.cameras[1]!.yaw = 3 + n * 0.05;
  }));
  // a camera without a perspective, dynamic resolution, an inset of odd sides, a view of more than 65,536 tiles
  out.push(...scene("the views", 2, world({
    lights: spread(r, 4, 1),
    cameras: [
      camera(9, [0, 0, 3840, 2160], { targets: [3840, 2160] }),
      camera(4, [0, 0, 801, 451], { targets: [801, 451], scale: 0.5, orthographic: true }),
      camera(7, [961, 541, 319, 179], { scale: f(0.7), fov: 0.6 }),
    ],
  }), 3, () => {}));

  const pressure = new VsmPoolPressure();
  const steps: string[] = ["pressure"];
  const give = (times: number, requested: number, failures: number) => {
    for (let i = 0; i < times; i++) steps.push(`${requested} ${failures} ${bits(pressure.step(requested, failures))}`);
  };
  give(7, 1000, 11);
  give(1, 1000, 10); // a hundredth is not over it: the row starts again
  give(9, 1000, 11);
  give(40, 500, 400);
  give(119, 800, 0);
  give(1, 800, 1);
  give(300, 800, 0);
  give(7, 10, 5);
  give(1, 10, 0);
  give(8, 10, 5);
  give(1000, 0, 0);
  out.push(steps.join(" "));

  checkOrWrite(fileURLToPath(new URL("./virtual_shadows.vectors.txt", import.meta.url)), `${out.join("\n")}\n`, "`src/engine/render/vsm/`");
});
