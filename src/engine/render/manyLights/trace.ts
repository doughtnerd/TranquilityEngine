/**
 * The screen tracer and the ray dispatch (ADR 0783 §4, T14, D35/D43). Each sample whose light casts shadows traces one
 * ray from its sample pixel's surface to a point on the light, through the visibility contract (`visibility.ts`): the
 * screen first (this file's `SCREEN_SOURCE`, filling the contract's `traceScreen`), then the light's virtual map
 * (`vsmSource.ts`, T20) and the distance field (`sdfSource.ts`, T31), each in the kernel variant the frame's resources
 * call for (`TRACE_VARIANT`). The answer is written into the sample (`SAMPLE_PACKED`'s source and blocked
 * bits) and counted by source. Internal.
 *
 * **The screen march** (`SCREEN_MARCH`, KSL, so `trace.test.ts` runs the very steps on a JavaScript depth chain): the
 * ray's ends are projected to pixels and its depth interpolated as `1 / z` (perspective-correct). Each step reads one
 * texel of the depth chain (`depthChain.ts`: nearest and farthest depth under it) at the current level:
 * - the whole ray segment across the texel is nearer than the texel's nearest: nothing there blocks it; it jumps to the
 *   texel's edge and climbs a level (sky texels hold `ML_CHAIN_EMPTY`, so they always pass);
 * - else, above level 0, it descends a level without moving;
 * - at level 0 it is *blocked* when the segment passes behind the depth by less than the surface's assumed thickness
 *   (5 cm at the origin to 25 cm at the light without the distance field; 5 cm all along with it, T31: the trace is
 *   short then, `visibility.ts`'s `mlScreenReach`), else it passes behind and goes on, and the march remembers it.
 * Reaching the goal is *clear* only for a ray that was in front of everything all the way. The screen can't say what
 * stands behind what it shows, so one that passed behind a surface is *unknown* at the goal, and the light's map or the
 * field is asked (K131: a ball's whole shadow was lost where its lamp stood on the screen too). Leaving the screen, starting behind the camera, a goal clipped at the near plane or
 * running out of steps (`SCREEN_STEPS`, 12/16/24, D43) is *unknown*, which the next sources answer (lit while they are
 * stubs, as contact shadows, ADR 0688). The hierarchy is Uludag's Hi-Z trace ("Hi-Z Screen-Space Cone-Traced
 * Reflections", GPU Pro 5, 2014), the ray in screen space as McGuire and Mara's ("Efficient GPU Screen-Space Ray
 * Tracing", JCGT 2014): ideas only.
 *
 * **The ray** (`trace` kernel, one thread per sample pixel, its samples in turn): from the sample pixel's view position,
 * offset off the surface along its normal by 1.5 pixel footprints, to a point on the light's source sphere
 * (`mlSpherePoint`, `SOURCE_RADIUS`; the light's centre for a hard light), or for an area light a point in the cell of
 * its shape sampling picked (`lightEval.ts`'s `mlAreaPoint`, T23), stopped 5 cm short of it so the lamp's own geometry
 * doesn't block it. Two samples of a hard point or spot light at one pixel share the first one's ray (`RAYS_DUPLICATE`);
 * a light that casts no shadows is not traced (`UNTRACED`). The contract takes world space: the kernel moves the ends by
 * `PARAMS.INVERSE_VIEW` and the screen source back by `PARAMS.VIEW`.
 *
 * **Bindings** (group 0): params, lights (read), samples (read-write), counters, the depth and normal textures, then the
 * sources' own (the screen's: the depth chain).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { GpuKernel, type GpuBinding, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { CHAIN_LEVELS } from "./depthChain";
import { manyLightsMathWgsl, MAX_SAMPLES, tiledItems } from "./sampling";
import { DISTANCE_FIELD_STUB, VIRTUAL_MAP_STUB, visibilityWgsl, type VisibilitySource, type VisibilitySources } from "./visibility";
import { DISTANCE_FIELD_SOURCE, pushFieldResources, type TraceDistanceField } from "./sdfSource";
import { VIRTUAL_MAP_SOURCE } from "./vsmSource";

/** A march's state's `z` (`KV4(s, level, status, steps)`); `BEHIND` still marches, past a surface it went behind. */
export const MARCH = { BEHIND: -1, MARCHING: 0, BLOCKED: 1, CLEAR: 2, UNKNOWN: 3 } as const;
/** The surface thickness the march assumes at the ray's origin and at its goal, metres (§4, before M6). */
export const THICKNESS_NEAR = 0.05;
export const THICKNESS_FAR = 0.25;
/** How far short of the light's point a ray stops, metres. */
export const GOAL_SHORTEN = 0.05;

