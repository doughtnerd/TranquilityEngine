/**
 * Reflection probes on the Babylon backend (ADR 0054, 0075 stage 6). Each ReflectionProbe component
 * is a Babylon `ReflectionProbe` (a cube render target) at its node, sized by the quality tier.
 * Probes capture once when the scene is ready (again when they move or `capture()` is called), or
 * every frame round-robin; a mesh whose bounds centre lies in one or more probe boxes reflects the
 * smallest (`pickProbe`).
 *
 * Captures render outside the frame graph, before it runs: a render target drawn in the middle of
 * the graph leaves its state wrong (see the stage 3 notes in ADR 0075). Each is drawn into a cube of
 * its own and copied into the one materials sample (`probeCapture.ts`).
 *
 * ADR 0110: a probe can box-project its reflections (Babylon's local cube maps: the texture's
 * `boundingBoxSize` and `boundingBoxPosition`), use a capture baked in the editor (a prefiltered `.env`
 * file) instead of capturing, and blend with a neighbour near its box's faces (`lookup`'s `blend`,
 * drawn by `probeBlend.ts`).
 *
 * ADR 0542 §3: a capture draws what a selection for the probe's own view chose (`captures`, `probeView`, and the
 * lists `capture` takes): levels by distance from the probe at its face resolution, nothing hidden, no crossfade.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture.js";
import { CreateEnvTextureAsync } from "@babylonjs/core/Misc/environmentTextureTools.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { ReflectionProbe } from "../components";
import { Graphics } from "../Graphics";
import { Assets } from "../../scene/Assets";
import { blendProbes, PROBE_RESOLUTION, type BlendBox } from "../probeBoxes";
import { normalizeAssetPath } from "../../scene/assetPath";
import { CubeCopier, ProbeCapture } from "./probeCapture";
import "./rgbdEncode";
import type { VisibilityView } from "../visibility/types";
import { clusterCapture } from "./clusterDraws";
import { renderSpace } from "../renderOrigin";

/** A capture this frame (ADR 0542 §3): its view's key, the probe's position and its face resolution. */
export interface ProbeCaptureView {
  readonly key: string;
  readonly position: readonly [number, number, number];
  readonly resolution: number;
}

/** Inside every plane (0·p + 1 ≥ 0): a cube capture sees all round, so nothing is off-screen. */
const ALL_ROUND = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const NO_PROJECTION = new Float32Array(16);

/**
 * @internal A probe capture's visibility view (ADR 0542 §3): at the probe's position, a 90° face of its resolution, so
 * levels follow distance as a cube face sees them; every direction inside; not persistent (no hysteresis), no occlusion.
 */
export function probeView(c: ProbeCaptureView): VisibilityView {
  // One view per capture record, refilled (`captures` keeps its records from frame to frame: W2-A).
  const kept = PROBE_VIEWS.get(c);
  if (kept) {
    kept.key = c.key;
    kept.position = c.position;
    kept.heightPx = c.resolution;
    return kept;
  }
  const view: { -readonly [K in keyof VisibilityView]: VisibilityView[K] } = {
    key: c.key,
    kind: "probe",
    position: c.position,
    viewProjection: NO_PROJECTION,
    planes: ALL_ROUND,
    projection: "perspective",
    fovY: Math.PI / 2,
    orthoHalfHeight: 0,
    heightPx: c.resolution,
    persistent: false,
    occlusion: false,
    near: 0.1,
    far: 1e6,
    sx: 1,
    sy: 1,
  };
  PROBE_VIEWS.set(c, view);
  return view;
}

/** Each capture record's view (`probeView`). */
const PROBE_VIEWS = new WeakMap<ProbeCaptureView, { -readonly [K in keyof VisibilityView]: VisibilityView[K] }>();

/** A capture record `captures` refills: its key and resolution, and the probe's position. */
interface CaptureRecord {
  readonly key: string;
  readonly position: [number, number, number];
  resolution: number;
}

/** A captured probe as `lookup` reads it, kept on its entry and refilled each sync. */
interface ProbeBoxHit {
  box: BlendBox;
  texture: BaseTexture;
  intensity: number;
  projected: boolean;
}

