/**
 * Light probe volumes on the Babylon backend (ADR 0687 §1): the Environment plugin's `lightProbeVolumes` render
 * feature. It bakes each `LightProbeVolume`'s probes, uploads them as one RGBA16F 3D texture per volume, and once a
 * frame chooses the volumes the main view's materials sample (`probeVolumePlugin.ts`).
 *
 * **Baking.** A probe is baked with the reflection probes' own capture (`ProbeCapture`, ADR 0054) at 16-pixel faces,
 * moved from probe to probe: the scene (direct light, sky, emissive, and whatever probes already light) is drawn into
 * the cube, read back, and projected to L1 SH (`render/probeVolume/sh.ts`). Validity comes from short rays picked
 * against the captured meshes (back faces near a probe mean it is inside geometry); invalid probes take their valid
 * neighbours' average after each pass. `bounces` passes run, each drawing the scene lit by the last pass's result, so
 * light bounces. A bake again over an earlier one starts from it (its first pass is lit by the old probes: more
 * bounces, never fewer), which saves the scene's materials compiling twice. Captures wait until every captured mesh's
 * material is ready for the capture (`ProbeCapture.ready`), since a pass's result changes what materials compile.
 * Captures render before the frame graph runs (`beforeFrame`), `PROBES_PER_FRAME` probes a frame, after the scene has
 * loaded (`FeatureSyncContext.ready`), as reflection probe captures do. One volume bakes at a time.
 *
 * **Refresh.** `onLoad` bakes once when the scene is ready (again when the volume's size or spacing changes); `baked`
 * loads `bakedData` (an `.lpv` file, `render/probeVolume/files.ts`), and bakes on load without one or when it can't load.
 * `LightProbeVolume.bake()` (the editor's Bake light probes) bakes now and hands back the file's bytes.
 *
 * Not public API (ADR 0010): Babylon never appears in the engine's public types.
 */
import "@babylonjs/core/Culling/ray.js"; // Scene.pickWithRay, for validity
import { Ray } from "@babylonjs/core/Culling/ray.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture3D } from "@babylonjs/core/Materials/Textures/rawTexture3D.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { Assets, normalizeAssetPath } from "../../scene/Assets";
import { probeGrid, probePosition, sameGrid, type ProbeGrid } from "../probeVolume/grid";
import { halvesToFloats } from "../probeVolume/halfFloat";
import { LightProbeVolume, type LightProbeBakeRequest } from "../probeVolume/LightProbeVolume";
import { encodeProbeVolume, type ProbeVolumeData } from "../probeVolume/lpvFile";
import { loadProbeVolumeFile } from "../probeVolume/files";
import { packProbeTexture, probeTextureSize } from "../probeVolume/pack";
import { chooseProbeVolumes, PROBE_VOLUME_VEC4S, PROBE_VOLUMES_PER_VIEW, writeVolumeUniforms, type ProbeVolumeSource, type VolumeBox } from "../probeVolume/selection";
import { projectCubeToL1, SH_FLOATS } from "../probeVolume/sh";
import { fillInvalidProbes, probeValidity } from "../probeVolume/validity";
import type { BabylonFeature, FeatureSyncContext } from "./feature";
import { CubeCopier, ProbeCapture } from "./probeCapture";
import { attachProbeVolumes, probeVolumeSource, setProbeVolumes } from "./probeVolumePlugin";
import { renderSpace } from "../renderOrigin";

/** A probe's cube face size in pixels (ADR 0687). */
export const PROBE_VOLUME_FACE = 16;
/** Probes captured per frame while baking: six 16-pixel scene draws each. */
const PROBES_PER_FRAME = 8;
/** The most bounces a bake runs, whatever the component asks. */
const MAX_BOUNCES = 8;
/**
 * The order the six faces are read back in for `CUBE_FACES` (+X, −X, +Y, −Y, +Z, −Z): a render target cube stores +Y
 * and −Y swapped (Babylon reads its probes' cubes the same way, `CubeMapToSphericalPolynomialTools`).
 */
const READ_FACES = [0, 1, 3, 2, 4, 5] as const;

type Vec3 = [number, number, number];