/** The march (KSL). `P0`, `d`: the ray's start pixel and its pixel offset to the goal; `invZ0`, `invZ1`: 1 / view depth at the ends. */
export const SCREEN_MARCH = shaderSource(/* KSL */ `
CONST(KF, ML_MARCH_BEHIND) = -1.0;
CONST(KF, ML_MARCH_MARCHING) = 0.0;
CONST(KF, ML_MARCH_BLOCKED) = 1.0;
CONST(KF, ML_MARCH_CLEAR) = 2.0;
CONST(KF, ML_MARCH_UNKNOWN) = 3.0;
CONST(KF, ML_THICKNESS_NEAR) = ${THICKNESS_NEAR};
CONST(KF, ML_THICKNESS_FAR) = ${THICKNESS_FAR};

FN(KF, mlMarchDepth, KF s, KF invZ0, KF invZ1) {
  return 1.0 / max(invZ0 + (invZ1 - invZ0) * s, 1e-12);
}

FN(KV2, mlMarchTexel, KV2 P0, KV2 d, KF s, KF level) {
  VAR(KF, c) = exp2(level);
  return floor((P0 + d * s) * (1.0 / c));
}

FN(KF, mlMarchExit, KV2 P0, KV2 d, KF s, KF level) {
  VAR(KF, c) = exp2(level);
  VAR(KV2, cell) = mlMarchTexel(P0, d, s, level);
  VAR(KF, sx) = 1e30;
  if (d.x > 1e-6) {
    sx = ((cell.x + 1.0) * c - P0.x) / d.x;
  }
  if (d.x < -1e-6) {
    sx = (cell.x * c - P0.x) / d.x;
  }
  VAR(KF, sy) = 1e30;
  if (d.y > 1e-6) {
    sy = ((cell.y + 1.0) * c - P0.y) / d.y;
  }
  if (d.y < -1e-6) {
    sy = (cell.y * c - P0.y) / d.y;
  }
  return max(min(sx, sy), s) + 0.01 / max(length(d), 1e-6);
}

FN(KB, mlMarchGoing, KF status) {
  return status < 0.5;
}

FN(KV4, mlMarchStart, KV2 d) {
  return KV4(min(1.0, 1.0 / max(length(d), 1e-6)), 0.0, ML_MARCH_MARCHING, 0.0);
}

FN(KF, mlMarchArrived, KF status) {
  return select(ML_MARCH_UNKNOWN, ML_MARCH_CLEAR, status == ML_MARCH_MARCHING);
}

FN(KV4, mlMarchStep, KV4 state, KV2 texel, KV2 P0, KV2 d, KF invZ0, KF invZ1, KV2 size, KF maxLevel, KF thicknessFar) {
  VAR(KF, s) = state.x;
  VAR(KF, level) = state.y;
  VAR(KF, steps) = state.w + 1.0;
  VAR(KV2, p) = P0 + d * s;
  if (p.x < 0.0 || p.y < 0.0 || p.x >= size.x || p.y >= size.y) {
    return KV4(s, level, ML_MARCH_UNKNOWN, steps);
  }
  VAR(KF, exitAt) = min(mlMarchExit(P0, d, s, level), 1.0);
  VAR(KF, zA) = mlMarchDepth(s, invZ0, invZ1);
  VAR(KF, zB) = mlMarchDepth(exitAt, invZ0, invZ1);
  VAR(KF, zNear) = min(zA, zB);
  VAR(KF, zFar) = max(zA, zB);
  VAR(KB, inFront) = zFar < texel.x;
  if (inFront || zNear > texel.y + thicknessFar) {
    VAR(KF, on) = select(ML_MARCH_BEHIND, state.z, inFront);
    if (exitAt >= 1.0) {
      return KV4(1.0, level, mlMarchArrived(on), steps);
    }
    return KV4(exitAt, min(level + 1.0, maxLevel), on, steps);
  }
  if (level > 0.5) {
    return KV4(s, level - 1.0, state.z, steps);
  }
  VAR(KF, thickness) = ML_THICKNESS_NEAR + (thicknessFar - ML_THICKNESS_NEAR) * s;
  if (zNear < texel.x + thickness) {
    return KV4(s, 0.0, ML_MARCH_BLOCKED, steps);
  }
  if (exitAt >= 1.0) {
    return KV4(1.0, 0.0, ML_MARCH_UNKNOWN, steps);
  }
  return KV4(exitAt, 0.0, ML_MARCH_BEHIND, steps);
}

FN(KV3, mlSpherePoint, KF u1, KF u2) {
  VAR(KF, z) = 1.0 - 2.0 * u1;
  VAR(KF, r) = sqrt(max(1.0 - z * z, 0.0));
  VAR(KF, phi) = 6.28318530718 * u2;
  return KV3(r * cos(phi), r * sin(phi), z);
}

FN(KV3, mlShortenGoal, KV3 origin, KV3 goal, KF by) {
  VAR(KV3, d) = goal - origin;
  VAR(KF, len) = length(d);
  if (len <= by * 2.0) {
    return origin + d * 0.5;
  }
  return origin + d * ((len - by) / len);
}
`);

