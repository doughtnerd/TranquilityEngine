/**
 * @internal The core frame's fog (ADR 0071, 0110, 0675, 0701, 0814; ADR 0834; task D12a of milestone CM4), without
 * Babylon: the row writer that reads a World's `Fog` into the frame's settings ({@link FogInputs}), and its `FogVolume`s
 * into the core's fog volume table (16). What Babylon does with the same components (`babylon/fog.ts`) is its oracle.
 *
 * **The Fog** is the World's first active one. Its numbers go as the component has them: what they are held to, and the
 * colours out of sRGB, is the core's (`render-core/src/lights/fog.rs`). The height fog's base goes from the render
 * origin. A World without one has no fog in its settings, and its volumes stay: they are fog of their own.
 *
 * - **`FOG_FLAGS.VOLUMETRIC`** is that volumetric fog runs: the Fog asks for it and the tier has a grid for it. The
 *   tier's grid is in the wind's fourth number, which the layout leaves unused: 1 low, 2 medium, 3 high.
 * - **`fog_light`** w is one less the share of the analytic fog that the World's IndoorFog zones leave the main camera
 *   (`indoorFog.ts`; the enabled camera with the least depth). Its rgb stays 0: the light that reaches a `lit` fog is
 *   what the core's lighting has (the suns, the ambient light, the environment), and the host has no environment's
 *   harmonics to add to it.
 * - **`fog_material`** stays 0: the core does not make the medium of a fog graph.
 *
 * **A volume's row** is made when the volume is first seen and freed when it goes. It is written again when what it holds
 * changes: its fields, its node's place and size, the render origin. A volume with no size, or a node scaled to
 * nothing, keeps its row and the core leaves it out. Which volumes a view draws is the core's (`lights/volumes.rs`),
 * whose lists are the lights stage's: this asks for it while there is a volume, and says the tier's particle quality, on
 * which a view draws 8 or 4.
 *
 * A steady frame compares and writes no row, and allocates nothing.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import type { World } from "../../../core/World";
import type { Camera } from "../../camera";
import { Fog, FogVolume, type FogMode } from "../../components";
import { Graphics } from "../../Graphics";
import { indoorFogScale } from "../../indoorFog";
import { renderSpace } from "../../renderOrigin";
import { FOG_FLAGS, FOG_MODE_EXPONENTIAL, FOG_MODE_LINEAR, FOG_MODE_NONE, FOG_VOLUME, FOG_VOLUME_FLAGS, FRAME_FLAGS, PARTICLE_QUALITY_HIGH, PARTICLE_QUALITY_LOW, PARTICLE_QUALITY_MEDIUM } from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import { FOG_VALUE, FOG_VALUES } from "../fog/fogInputs";
import { frameCameras, viewRowOf } from "./frameCameras";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";

const MODES: Readonly<Record<FogMode, number>> = { none: FOG_MODE_NONE, linear: FOG_MODE_LINEAR, exponential: FOG_MODE_EXPONENTIAL };
/** The grids by the tier's `volumetricFog` (`volumetricGrid.ts`; `render-core/src/passes/froxels/grid.rs`' `quality`). */
const GRIDS = { off: 0, low: 1, medium: 2, high: 3 } as const;

const PARTICLES = { high: PARTICLE_QUALITY_HIGH, medium: PARTICLE_QUALITY_MEDIUM, low: PARTICLE_QUALITY_LOW } as const;

/** What a volume's row holds, in {@link Mirrored.held}: its matrix, colour and density, falloff, noise, wind and flags. */
const LOOK = 16, FALLOFF = 20, NOISE = 21, WIND = 23, FLAGS = 26, HELD = 27;

interface Mirrored {
  /** The row's handle; 0: none yet. */
  handle: number;
  /** What the row holds, by {@link HELD}'s places. */
  readonly held: Float32Array;
  written: boolean;
  /** The last frame that saw it. */
  seen: number;
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

class FogRows implements RowWriter {
  private world: World | null = null;
  private fog: Fog | null = null;
  private readonly values = new Float32Array(FOG_VALUES);
  private readonly cameras: Camera[] = [];
  private readonly mirrored = new Map<FogVolume, Mirrored>();
  /** What a volume's row is to hold, while it is worked out. */
  private readonly wanted = new Float32Array(HELD);
  private stamp = 0;