interface Entry {
  readonly volume: LightProbeVolume;
  readonly box: { center: Vec3; size: Vec3 };
  /** The grid the component asks for now (size and spacing), made again only when they change. */
  grid: ProbeGrid;
  /** The size and spacing `grid` was made for, and a count bumped each time they change. */
  readonly asked: [number, number, number, number];
  gridKey: number;
  /** What materials sample: the last bake or the loaded file. */
  data: ProbeVolumeData | null;
  texture: RawTexture3D | null;
  pixels: Uint16Array | null;
  /** The baked file it uses (`refresh: "baked"`), by URL. */
  file: { url: string; failed: boolean } | null;
  /** The grid key an `onLoad` bake (or a fallback bake) last ran for: it bakes again when this differs. */
  bakedFor: number;
  /** Bakes asked for (`LightProbeVolume.bake`) that the next bake answers. */
  waiters: LightProbeBakeRequest[];
  queued: boolean;
}

interface BakeJob {
  readonly entry: Entry;
  readonly grid: ProbeGrid;
  readonly center: Vec3;
  readonly passes: number;
  readonly coeffs: Float32Array;
  readonly validity: Float32Array;
  readonly pickable: (m: AbstractMesh) => boolean;
  readonly reach: number;
  pass: number;
  next: number;
  pending: number;
  error: Error | null;
}

/** @internal The light probe volume feature for one Babylon scene. */
export class BabylonProbeVolumes implements BabylonFeature {
  private readonly entries = new Map<LightProbeVolume, Entry>();
  private readonly queue: Entry[] = [];
  private job: BakeJob | null = null;
  private readonly copier: CubeCopier;
  private capture: ProbeCapture | null = null;
  private ready = false;
  private meshes: () => AbstractMesh[] = () => [];
  private camera: TargetCamera | null = null;
  // Per-frame scratch (no allocation in sync).
  private readonly live: Entry[] = [];
  private readonly boxes: VolumeBox[] = [];
  private readonly chosen: number[] = [];
  private readonly uniforms = new Float32Array(PROBE_VOLUMES_PER_VIEW * PROBE_VOLUME_VEC4S * 4);
  private readonly textures: BaseTexture[] = [];
  private readonly eye: Vec3 = [0, 0, 0];
  private readonly ray = new Ray(Vector3.Zero(), Vector3.Up(), 1);
  private readonly seen = new Set<LightProbeVolume>();

  constructor(
    private readonly scene: Scene,
    private readonly warnOnce: (key: string, message: string) => void,
  ) {
    this.copier = new CubeCopier(scene.getEngine());
    attachProbeVolumes(scene);
  }

  sync(world: World, ctx: FeatureSyncContext): void {
    this.ready = ctx.ready;
    this.meshes = ctx.probeMeshes;
    this.camera = ctx.viewCamera;
    this.seen.clear();
    this.live.length = 0;
    this.boxes.length = 0;
    for (const v of world._componentsOfType(LightProbeVolume)) {
      this.seen.add(v);
      let e = this.entries.get(v);
      if (!e) {
        e = { volume: v, box: { center: [0, 0, 0], size: [0, 0, 0] }, grid: probeGrid([1, 1, 1], 2), asked: [NaN, NaN, NaN, NaN], gridKey: 0, data: null, texture: null, pixels: null, file: null, bakedFor: -1, waiters: [], queued: false };
        this.entries.set(v, e);
      }
      if (v._bakeRequests.length) {
        e.waiters.push(...v._bakeRequests.splice(0));
        if (this.job?.entry !== e) this.enqueue(e); // a bake under way answers them when it ends
      }
      if (!v.isActiveAndEnabled) continue;
      if (v.node.transform) {
        const m = renderSpace(world).matrix(world, v.node.entity), o = v.node.entity * 16;
        e.box.center[0] = m[o + 12]!;
        e.box.center[1] = m[o + 13]!;
        e.box.center[2] = m[o + 14]!;
      }
      const a = e.asked;
      if (a[0] !== v.size.x || a[1] !== v.size.y || a[2] !== v.size.z || a[3] !== v.spacing) {
        a[0] = v.size.x;
        a[1] = v.size.y;
        a[2] = v.size.z;
        a[3] = v.spacing;
        e.gridKey++;
        e.grid = probeGrid([v.size.x, v.size.y, v.size.z], v.spacing);
      }
      this.syncRefresh(e);
    }
    for (const [v, e] of this.entries) if (!this.seen.has(v)) this.drop(e, `light probe volume "${v.node.name}" was removed before it baked.`);
    this.choose();
  }