/**
 * The screen source (`traceScreen`): binds the depth chain (`vec2f` texels, read) at its first binding. It reads the
 * including kernel's `params` (`MlParams`): the view, the viewport, near plane, projection and `SCREEN_STEPS`.
 */
export const SCREEN_SOURCE: VisibilitySource = {
  name: "screen",
  bindings: [{ offset: 0, kind: "read" }],
  wgsl: (group, first) => /* wgsl */ `
@group(${group}) @binding(${first}) var<storage, read> screenChain: array<vec2f>;

${SCREEN_MARCH.text("wgsl")}

fn traceScreen(origin: vec3f, goal: vec3f) -> MlTrace {
  let near = max(params.near, 1e-3);
  let o = (params.view * vec4f(origin, 1.0)).xyz;
  var g = (params.view * vec4f(goal, 1.0)).xyz;
  if (o.z < near) {
    return MlTrace(0.0, false);
  }
  var clipped = false;
  if (g.z < near) {
    g = o + (g - o) * ((near - o.z) / (g.z - o.z));
    clipped = true;
  }
  let P0 = mlViewPixel(o, params.jitter, params.size, params.projectX, params.projectY);
  let P1 = mlViewPixel(g, params.jitter, params.size, params.projectX, params.projectY);
  let d = P1 - P0;
  let w0 = params.tilesX * ML_GRID_TILE;
  let h0 = params.tilesY * ML_GRID_TILE;
  // T31: with the field there, the short trace's surfaces are thin all along (\`mlScreenReach\`).
  let thicknessFar = select(ML_THICKNESS_FAR, ML_THICKNESS_NEAR, distanceFieldVoxel(origin) > 0.0);
  var state = mlMarchStart(d);
  for (var i = 0u; i < params.screenSteps; i = i + 1u) {
    let level = u32(state.y);
    let t = vec2u(mlMarchTexel(P0, d, state.x, state.y));
    var texel = vec2f(${"3.0e38"}, 0.0);
    if (t.x < (w0 >> level) && t.y < (h0 >> level)) {
      texel = screenChain[mlChainOffset(level, w0, h0) + t.y * (w0 >> level) + t.x];
    }
    state = mlMarchStep(state, texel, P0, d, 1.0 / o.z, 1.0 / g.z, params.size, ${CHAIN_LEVELS - 1}.0, thicknessFar);
    if (!mlMarchGoing(state.z)) {
      break;
    }
  }
  if (state.z == ML_MARCH_BLOCKED) {
    return MlTrace(1.0, true);
  }
  if (state.z == ML_MARCH_CLEAR && !clipped) {
    return MlTrace(0.0, true);
  }
  return MlTrace(0.0, false);
}`,
};