  constructor(private readonly context: CoreFrameContext) {}

  sync(world: World): void {
    this.world = world;
    const all = world._componentsOfType(Fog);
    let fog: Fog | null = null;
    for (let i = 0; i < all.length && fog === null; i++) if (all[i]!.isActiveAndEnabled) fog = all[i]!;
    this.fog = fog;
  }

  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const world = this.world, host = this.context.host;
    if (world === null) return;
    const volumes = world._componentsOfType(FogVolume).length;
    settings.particleQuality = PARTICLES[Graphics.tier.particles];
    if (volumes > 0) {
      capacities.fogVolumes = Math.max(capacities.fogVolumes ?? 0, volumes);
      host.requestStages(FRAME_FLAGS.LIGHTS);
      // (the table has no row until it is asked for one)
      if (this.mirrored.size < volumes) host.reserve(FOG_VOLUME.id, volumes);
    }
    if (this.fog !== null) this.settle(world, this.fog, settings);
  }

  /** The frame's settings of `fog`. */
  private settle(world: World, fog: Fog, settings: FrameInputs): void {
    const v = this.values, { color, distance, height, volumetric, albedo, wind, light } = FOG_VALUE;
    const grid = fog.volumetric ? GRIDS[Graphics.tier.volumetricFog] : 0;
    v[color] = finite(fog.color.r);
    v[color + 1] = finite(fog.color.g);
    v[color + 2] = finite(fog.color.b);
    v[distance] = finite(fog.near);
    v[distance + 1] = finite(fog.far);
    v[distance + 2] = finite(fog.density);
    v[distance + 3] = finite(fog.skyboxFog);
    v[height] = finite(fog.heightFogDensity);
    v[height + 1] = finite(fog.heightFogBase - settings.renderOrigin[1]!);
    v[height + 2] = finite(fog.heightFogFalloff);
    v[volumetric] = finite(fog.volumetricDistance);
    v[volumetric + 1] = finite(fog.anisotropy);
    v[volumetric + 2] = finite(fog.ambient);
    v[volumetric + 3] = finite(fog.noise);
    v[albedo] = finite(fog.albedo.r);
    v[albedo + 1] = finite(fog.albedo.g);
    v[albedo + 2] = finite(fog.albedo.b);
    v[albedo + 3] = finite(fog.noiseScale);
    v[wind] = finite(fog.wind.x);
    v[wind + 1] = finite(fog.wind.y);
    v[wind + 2] = finite(fog.wind.z);
    v[wind + 3] = grid;
    v[light + 3] = this.kept(world);
    settings.fog = v;
    settings.fogMode = MODES[fog.mode] ?? FOG_MODE_LINEAR;
    settings.fogFlags =
      (fog.heightFog ? FOG_FLAGS.HEIGHT : 0) |
      (fog.affectsSkybox ? FOG_FLAGS.AFFECTS_SKYBOX : 0) |
      (fog.colorMode === "lit" ? FOG_FLAGS.LIT : 0) |
      (grid > 0 ? FOG_FLAGS.VOLUMETRIC : 0) |
      (fog.temporal ? FOG_FLAGS.TEMPORAL : 0) |
      (fog.volumetricSampling === "jittered" ? FOG_FLAGS.SAMPLING_JITTERED : 0) |
      (fog.volumetricSampling === "jitteredSupersampled" ? FOG_FLAGS.SAMPLING_SUPERSAMPLED : 0);
  }

  /** How much of the analytic fog the World's IndoorFog zones keep from the main camera, 0 to 1. */
  private kept(world: World): number {
    const cameras = this.cameras;
    frameCameras(world, cameras);
    if (cameras.length === 0) return 0;
    let main = cameras[0]!;
    for (let i = 0; i < cameras.length; i++) if (viewRowOf(cameras, i) === 0) main = cameras[i]!;
    const e = main.node.entity, matrix = renderSpace(world).matrix(world, e), o = e * 16;
    return 1 - indoorFogScale(world, matrix[o + 12]!, matrix[o + 13]!, matrix[o + 14]!);
  }