  /** Load the baked file, or queue the bake on load, as the volume's `refresh` asks. */
  private syncRefresh(e: Entry): void {
    const v = e.volume;
    const path = v.refresh === "baked" ? normalizeAssetPath(v.bakedData) : "";
    if (path) {
      let url = "";
      try {
        url = Assets.has(path) ? Assets.url(path) : "";
      } catch {
        url = "";
      }
      if (!url) {
        this.warnOnce(`lpv:missing:${path}`, `light probe volume "${v.node.name}": its baked probes "${path}" aren't in the project; baking on load instead.`);
        if (e.file?.url !== "" || !e.file.failed) e.file = { url: "", failed: true };
      } else if (e.file?.url !== url) {
        const file: { url: string; failed: boolean } = (e.file = { url, failed: false });
        void loadProbeVolumeFile(url).then((loaded) => {
          if (e.file !== file || !this.entries.has(v)) return;
          if (!loaded.data) {
            file.failed = true;
            this.warnOnce(`lpv:load:${url}`, `light probe volume "${v.node.name}": couldn't load its baked probes "${path}" (${loaded.error}); baking on load instead.`);
            return;
          }
          if (!sameGrid(loaded.data.grid, e.grid)) this.warnOnce(`lpv:stale:${url}`, `light probe volume "${v.node.name}": "${path}" was baked for another size or spacing; bake the light probes again.`);
          if (this.job?.entry !== e) this.show(e, loaded.data);
        });
      }
      if (!e.file.failed) return;
    } else {
      e.file = null;
    }
    // onLoad, or baked with no usable file: bake once the scene is ready, and again when the grid changes.
    if (this.ready && e.bakedFor !== e.gridKey && !e.queued) {
      e.bakedFor = e.gridKey;
      this.enqueue(e);
    }
  }

  /** Choose this frame's volumes for the main view and hand them to the materials. */
  private choose(): void {
    this.live.length = 0;
    this.boxes.length = 0;
    // ADR 0784 §5 (T28): under dynamic GI its world-probe clipmaps are the volumes, the baked ones set aside.
    const dynamic = probeVolumeSource(this.scene);
    if (dynamic) {
      this.chooseFrom(dynamic);
      return;
    }
    for (const e of this.entries.values()) {
      if (!e.data || !e.texture || !e.volume.isActiveAndEnabled) continue;
      for (let c = 0; c < 3; c++) e.box.size[c] = e.data.grid.size[c]!;
      this.live.push(e);
      this.boxes.push(e.box);
    }
    this.viewEye();
    chooseProbeVolumes(this.eye, this.boxes, this.chosen);
    this.textures.length = 0;
    for (let slot = 0; slot < this.chosen.length; slot++) {
      const e = this.live[this.chosen[slot]!]!, v = e.volume, grid = e.data!.grid;
      const spacing = Math.max(grid.step[0], grid.step[1], grid.step[2]);
      writeVolumeUniforms(this.uniforms, slot, e.box, grid.counts, finite(v.blendDistance, 1), finite(v.normalBias, 0.3) * spacing, 1);
      this.textures.push(e.texture!);
    }
    setProbeVolumes(this.scene, this.chosen.length, this.uniforms, this.textures);
  }

  /** `choose` from a dynamic source's volumes: their boxes, lattices and lookup values as published. */
  private chooseFrom(source: ProbeVolumeSource<BaseTexture>): void {
    const volumes = source.volumes;
    for (let i = 0; i < volumes.length; i++) this.boxes.push(volumes[i]!.box);
    this.viewEye();
    chooseProbeVolumes(this.eye, this.boxes, this.chosen);
    this.textures.length = 0;
    for (let slot = 0; slot < this.chosen.length; slot++) {
      const v = volumes[this.chosen[slot]!]!;
      writeVolumeUniforms(this.uniforms, slot, v.box, v.counts, v.blendDistance, v.normalBias, v.intensity);
      this.textures.push(v.texture);
    }
    setProbeVolumes(this.scene, this.chosen.length, this.uniforms, this.textures);
  }

