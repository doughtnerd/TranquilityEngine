// Global illumination's schedule (CM4 task D8c3). Drives the real `createGlobalIllumination`
// (`src/engine/render/gi/`) on a recording device over seeded walks and writes what it tells the kernels each frame
// (`schedule.vectors.txt`, beside this file); `render-core/tests/global_illumination_vectors.rs` drives the core's the
// same way and holds it to them.
//
//   npx vitest run --config native/render/testdata/global_illumination/vitest.config.mts                        (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/global_illumination/vitest.config.mts   (writes)
//
// One record a line; a float is its f32 bits in hex, but a place to plan from, which is its f64 as a decimal that reads
// back as the same number:
//   case NAME FIELD_SIZE VOXELS_A_BRICK VOXEL_LIGHTS GRID(3) PROBES_A_FRAME GATHER REFLECTIONS
//          GATHER: none, or ADAPTIVE,RAYS,STEPS,DISTANCE; REFLECTIONS: none, or FULL,ROUGHNESS,DISTANCE
//   rebase X Y Z                         whole metres, before the next frame's plan
//   frame CUT BRICKS LIGHTS CHANGED EYE(3) SUN(7) COOKIE SKY(2) READERS FIELD(12 or none)
//          SUN: direction, irradiance, cone; COOKIE: the 20 floats' first, each the one before plus 1, or none;
//          SKY: intensity, level; READERS: the views, each its four planes [v, v+1, v+2, v+3] .. of v = 16 * view, or none
//   ran LIGHT_GRID VOXEL_SURFACE VOXEL_LIGHT PROBE_TRACE PROBE_PUBLISH      workgroups; one folded into rows: less their number
//   sums VOXELS PROBES REST SCHEDULED SCHEDULE   FNV-1a of the parameters' words 0..48, 48..96 and 96..152 (with the
//          planes of the views there are), and of the schedule's
//   view RESET COLOUR WIDTH HEIGHT       a view of the same frame
//   step NAME X Y                        each of its kernels that runs
//   told WORDS...                        `GiViewParams` from FRAME to COLOR_MIPS, hex; the eye's three left out
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import type { GpuEncoder } from "../../../../src/engine/render/gpuKernels/commands";
import type { GpuBuffer } from "../../../../src/engine/render/gpuKernels/webgpu";
import type { DistanceField } from "../../../../src/engine/render/distanceField/index";
import { createGlobalIllumination, type GiDevice } from "../../../../src/engine/render/gi/create";
import { giRules } from "../../../../src/engine/render/gi/giRules";
import type { GiFrame, GiView } from "../../../../src/engine/render/gi/index";
import { GI_PARAMS } from "../../../../src/engine/render/gi/worldKernels";
import { GI_VIEW } from "../../../../src/engine/render/gi/viewLayout";
import { Sequence, bits, bitsList, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./schedule.vectors.txt", import.meta.url));

const sum = (words: Uint32Array): string => {
  let h = 0x811c9dc5;
  for (const word of words) h = Math.imul(h ^ word, 0x01000193) >>> 0;
  return h.toString(16);
};

/** The device's calls that matter: what is written into the parameters, the schedule and a view's block. */
function recording() {
  const written = new Map<string, Uint32Array>();
  const device = {
    createBuffer: (d: { label: string }) => ({ label: d.label, destroy() {} }) as unknown as GpuBuffer,
    createTexture: () => ({ createView: () => ({}) }),
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: (d: { label: string }) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder() {
      throw new Error("it records into the caller's");
    },
    queue: {
      writeBuffer(b: GpuBuffer, _offset: number, data: Uint32Array, from?: number, count?: number) {
        const { label } = b as unknown as { label: string };
        if (/^gi\.(params|schedule|view0)$/.test(label)) written.set(label, data.slice(from ?? 0, count === undefined ? undefined : (from ?? 0) + count));
      },
      submit() {},
    },
  } as unknown as GiDevice;
  const ran = new Map<string, [number, number]>();
  let current = "";
  const pass = {
    setPipeline: (p: { label: string }) => (current = p.label),
    setBindGroup() {},
    dispatchWorkgroups: (x: number, y = 1) => ran.set(current.replace(/^gi\./, ""), [x, y]),
    end() {},
  };
  const encoder = { beginComputePass: () => pass, clearBuffer() {}, copyTextureToTexture() {} } as unknown as GpuEncoder;
  return { device, written, ran, encoder };
}

type Level = "low" | "medium" | "high";
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A walk: on foot, then jumps, two moves of the render origin, a cut. */
function walk(name: string, seed: number, level: Level, traced: "off" | "medium" | "high", frames: number, size: [number, number]): string {
  const rules = giRules(level, traced, { webgpu: true, manyLights: false, indirectLighting: "auto" });
  const { field: fieldRules, world, gather, reflections } = rules;
  const r = new Sequence(seed), out: string[] = [];
  const told = gather ? `${gather.mode === "adaptiveProbes" ? 1 : 0},${Math.round(64 * gather.directionShare)},${gather.screenSteps},${bits(gather.probeTraceDistance)}` : "none";
  const rays = reflections ? `${reflections.rays === "full" ? 1 : 0},${bits(reflections.maxRoughnessToTrace)},${bits(reflections.traceDistance)}` : "none";
  out.push(`case ${name} ${fieldRules!.fieldSize} ${world!.voxelsPerBrick} ${world!.voxelLights} ${world!.probeGrid.join(" ")} ${world!.probesPerFrame} ${told} ${rays}`);

  const merge = { frame: -1, latest: 0, clipmapBricks: new Uint32Array(4), origins: new Int32Array(12), atlasPages: [], version: 0 };
  const field = { bindings: { clipmaps: [], version: 0 }, merge } as unknown as DistanceField;
  const { device, written, ran, encoder } = recording();
  const gi = createGlobalIllumination(device, { rules, field, remergeField() {}, viewTexture: () => ({ view: {}, handle: {}, destroy() {} }), volumeTexture: () => ({ gpu: { createView: () => ({}) }, handle: {} }) })!;
  const lights = { count: 0, version: 0, u32: new Uint32Array(36 * 8) };
  gi.setLights(lights as never);

  let eye = [0.3, 1.7, -2.1];
  const [width, height] = size;
  for (let f = 0; f < frames; f++) {
    const cut = f === 0 || f === 33;
    let shift: number[] | null = null;
    if (f === 20 || f === 41) {
      // the second is no whole number of every clipmap's grid: its probes come in anew
      shift = f === 20 ? [1024, 0, -2048] : [3072, 1024, 0];
      eye = eye.map((v, a) => v - shift![a]!);
      out.push(`rebase ${shift.join(" ")}`);
    }
    // the field is there from the fourth frame, and its corners go with the eye
    merge.latest++;
    const bricks = f >= 3 && r.below(3) === 0 ? 1 + r.below(200_000) : 0;
    merge.clipmapBricks.fill(0);
    if (bricks > 0) (merge.clipmapBricks[1] = bricks), (merge.frame = merge.latest);
    if (f === 3) merge.frame = merge.latest;
    const there = merge.frame >= 0;
    for (let k = 0; k < 4; k++) for (let a = 0; a < 3; a++) merge.origins[k * 3 + a] = Math.floor(eye[a]! / (3.2 * 2 ** k)) * 8 - 64;
    const merged = merge.frame === merge.latest ? bricks : 0;
    const changed = f === 0 || r.below(5) === 0;
    if (changed) (lights.count = r.below(7)), lights.version++;
    const sun = r.below(4) === 0 ? null : { direction: [r.in(-1, 1), r.in(0, 1), r.in(-1, 1)], light: [r.in(0, 9), r.in(0, 9), r.in(0, 9)] };
    const cookie = sun && r.below(3) === 0 ? r.in(0, 2) : null;
    const sky = r.below(3) === 0 ? null : [r.in(0, 2), r.below(6)];
    const readers = r.below(3) === 0 ? null : r.below(10);
    const frame: GiFrame = {
      eye, cut, originShift: shift, preExposure: 1,
      sunDirection: sun && sun.direction, sunIrradiance: sun && sun.light, sunConeTan: 0.0047,
      sunCookie: cookie === null ? null : Array.from({ length: 20 }, (_, i) => cookie + i), cookieAtlas: {},
      sky: sky && "sky", skyIntensity: sky ? sky[0] : undefined, skyMip: sky ? sky[1] : 0,
      readerViews: readers === null ? null : Float32Array.from({ length: readers * 16 }, (_, i) => i),
    };
    const sunWords = [...(sun ? [...sun.direction, ...sun.light] : [0, 0, 0, 0, 0, 0]), 0.0047];
    out.push(`frame ${cut ? 1 : 0} ${merged} ${lights.count} ${changed ? 1 : 0} ${eye.join(" ")} ${bitsList(sunWords)} ${cookie === null ? "none" : bits(cookie)} ${bits(sky ? sky[0]! : 0)} ${bits(sky ? sky[1]! : 0)} ${readers ?? "none"} ${there ? [...merge.origins].join(" ") : "none"}`);
    ran.clear();
    written.delete("gi.schedule");
    gi.encodeFrame(encoder, frame);
    const params = written.get("gi.params")!, scheduled = written.get("gi.schedule")!;
    const count = (entry: string): number => {
      const [x, y] = ran.get(entry) ?? [0, 0];
      return y > 1 ? -y : x; // (a folded one says its rows)
    };
    out.push(`ran ${["lightGrid", "voxelSurface", "voxelLight", "probeTrace", "probePublish"].map(count).join(" ")}`);
    const planes = readers !== null && readers <= 8 ? readers * 16 : 0;
    out.push(`sums ${sum(params.subarray(0, 48))} ${sum(params.subarray(48, 96))} ${sum(params.subarray(96, GI_PARAMS.READER_PLANES + planes))} ${scheduled.length} ${sum(scheduled)}`);

    if (gather) {
      const reset = cut || r.below(9) === 0, coloured = r.below(5) !== 0;
      const view: GiView = {
        id: 0, width, height, clip: identity, previousClip: identity, view: identity, inverseView: identity, eye: [0, 0, 0],
        depth: {}, normals: {}, velocity: {}, reflectivity: {}, sceneColorHistory: coloured ? {} : null, sceneColorMips: 5, sceneColorExposure: 1,
        reset, near: 0.1, far: 100, projectX: 1, projectY: 1, jitterX: 0, jitterY: 0, debug: null, reference: false,
      };
      ran.clear();
      gi.encodeView(encoder, view);
      out.push(`view ${view.reset ? 1 : 0} ${coloured ? 1 : 0} ${width} ${height}`);
      for (const [entry, [x, y]] of ran) out.push(`step ${entry} ${x} ${y}`);
      const words = written.get("gi.view0")!;
      out.push(`told ${[...words.subarray(GI_VIEW.FRAME, GI_VIEW.COLOR_MIPS + 1)].map((w) => w.toString(16)).join(" ")}`);
    }
    const far = f % 15 === 14 ? 40 : 0.9;
    eye = [eye[0]! + r.in(-0.3, 1) * far, eye[1]! + r.in(-0.2, 0.2) * far, eye[2]! + r.in(-0.6, 0.5) * far];
  }
  gi.dispose();
  return out.join("\n");
}

it("writes what the TypeScript's schedule tells the kernels", () => {
  const cases = [
    walk("low", 11, "low", "off", 60, [1, 1]),
    walk("medium", 23, "medium", "off", 60, [1283, 719]),
    walk("medium_traced", 37, "medium", "medium", 48, [640, 360]),
    walk("high", 51, "high", "high", 60, [3840, 2160]),
  ];
  checkOrWrite(OUT, `${cases.join("\n")}\n`, "src/engine/render/gi/{create,worldSchedule,viewPass}.ts");
});