  write(): void {
    const world = this.world, map = this.mirrored;
    if (world === null) return;
    const volumes = world._componentsOfType(FogVolume);
    if (volumes.length === 0 && map.size === 0) return;
    const host = this.context.host, stamp = ++this.stamp;
    for (let i = 0; i < volumes.length; i++) {
      const volume = volumes[i]!;
      let m = map.get(volume);
      if (m === undefined) {
        m = { handle: 0, held: new Float32Array(HELD), written: false, seen: 0 };
        map.set(volume, m);
      }
      m.seen = stamp;
      this.read(world, volume);
      if (m.written && this.holds(m.held)) continue;
      if (m.handle === 0 && (m.handle = host.alloc(FOG_VOLUME.id)) === 0) continue; // full: the table grows with the next frame's `frame_begin`
      m.written = this.put(m.handle, volume);
      // (a stale handle: the host was replaced under it)
      if (!m.written) m.handle = 0;
      m.held.set(this.wanted);
    }
    if (map.size > volumes.length) for (const [volume, m] of map) if (m.seen !== stamp) this.drop(volume, m);
  }

  release(component: Component): void {
    if (!(component instanceof FogVolume)) return;
    const m = this.mirrored.get(component);
    if (m !== undefined) this.drop(component, m);
  }

  releaseWorld(): void {
    for (const [volume, m] of this.mirrored) this.drop(volume, m);
    this.world = null;
    this.fog = null;
    this.cameras.length = 0;
  }

  /** What `volume`'s row is to hold, into {@link wanted}. */
  private read(world: World, volume: FogVolume): void {
    const w = this.wanted, node = volume.node, radius = Math.max(0, finite(volume.radius));
    if (node.transform) {
      const matrix = renderSpace(world).matrix(world, node.entity), o = node.entity * 16;
      // the unit sphere's matrix: the axes a radius long, the place as it is
      for (let i = 0; i < 12; i++) w[i] = matrix[o + i]! * radius;
      for (let i = 12; i < 16; i++) w[i] = matrix[o + i]!;
    } else for (let i = 0; i < 16; i++) w[i] = i % 5 === 0 ? (i === 15 ? 1 : radius) : 0;
    w[LOOK] = finite(volume.color.r);
    w[LOOK + 1] = finite(volume.color.g);
    w[LOOK + 2] = finite(volume.color.b);
    w[LOOK + 3] = finite(volume.density);
    w[FALLOFF] = finite(volume.falloff);
    w[NOISE] = finite(volume.noise);
    w[NOISE + 1] = finite(volume.noiseScale);
    w[WIND] = finite(volume.wind.x);
    w[WIND + 1] = finite(volume.wind.y);
    w[WIND + 2] = finite(volume.wind.z);
    w[FLAGS] = FOG_VOLUME_FLAGS.LIVE | (volume.isActiveAndEnabled ? FOG_VOLUME_FLAGS.ENABLED : 0) | (volume.volumetricOnly ? FOG_VOLUME_FLAGS.VOLUMETRIC_ONLY : 0);
  }

  private holds(held: Float32Array): boolean {
    const wanted = this.wanted;
    for (let i = 0; i < HELD; i++) if (held[i] !== wanted[i]) return false;
    return true;
  }

  /** Writes {@link wanted} into the row `handle` names; false for a stale handle. */
  private put(handle: number, volume: FogVolume): boolean {
    const host = this.context.host, row = host.meshes.markWritten(FOG_VOLUME, handle), w = this.wanted;
    if (row === 0) return false;
    const t = host.table(FOG_VOLUME);
    t.flags[row] = w[FLAGS]!;
    for (let i = 0; i < 16; i++) t.world[row * 16 + i] = w[i]!;
    for (let i = 0; i < 4; i++) t.colorDensity[row * 4 + i] = w[LOOK + i]!;
    t.falloff[row] = w[FALLOFF]!;
    t.noise[row * 4] = w[NOISE]!;
    t.noise[row * 4 + 1] = w[NOISE + 1]!;
    for (let i = 0; i < 3; i++) t.wind[row * 4 + i] = w[WIND + i]!;
    t.material[row] = 0;
    t.owner[row] = volume.node.entity;
    return true;
  }

  private drop(volume: FogVolume, m: Mirrored): void {
    if (m.handle !== 0) this.context.host.free(FOG_VOLUME.id, m.handle);
    this.mirrored.delete(volume);
  }
}

/** The fog's row writer: registered in `parts.ts`. */
export const fogRows: RowWriterFactory = (context) => new FogRows(context);