  /** The main view's eye into `eye` (kept as it was without a camera). */
  private viewEye(): void {
    const cam = this.camera ?? this.scene.activeCamera;
    if (!cam) return;
    const p = cam.globalPosition;
    this.eye[0] = p.x;
    this.eye[1] = p.y;
    this.eye[2] = p.z;
  }

  private enqueue(e: Entry): void {
    if (e.queued) return;
    e.queued = true;
    this.queue.push(e);
  }

  /** Before the frame graph runs: capture this frame's probes of the bake under way. */
  beforeFrame(): void {
    if (!this.job) this.startNext();
    const job = this.job;
    if (!job || !this.ready || job.next >= job.grid.count || !this.copier.ready()) return;
    this.capture ??= new ProbeCapture("myco.lightProbes", PROBE_VOLUME_FACE, this.scene);
    const capture = this.capture;
    capture.renderList = this.meshes;
    const previous = this.scene.activeCamera;
    const cam = this.camera ?? previous ?? this.scene.cameras[0] ?? null;
    if (cam) this.scene.activeCamera = cam; // render targets read the scene's camera for culling, LOD and the probe's clip planes
    const at: Vec3 = [0, 0, 0];
    try {
      // Materials compiling (the first bounce's result changed how many volumes they sample) would be missing from the
      // capture: wait until every captured mesh can be drawn into it.
      if (!capture.ready()) return;
      for (let k = 0; k < PROBES_PER_FRAME && job.next < job.grid.count; k++) {
        const index = job.next++;
        probePosition(job.grid, job.center, index, at);
        if (job.pass === 0) job.validity[index] = this.validityAt(job, at);
        capture.position = new Vector3(at[0], at[1], at[2]);
        capture.capture(this.copier);
        this.read(job, index);
      }
    } finally {
      this.scene.activeCamera = previous;
    }
    this.report(job);
  }

  /** Start the next queued bake. */
  private startNext(): void {
    while (this.queue.length) {
      const e = this.queue.shift()!;
      e.queued = false;
      if (!this.entries.has(e.volume)) continue;
      const v = e.volume;
      if (!v.isActiveAndEnabled) {
        this.fail(e.waiters.splice(0), new Error(`light probe volume "${v.node.name}" can't bake: it's disabled.`));
        continue;
      }
      const grid = e.grid;
      const meshes = new Set(this.meshes());
      this.job = {
        entry: e,
        grid,
        center: [e.box.center[0], e.box.center[1], e.box.center[2]],
        passes: Math.max(1, Math.min(MAX_BOUNCES, Math.round(finite(v.bounces, 2)))),
        coeffs: new Float32Array(grid.count * SH_FLOATS),
        validity: new Float32Array(grid.count),
        pickable: (m) => meshes.has(m) && m.isEnabled() && m.isVisible,
        reach: Math.max(grid.step[0], grid.step[1], grid.step[2]),
        pass: 0,
        next: 0,
        pending: 0,
        error: null,
      };
      return;
    }
  }

  /** A probe's validity: the share of its short rays that didn't meet the back of a captured mesh first. */
  private validityAt(job: BakeJob, p: Vec3): number {
    const ray = this.ray;
    ray.origin.set(p[0], p[1], p[2]);
    ray.length = job.reach;
    return probeValidity((dx, dy, dz) => {
      ray.direction.set(dx, dy, dz);
      const hit = this.scene.pickWithRay(ray, job.pickable);
      if (!hit?.hit) return "none";
      const n = hit.getNormal(true);
      return n && n.x * dx + n.y * dy + n.z * dz > 0 ? "back" : "front";
    });
  }

  /** Read probe `index`'s capture back and project it into the job's coefficients. */
  private read(job: BakeJob, index: number): void {
    const texture = this.capture!.texture;
    const reads = READ_FACES.map((face) => texture.readPixels(face, 0, null, true));
    if (reads.some((r) => !r)) {
      job.error ??= new Error("the probe capture couldn't be read back.");
      return;
    }
    job.pending++;
    void Promise.all(reads as Promise<ArrayBufferView>[])
      .then((faces) => projectCubeToL1(faces.map(asFloats), PROBE_VOLUME_FACE, job.coeffs, index * SH_FLOATS))
      .catch((err: unknown) => {
        job.error ??= err instanceof Error ? err : new Error(String(err));
      })
      .finally(() => {
        job.pending--;
        this.finishPass(job);
      });
  }