/** The sources wave 2 traces through: the screen, then the stubs. */
export const WAVE2_SOURCES: VisibilitySources = { screen: SCREEN_SOURCE, virtualMap: VIRTUAL_MAP_STUB, distanceField: DISTANCE_FIELD_STUB };

const WORKGROUP = 64;
/** The trace kernel's own bindings; the sources' follow from here. */
const FIRST_SOURCE_BINDING = 6;

function traceWgsl(sources: VisibilitySources): { code: string; bindings: GpuBinding[] } {
  const visibility = visibilityWgsl(sources, 0, FIRST_SOURCE_BINDING);
  const code = /* wgsl */ `
${manyLightsMathWgsl()}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read_write> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var normalTex: texture_2d<f32>;

${visibility.code}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let n = min(params.samples, ${MAX_SAMPLES}u);
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return;
  }
  let position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let nv = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  let normal = nv / max(length(nv), 1e-6);
  let footprint = d * 2.0 * abs(params.projectY) / params.size.y;
  let origin = (params.inverseView * vec4f(position + normal * (1.5 * footprint), 1.0)).xyz;
  var traced: array<u32, ${MAX_SAMPLES}>;
  for (var k = 0u; k < n; k = k + 1u) {
    let at = mlSampleIndex(cell.x, cell.y, k, sw, sh);
    var s = samples[at];
    traced[k] = ML_NONE;
    if (s.light == ML_NONE) {
      continue;
    }
    let index = s.light & ML_SAMPLE_INDEX_MASK;
    let light = lights[index];
    s.light = s.light & ~((ML_SAMPLE_SOURCE_MASK << ML_SAMPLE_SOURCE_SHIFT) | ML_SAMPLE_BLOCKED);
    if ((light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) == 0u) {
      samples[at] = s;
      continue;
    }
    var answer = ML_NONE;
    let area = light.kind == ML_LIGHT_AREA;
    if (light.sourceRadius <= 0.0 && !area) {
      for (var j = 0u; j < k; j = j + 1u) {
        if (traced[j] != ML_NONE && (traced[j] & ML_SAMPLE_INDEX_MASK) == index) {
          answer = traced[j];
        }
      }
    }
    if (answer != ML_NONE) {
      atomicAdd(&counters.raysDuplicate, 1u);
    } else {
      var goal = light.position;
      let u1 = mlHashNumber(px.x, px.y, k + 16u, params.frame);
      let u2 = mlHashNumber(px.x, px.y, k + 32u, params.frame);
      if (area) {
        // T23: a point uniformly in the cell sampling picked (\`lightEval.ts\`'s \`mlAreaCellUv\`, \`mlAreaPoint\`).
        let shape = f32((light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK);
        let cellOf = f32((s.light >> ML_SAMPLE_CELL_SHIFT) & ML_SAMPLE_CELL_MASK);
        goal = mlAreaPoint(shape, light.position, light.axisX, light.axisY, mlAreaCellUv(shape, cellOf, u1, u2));
      } else if (light.sourceRadius > 0.0) {
        goal = goal + mlSpherePoint(u1, u2) * light.sourceRadius;
      }
      let v = traceVisibility(index, (light.flags & ML_LIGHT_FLAG_VIRTUAL_MAP) != 0u, origin, mlShortenGoal(origin, goal, ${GOAL_SHORTEN}), 0.0);
      let source = u32(v.y);
      answer = index | (source << ML_SAMPLE_SOURCE_SHIFT);
      if (v.x < 0.5) {
        answer = answer | ML_SAMPLE_BLOCKED;
      }
      if (source == ML_SOURCE_SCREEN) {
        if (v.x < 0.5) {
          atomicAdd(&counters.raysScreenBlocked, 1u);
        } else {
          atomicAdd(&counters.raysScreenClear, 1u);
        }
      } else if (source == ML_SOURCE_VIRTUAL_MAP) {
        atomicAdd(&counters.raysVirtualMap, 1u);
      } else if (source == ML_SOURCE_DISTANCE_FIELD) {
        atomicAdd(&counters.raysDistanceField, 1u);
      } else {
        atomicAdd(&counters.raysUnknown, 1u);
      }
    }
    traced[k] = answer;
    s.light = s.light | (answer & ((ML_SAMPLE_SOURCE_MASK << ML_SAMPLE_SOURCE_SHIFT) | ML_SAMPLE_BLOCKED));
    samples[at] = s;
  }
}
`;
  const bindings: GpuBinding[] = [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "storage" },
    { binding: 3, kind: "storage" },
    { binding: 4, kind: "texture" },
    { binding: 5, kind: "texture" },
  ];
  for (const b of visibility.bindings) bindings.push({ binding: b.binding, kind: b.kind });
  return { code, bindings };
}