interface ProbeEntry {
  probe: ProbeCapture | null;
  /** Frames left to render before the capture counts as done (the first frames may lack materials still compiling). */
  pending: number;
  captured: boolean;
  /** `ReflectionProbe._captureRequests` when last captured. */
  requests: number;
  box: BlendBox;
  /** A baked capture (`refresh: "baked"`), loaded from `bakedMap`. */
  baked: { path: string; url: string; texture: CubeTexture | null; failed: boolean } | null;
  /** The scene's environment when it was last captured (`followEnvironment`). */
  environment: BaseTexture | null;
  /** Bakes under way (`bake`): a probe with a baked map captures afresh meanwhile. */
  baking: number;
  /** Called when the capture under way is done. */
  onCaptured: (() => void)[];
  /** On the last `sync`, whether the probe was enabled on a tier with probes. */
  live: boolean;
  /** The last `sync` that saw its probe. */
  stamp: number;
  /** Its capture's record (`captures`), its render list this frame (`capture`), and that list as the capture asks for it. */
  record: CaptureRecord;
  own: AbstractMesh[] | null;
  ownList: () => AbstractMesh[];
  /** Its record in `lookup`'s list while it has captured. */
  hit: ProbeBoxHit | null;
}

/** What a mesh reflects (`BabylonProbes.lookup`). */
export interface ProbeHit {
  texture: BaseTexture;
  intensity: number;
  /** Near the probe's faces, a neighbour to fade towards: the primary's share is `weight` (ADR 0110). */
  blend: { texture: BaseTexture; intensity: number; weight: number; box: BlendBox | null } | null;
}

/** Set or clear box projection on a probe's texture (ADR 0110). Babylon's setter can't take null. */
function setBoxProjection(texture: BaseTexture, box: BlendBox | null): void {
  const t = texture as BaseTexture & { boundingBoxSize?: Vector3 | null; boundingBoxPosition: Vector3; _boundingBoxSize?: Vector3 | null };
  if (!box) {
    if (t._boundingBoxSize) {
      t._boundingBoxSize = null;
      texture.getScene()?.markAllMaterialsAsDirty(1);
    }
    return;
  }
  const size = new Vector3(box.size.x, box.size.y, box.size.z);
  if (!t._boundingBoxSize || !t._boundingBoxSize.equals(size)) t.boundingBoxSize = size;
  if (!t.boundingBoxPosition.equalsToFloats(box.center.x, box.center.y, box.center.z)) t.boundingBoxPosition = new Vector3(box.center.x, box.center.y, box.center.z);
}

/** How long a bake waits for its fresh capture (frames must be drawn for one, and the faces' shaders compiled). */
const BAKE_TIMEOUT_MS = 60_000;

/** A probe's position for its capture (copied by `ProbeCapture.position`). */
const AT = new Vector3();
const NO_MESHES: AbstractMesh[] = [];

/** `list[n] = item` keeping the list's storage (`refill.ts`); returns n + 1. */
function pushAt<T>(list: T[], n: number, item: T): number {
  if (n < list.length) list[n] = item;
  else list.push(item);
  return n + 1;
}

/** `pushAt` on two lists kept side by side. */
function pushPair<A, B>(a: A[], b: B[], n: number, x: A, y: B): number {
  pushAt(a, n, x);
  return pushAt(b, n, y);
}

/** Syncs a map no longer used lives on: this frame's materials were chosen with it, before probes sync. */
const RETIRE_SYNCS = 3;

/** Frames a capture renders for, so meshes whose materials compile on the first are in it. */
const CAPTURE_FRAMES = 3;

/** @internal Reflection probes for one Babylon scene. */
export class BabylonProbes {
  private readonly entries = new Map<ReflectionProbe, ProbeEntry>();
  private ids = 0;
  private round = 0;
  /** The probes that have captured, for `lookup`. */
  private boxes: ProbeBoxHit[] = [];
  /** The syncs so far (an entry's `stamp`), and this sync's enabled probes with their entries (kept lists). */
  private syncs = 0;
  private readonly liveProbes: ReflectionProbe[] = [];
  private readonly liveEntries: ProbeEntry[] = [];
  /** `captures`' list, refilled. */
  private readonly captureList: CaptureRecord[] = [];
  /** Drop the entries of probes the last sync didn't see (a kept function for `Map.forEach`: no closure a sync). */
  private readonly dropUnseen = (entry: ProbeEntry, p: ReflectionProbe): void => {
    if (entry.stamp === this.syncs) return;
    entry.probe?.dispose();
    entry.baked?.texture?.dispose();
    this.entries.delete(p);
  };
  /** Grows when `lookup` may answer differently: another probe, map, box or intensity. */
  version = 0;
  private seen: number[] = [];
  /** Probes to render this frame (see `capture`). */
  private readonly toRender: ProbeEntry[] = [];
  /** Maps on their way out (`retire`). */
  private retiring: { map: { dispose(): void }; syncs: number }[] = [];
  private readonly copier: CubeCopier;
  /** Captures whose diffuse light is still being read back (asynchronous on WebGPU). */
  private readingBack = 0;
  /**
   * Capture `onLoad` probes again when the scene's environment changes (a sky edited and baked again, another map).
   * The editor's scene view does; a game's probes keep what they captured until `capture()`.
   */
  followEnvironment = false;