  /** Once a pass has every probe: fill invalid ones, show the result, and bounce again or finish. */
  private finishPass(job: BakeJob): void {
    if (this.job !== job) return;
    const e = job.entry;
    if (job.error) {
      this.job = null;
      this.fail(e.waiters.splice(0), new Error(`light probe volume "${e.volume.node.name}" couldn't bake: ${job.error.message}`));
      return;
    }
    if (job.next < job.grid.count || job.pending > 0) return;
    fillInvalidProbes(job.grid, job.coeffs, job.validity);
    job.pass++;
    const data: ProbeVolumeData = { grid: job.grid, coeffs: job.coeffs, validity: job.validity, bounces: job.pass };
    this.show(e, data);
    this.report(job);
    if (job.pass < job.passes) {
      job.next = 0;
      return;
    }
    this.job = null;
    const waiters = e.waiters.splice(0);
    if (waiters.length) {
      const bytes = encodeProbeVolume({ ...data, coeffs: data.coeffs.slice(), validity: data.validity.slice() });
      for (const w of waiters) w.resolve(bytes);
    }
  }

  /** Make `data` what the volume samples: upload it (into the texture it has when the size matches). */
  private show(e: Entry, data: ProbeVolumeData): void {
    const [w, h, d] = probeTextureSize(data.grid);
    e.pixels = packProbeTexture(data.grid, data.coeffs, e.pixels ?? undefined);
    const fits = e.texture && e.data && sameGrid(e.data.grid, data.grid);
    if (fits) e.texture!.update(e.pixels);
    else {
      e.texture?.dispose();
      e.texture = new RawTexture3D(e.pixels, w, h, d, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
      e.texture.name = `lightProbes:${e.volume.node.name}`;
      e.texture.wrapU = e.texture.wrapV = e.texture.wrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    }
    e.data = data;
  }

  private report(job: BakeJob): void {
    const p = { done: Math.min(job.next, job.grid.count), total: job.grid.count, bounce: Math.min(job.pass + 1, job.passes), bounces: job.passes };
    for (const w of job.entry.waiters) w.onProgress?.(p);
  }

  private fail(waiters: LightProbeBakeRequest[], err: Error): void {
    for (const w of waiters) w.reject(err);
  }

  /** Forget a volume: stop its bake, reject what waits on it, free its texture. */
  private drop(e: Entry, why: string): void {
    if (this.job?.entry === e) this.job = null;
    const at = this.queue.indexOf(e);
    if (at >= 0) this.queue.splice(at, 1);
    this.fail(e.waiters.splice(0), new Error(why));
    e.texture?.dispose();
    this.entries.delete(e.volume);
  }

  release(c: Component): void {
    const e = c instanceof LightProbeVolume ? this.entries.get(c) : undefined;
    if (!e) return;
    this.drop(e, `light probe volume "${c.node.name}" was removed before it baked.`);
    this.choose();
  }

  /** Volumes sampled, baking or waiting to: the feature's own diagnostics (ADR 0154). */
  diagnostics(): { volumes: number; sampled: number; baking: string | null; probes: number } {
    let probes = 0;
    for (const e of this.entries.values()) probes += e.data?.grid.count ?? 0;
    return { volumes: this.entries.size, sampled: this.chosen.length, baking: this.job ? this.job.entry.volume.node.name : null, probes };
  }

  /** Settled once no bake is under way or waiting (a thumbnail waits for an onLoad bake). */
  settled(): boolean {
    return !this.job && this.queue.length === 0;
  }

  dispose(): void {
    for (const e of [...this.entries.values()]) this.drop(e, "the renderer closed before the light probes baked.");
    setProbeVolumes(this.scene, 0, this.uniforms, []);
    this.capture?.dispose();
    this.capture = null;
    this.copier.dispose();
  }
}

const finite = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);

/** A face read back as float RGBA: float textures as they are, half floats decoded, bytes over 255. */
function asFloats(pixels: ArrayBufferView): ArrayLike<number> {
  if (pixels instanceof Float32Array) return pixels;
  if (pixels instanceof Uint16Array) return halvesToFloats(pixels);
  if (pixels instanceof Uint8Array) return Float32Array.from(pixels, (b) => b / 255);
  return new Float32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 4);
}