/** The trace kernel through `sources` (wave 2: the screen, then stubs). */
export function traceKernel(sources: VisibilitySources = WAVE2_SOURCES): GpuKernelSpec {
  const { code, bindings } = traceWgsl(sources);
  return { label: "many lights trace", code, entryPoints: ["main"], bindings, workgroup: WORKGROUP };
}

/**
 * Which sources a trace kernel has besides the screen (`TRACE_VARIANT` bits): the virtual-map source (T20) when the
 * frame's virtual maps are bound, the distance field (T31) when the scene has one. Each combination is its own kernel,
 * all compiled when the module is made (`traceKernels`), so no pipeline is made mid-frame.
 */
export const TRACE_VARIANT = { VIRTUAL_MAP: 1, DISTANCE_FIELD: 2, COUNT: 4 } as const;

/** The sources of trace variant `variant` (`TRACE_VARIANT` bits). */
export function traceSources(variant: number): VisibilitySources {
  return {
    screen: SCREEN_SOURCE,
    virtualMap: variant & TRACE_VARIANT.VIRTUAL_MAP ? VIRTUAL_MAP_SOURCE : VIRTUAL_MAP_STUB,
    distanceField: variant & TRACE_VARIANT.DISTANCE_FIELD ? DISTANCE_FIELD_SOURCE : DISTANCE_FIELD_STUB,
  };
}

/** The variant (`TRACE_VARIANT` bits) for the frame's maps and field. */
export function traceVariant(maps: TraceVirtualMaps | null, field: TraceDistanceField | null): number {
  return (maps ? TRACE_VARIANT.VIRTUAL_MAP : 0) | (field ? TRACE_VARIANT.DISTANCE_FIELD : 0);
}

/** Every variant's kernel spec, by variant (`TRACE_VARIANT`): what the module compiles up front. */
export function traceKernels(): GpuKernelSpec[] {
  const specs: GpuKernelSpec[] = [];
  for (let v = 0; v < TRACE_VARIANT.COUNT; v++) specs.push(traceKernel(traceSources(v)));
  return specs;
}

/** The core's resources the virtual-map source binds (`VIRTUAL_MAP_SOURCE`'s bindings, in order), and its parameter block. */
export interface TraceVirtualMaps {
  readonly maps: GpuBuffer;
  readonly pageTable: GpuBuffer;
  readonly lists: GpuBuffer;
  readonly items: GpuBuffer;
  readonly staticPool: unknown;
  readonly compositePool: unknown;
  /** `MlVsmParams` (`vsmSource.ts`'s `VsmRequests.params`). */
  readonly params: GpuBuffer;
  /** Bumped whenever a resource above is replaced. */
  readonly version: number;
}