  constructor(private readonly scene: Scene) {
    this.copier = new CubeCopier(scene.getEngine());
  }

  /**
   * Step 8: mirror the World's ReflectionProbes. `captured` gives what probes capture; `ready` says the
   * scene has finished loading (models and textures), so a capture now is worth keeping.
   */
  sync(world: World, captured: () => AbstractMesh[], ready: boolean): void {
    // Kept lists and records refilled in place: nothing is made in a steady sync (W2-A).
    const resolution = PROBE_RESOLUTION[Graphics.tier.reflectionProbes];
    const retiring = this.retiring;
    let kept = 0;
    for (let i = 0; i < retiring.length; i++) {
      const r = retiring[i]!;
      if (r.syncs-- > 0) retiring[kept++] = r;
      else r.map.dispose();
    }
    if (retiring.length !== kept) retiring.length = kept;
    const stamp = ++this.syncs;
    const liveProbes = this.liveProbes, liveEntries = this.liveEntries;
    let nlive = 0;
    const probes = world._componentsOfType(ReflectionProbe);
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i]!;
      let entry = this.entries.get(p);
      if (!entry) {
        const id = ++this.ids;
        const record: CaptureRecord = { key: `probe:${id}`, position: [0, 0, 0], resolution: 0 };
        const made: ProbeEntry = { probe: null, pending: 0, captured: false, requests: p._captureRequests, box: { id, center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, blendDistance: 0 }, baked: null, environment: null, baking: 0, onCaptured: [], live: false, stamp, record, own: null, ownList: () => made.own ?? NO_MESHES, hit: null };
        this.entries.set(p, (entry = made));
      }
      entry.stamp = stamp;
      const m = renderSpace(world).matrix(world, p.node.entity);
      const o = p.node.entity * 16;
      const cx = m[o + 12]!, cy = m[o + 13]!, cz = m[o + 14]!;
      const box = entry.box;
      const moved = box.center.x !== cx || box.center.y !== cy || box.center.z !== cz;
      box.center.x = cx;
      box.center.y = cy;
      box.center.z = cz;
      box.size.x = Math.abs(p.size.x);
      box.size.y = Math.abs(p.size.y);
      box.size.z = Math.abs(p.size.z);
      box.blendDistance = Math.max(0, p.blendDistance);
      // A baked probe costs no capture, only its map: it lights on every tier, as Unity keeps baked probes when its
      // quality setting turns realtime ones off. Without it, indoor rooms at the lowest tier took the sky's light.
      const baked = p.refresh === "baked" && !entry.baking;
      entry.live = p.isActiveAndEnabled && (!!resolution || baked);
      // Moved: capture where it is now. Checked before a disabled probe is skipped, whose move would be lost.
      if (moved && entry.captured && p.refresh === "onLoad") entry.captured = false;
      if (!entry.live) continue;
      if (!entry.baking && this.syncBaked(p, entry)) {
        nlive = pushPair(liveProbes, liveEntries, nlive, p, entry);
        continue; // a baked capture: nothing to render
      }
      if (!resolution) {
        entry.live = false; // its baked map is loading or missing, and this tier captures nothing
        continue;
      }
      if (entry.probe && entry.probe.resolution !== resolution) {
        this.retire(entry.probe);
        entry.probe = null;
        entry.captured = false;
      }
      if (!entry.probe) {
        entry.probe = new ProbeCapture(`probe:${p.node.name}`, resolution, this.scene);
        this.copier.ready(); // compiling while the scene loads
      }
      entry.probe.position = AT.set(cx, cy, cz);
      entry.probe.renderList = captured;
      if (this.followEnvironment && p.refresh === "onLoad" && entry.environment !== this.scene.environmentTexture) entry.captured = false;
      nlive = pushPair(liveProbes, liveEntries, nlive, p, entry);
    }
    if (liveProbes.length !== nlive) {
      liveProbes.length = nlive;
      liveEntries.length = nlive;
    }
    if (this.entries.size !== probes.length) this.entries.forEach(this.dropUnseen);
    const toRender = this.toRender;
    let nr = 0;
    if (ready) {
      let every = 0;
      for (let i = 0; i < nlive; i++) {
        const p = liveProbes[i]!, entry = liveEntries[i]!;
        if (!entry.captured || entry.requests !== p._captureRequests) {
          entry.requests = p._captureRequests;
          entry.captured = true;
          entry.pending = CAPTURE_FRAMES;
          entry.environment = this.scene.environmentTexture;
        }
        if (entry.pending > 0) nr = pushAt(toRender, nr, entry);
        if (p.refresh === "everyFrame") every++;
      }
      // everyFrame probes: one recaptured per frame, round-robin.
      if (every) {
        let pick = this.round++ % every;
        for (let i = 0; i < nlive; i++) {
          if (liveProbes[i]!.refresh !== "everyFrame" || pick-- > 0) continue;
          const entry = liveEntries[i]!;
          if (toRender.indexOf(entry) < 0 || toRender.indexOf(entry) >= nr) nr = pushAt(toRender, nr, entry);
          break;
        }
      }
    }
    if (toRender.length !== nr) toRender.length = nr;
    // `lookup`'s list, and whether it may answer differently now (`version`): compared with the last sync's values in place.
    const boxes = this.boxes, seen = this.seen;
    let nb = 0, ns = 0, changed = false;
    for (let i = 0; i < nlive; i++) {
      const p = liveProbes[i]!, e = liveEntries[i]!;
      const texture = e.baked?.texture?.isReady() ? e.baked.texture : e.captured && e.probe ? e.probe.texture : null;
      if (!texture) continue;
      setBoxProjection(texture, p.boxProjection ? e.box : null);
      const hit = (e.hit ??= { box: e.box, texture, intensity: 0, projected: false });
      hit.texture = texture;
      hit.intensity = Math.max(0, p.intensity);
      hit.projected = p.boxProjection;
      nb = pushAt(boxes, nb, hit);
      const b = e.box;
      for (let k = 0; k < 11; k++) {
        const v = k === 0 ? b.id : k === 1 ? b.center.x : k === 2 ? b.center.y : k === 3 ? b.center.z : k === 4 ? b.size.x : k === 5 ? b.size.y : k === 6 ? b.size.z : k === 7 ? b.blendDistance : k === 8 ? texture.uniqueId : k === 9 ? hit.intensity : hit.projected ? 1 : 0;
        if (ns < seen.length) {
          if (seen[ns] !== v) {
            seen[ns] = v;
            changed = true;
          }
        } else {
          seen.push(v);
          changed = true;
        }
        ns++;
      }
    }
    if (boxes.length !== nb) boxes.length = nb;
    if (seen.length !== ns) {
      seen.length = ns;
      changed = true;
    }
    if (changed) this.version++;
  }

  /**
   * A probe set to `baked` with a `bakedMap`: load it once (true while it's used, even loading); false
   * to capture instead (no map, or it failed: warned once).
   */
  private syncBaked(p: ReflectionProbe, entry: ProbeEntry): boolean {
    const path = p.refresh === "baked" ? normalizeAssetPath(p.bakedMap) : "";
    const url = path && Assets.has(path) ? Assets.url(path) : "";
    if (entry.baked && (entry.baked.path !== path || entry.baked.url !== url)) {
      this.retire(entry.baked.texture);
      entry.baked = null;
    }
    if (!path) return false;
    if (!entry.baked) {
      entry.baked = { path, url, texture: null, failed: false };
      const baked = entry.baked;
      try {
        if (!url) throw new Error("not in the project");
        baked.texture = CubeTexture.CreateFromPrefilteredData(url, this.scene, ".env");
        baked.texture.onLoadObservable.addOnce(() => baked.texture && (baked.texture.name = `probe:${p.node.name}:baked`));
        const internal = baked.texture.getInternalTexture();
        internal?.onErrorObservable?.addOnce(() => {
          baked.failed = true;
          console.warn(`[myco] reflection probe "${p.node.name}": its baked map "${path}" couldn't load; capturing instead.`);
        });
      } catch {
        baked.failed = true;
        console.warn(`[myco] reflection probe "${p.node.name}": its baked map "${path}" isn't in the project; capturing instead.`);
      }
    }
    if (entry.baked.failed) return false;
    if (entry.baked.texture?.isReady()) {
      this.retire(entry.probe); // a capture made before the map loaded (or before it was set): shown until it has
      entry.probe = null;
    }
    entry.pending = 0;
    entry.captured = true;
    return true;
  }

  /** Free a map a few syncs from now, when nothing draws with it any more. */
  private retire(map: { dispose(): void } | null): void {
    if (map) this.retiring.push({ map, syncs: RETIRE_SYNCS });
  }

  /**
   * Editor (ADR 0110): what a probe sees now, captured afresh, as a prefiltered `.env` file for its `bakedMap`.
   * Rejects when it can't capture (disabled, probes off on this tier, or no frame drawn in time).
   */
  async bake(p: ReflectionProbe): Promise<ArrayBuffer> {
    const e = this.entries.get(p);
    if (!e?.live) throw new Error(`reflection probe "${p.node.name}" can't capture: it's disabled, or the quality tier's reflectionProbes is off.`);
    e.baking++;
    e.captured = false; // the next sync captures again
    try {
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        e.onCaptured.push(done);
        const timer = setTimeout(() => {
          e.onCaptured = e.onCaptured.filter((d) => d !== done);
          reject(new Error(`reflection probe "${p.node.name}" didn't capture in time: is the scene view showing, and has the scene loaded?`));
        }, BAKE_TIMEOUT_MS);
      });
      const capture = e.probe;
      if (!capture) throw new Error(`reflection probe "${p.node.name}" was removed while it baked.`);
      const gone = new Promise<never>((_, reject) => capture.texture.onDisposeObservable.addOnce(() => reject(new Error(`reflection probe "${p.node.name}" changed while it baked.`))));
      const write = async () => {
        const map = await capture.environment(this.copier);
        try {
          return await CreateEnvTextureAsync(map, { imageType: "image/png" });
        } finally {
          map.dispose();
        }
      };
      return await Promise.race([write(), gone]);
    } finally {
      e.baking--;
    }
  }

  /** Whether this frame renders captures (after `sync`). */
  get capturing(): boolean {
    return this.toRender.length > 0;
  }

  /** The captures this frame renders (after `sync`), for their selections (ADR 0542 §3). */
  captures(): readonly ProbeCaptureView[] {
    // Each entry's own record, refilled, in a kept list: no list, record or key a frame (W2-A).
    const out = this.captureList, toRender = this.toRender;
    let n = 0;
    for (let i = 0; i < toRender.length; i++) {
      const e = toRender[i]!;
      if (!e.probe) continue;
      const r = e.record, c = e.box.center;
      r.position[0] = c.x;
      r.position[1] = c.y;
      r.position[2] = c.z;
      r.resolution = e.probe.resolution;
      n = pushAt(out, n, r);
    }
    if (out.length !== n) out.length = n;
    return out;
  }

  /**
   * Render this frame's captures; call before the frame graph runs, with the camera that draws the view. `lists`
   * gives a capture's own render list by its key (ADR 0542 §3), or null for the scene's meshes `sync` was given.
   */
  capture(camera: Camera | null, lists?: (key: string) => AbstractMesh[] | null): void {
    if (!this.toRender.length || !this.copier.ready()) return; // still compiling: they stay pending
    const previous = this.scene.activeCamera;
    if (camera) this.scene.activeCamera = camera; // render targets read the scene's camera for culling and LOD
    for (const e of this.toRender) {
      if (!e.probe) continue;
      const own = lists?.(e.record.key);
      e.own = own ?? null;
      if (own) e.probe.renderList = e.ownList;
      clusterCapture(this.scene, e.record.key); // its list's cluster carriers draw its capture's view (ADR 0781 wave 5)
      e.probe.capture(this.copier);
    }
    clusterCapture(this.scene, null);
    this.scene.activeCamera = previous;
    for (const e of this.toRender) {
      // A bake keeps capturing until every mesh it draws had its shaders for the probe's faces (ADR 0697): a frame
      // graph no longer waits for them, and the capture skips a mesh until they're ready.
      if (e.baking && e.pending === 1 && !e.probe?.ready()) continue;
      if (e.pending > 0 && --e.pending === 0) {
        const read = e.probe?.refreshDiffuse();
        if (read) {
          this.readingBack++;
          void read.finally(() => this.readingBack--);
        }
        for (const done of e.onCaptured.splice(0)) done();
      }
    }
  }

  /** The probes that have captured, as unblended hits: the copies a warm-up draws (ADR 0080). */
  textures(): ProbeHit[] {
    return this.boxes.map((b) => ({ texture: b.texture, intensity: b.intensity, blend: null }));
  }

  /**
   * The hits a warm-up draws each built-in material's probe copy with (ADR 0080): every captured probe
   * unblended, and each one that can blend (a `blendDistance`, and a bigger box overlapping it) blended halfway
   * towards a neighbour (ADR 0110). The blend's shader is the same whichever neighbour and weight
   * (`MYCO_PROBE_BLEND`; the rest are uniforms), so one blended copy per probe covers it.
   */
  warmHits(): ProbeHit[] {
    const hits = this.textures();
    for (const b of this.boxes) {
      if (b.box.blendDistance <= 0) continue;
      const other = this.boxes.find((o) => o !== b && canBlendTowards(b.box, o.box));
      if (!other) continue;
      hits.push({ texture: b.texture, intensity: b.intensity, blend: { texture: other.texture, intensity: other.intensity, weight: 0.5, box: other.projected ? other.box : null } });
    }
    return hits;
  }

  /** Whether any probe has captured (so `lookup` can find one). */
  get any(): boolean {
    return this.boxes.length > 0;
  }

  /**
   * The probe a point reflects (the smallest box holding it), with a neighbour to blend towards near
   * its faces (ADR 0110), or null for the scene's environment.
   */
  lookup(x: number, y: number, z: number): ProbeHit | null {
    if (!this.boxes.length) return null;
    const pick = blendProbes({ x, y, z }, this.boxes.map((b) => b.box));
    const hit = pick && this.boxes.find((b) => b.box === pick.primary);
    if (!pick || !hit) return null;
    const other = pick.secondary && this.boxes.find((b) => b.box === pick.secondary);
    return {
      texture: hit.texture,
      intensity: hit.intensity,
      blend: other ? { texture: other.texture, intensity: other.intensity, weight: pick.weight, box: other.projected ? other.box : null } : null,
    };
  }

  /**
   * ADR 0616's lighting phase: the probes that capture now (enabled, on a tier with probes), how many of them have
   * finished capturing (or use a baked map), and how many captures' diffuse light is still being read back.
   */
  readiness(): { probes: number; captured: number; readingBack: number } {
    let probes = 0, captured = 0;
    for (const e of this.entries.values()) {
      if (!e.live) continue;
      probes++;
      if (e.baked?.texture?.isReady() || (e.captured && e.pending === 0)) captured++;
    }
    return { probes, captured, readingBack: this.readingBack };
  }

  /** How many probes have captured, how many there are, and (set by the renderer) how many meshes reflect one (the probe diagnostics). */
  state(reflecting: number): { captured: number; probes: number; reflecting: number } {
    return { captured: this.boxes.length, probes: this.entries.size, reflecting };
  }

  /**
   * `p` was destroyed: free its capture (and baked map) now instead of at the next `sync`, and stop
   * reflecting or rendering it.
   */
  release(p: ReflectionProbe): void {
    const e = this.entries.get(p);
    if (!e) return;
    const at = this.toRender.indexOf(e);
    if (at >= 0) this.toRender.splice(at, 1);
    this.boxes = this.boxes.filter((b) => b.box !== e.box);
    e.probe?.dispose();
    e.baked?.texture?.dispose();
    this.entries.delete(p);
  }

  dispose(): void {
    for (const e of this.entries.values()) {
      e.probe?.dispose();
      e.baked?.texture?.dispose();
    }
    for (const r of this.retiring) r.map.dispose();
    this.retiring = [];
    this.copier.dispose();
    this.toRender.length = 0;
    this.entries.clear();
  }
}

/**
 * Whether a point can reflect `a` and blend towards `b` (`blendProbes`): the boxes overlap and `a` wins
 * where they do (the smaller box, ties to the lower id, as `pickProbe`).
 */
function canBlendTowards(a: BlendBox, b: BlendBox): boolean {
  const overlap = (["x", "y", "z"] as const).every((k) => Math.abs(a.center[k] - b.center[k]) * 2 < a.size[k] + b.size[k]);
  const va = a.size.x * a.size.y * a.size.z, vb = b.size.x * b.size.y * b.size.z;
  return overlap && (va < vb || (va === vb && a.id < b.id));
}