/** What the trace reads and writes. */
export interface TraceInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  samples: GpuBuffer;
  counters: GpuBuffer;
  depth: unknown;
  normals: unknown;
  chain: GpuBuffer;
  version: number;
  /** The frame's virtual maps, or null without them (their stub answers unknown). */
  virtualMaps: TraceVirtualMaps | null;
  /** The scene's distance field, or null without one (its stub answers unknown, T31). */
  distanceField: TraceDistanceField | null;
}

type Resource = { binding: number; buffer?: GpuBuffer; view?: unknown };

/** One view's ray dispatch, through the variant the frame's sources call for. */
export class Trace {
  private readonly kernels: GpuKernel[] = [];
  private readonly groups: unknown[] = [];
  /** Per variant, the inputs' and the sources' versions its group was made for. */
  private readonly boundVersion: number[] = [];
  private readonly boundMaps: number[] = [];
  private readonly boundField: number[] = [];
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private bound: TraceInputs | null = null;
  private variant = 0;
  private readonly list: Resource[] = [];
  private readonly resources = (): Resource[] => {
    const b = this.bound!, l = this.list;
    l.length = 0;
    l.push(
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.lights },
      { binding: 2, buffer: b.samples },
      { binding: 3, buffer: b.counters },
      { binding: 4, view: b.depth },
      { binding: 5, view: b.normals },
      { binding: FIRST_SOURCE_BINDING, buffer: b.chain },
    );
    let next = FIRST_SOURCE_BINDING + 1;
    const m = b.virtualMaps;
    if (this.variant & TRACE_VARIANT.VIRTUAL_MAP && m) {
      l.push(
        { binding: next, buffer: m.maps },
        { binding: next + 1, buffer: m.pageTable },
        { binding: next + 2, buffer: m.lists },
        { binding: next + 3, buffer: m.items },
        { binding: next + 4, view: m.staticPool },
        { binding: next + 5, view: m.compositePool },
        { binding: next + 6, buffer: m.params },
      );
      next += VIRTUAL_MAP_SOURCE.bindings.length;
    }
    if (this.variant & TRACE_VARIANT.DISTANCE_FIELD && b.distanceField) pushFieldResources(l, next, b.distanceField);
    return l;
  };

  constructor(device: GpuDevice) {
    for (let v = 0; v < TRACE_VARIANT.COUNT; v++) {
      this.kernels.push(new GpuKernel(device, traceKernel(traceSources(v))));
      this.groups.push(null);
      this.boundVersion.push(-1);
      this.boundMaps.push(-1);
      this.boundField.push(-1);
    }
  }

  get ready(): Promise<string[]> {
    return Promise.all(this.kernels.map((k) => k.ready)).then((e) => e.flat());
  }

  encode(encoder: GpuEncoder, inputs: TraceInputs, sampleWidth: number, sampleHeight: number): void {
    const maps = inputs.virtualMaps, field = inputs.distanceField;
    const v = traceVariant(maps, field);
    const kernel = this.kernels[v]!;
    const mapsVersion = maps ? maps.version : -1;
    const fieldVersion = field ? field.version : -1;
    if (inputs.version !== this.boundVersion[v] || mapsVersion !== this.boundMaps[v] || fieldVersion !== this.boundField[v] || inputs !== this.bound || this.groups[v] === null) {
      this.boundVersion[v] = inputs.version;
      this.boundMaps[v] = mapsVersion;
      this.boundField[v] = fieldVersion;
      this.bound = inputs;
      this.variant = v;
      kernel.invalidate();
      this.groups[v] = kernel.group("trace", this.resources);
    }
    this.dispatches[0]!.items = tiledItems(sampleWidth, sampleHeight);
    kernel.encode(encoder, this.groups[v], this.dispatches);
  }

  dispose(): void {
    for (const k of this.kernels) k.dispose();
  }
}
