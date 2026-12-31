/**
 * @internal The core frame's procedural sky and its clouds (ADR 0112, 0539, 0689, 0725, 0809; ADR 0834; task D12b of
 * milestone CM4), without Babylon: a World's sky asset, or the live sky of the Sky plugin, read into the frame's records
 * {@link SKY_VALUES} and {@link CLOUD_VALUES}, which the core draws and lights the World by (`render-core/src/passes/sky/`).
 *
 * **Two exports, two lines of `parts.ts`**, as the terrain's are: {@link skyDrawer}, the core half of the `sky` drawer,
 * which reads the World in the render features' sync, where the plugin's own sky runs; and {@link skyRows}, a row writer,
 * which puts what it read behind the frame's settings and answers whether the sky's light has come. They share one
 * {@link CoreSky} a core.
 *
 * - **The sun** the sky drives (`lighting.driveSunLight`) is contributed to the lighting (`CoreRenderHost.contributed`),
 *   and none without one. A volumetric layer dims it by its shadow map alone, which the core draws whatever the tier
 *   (ADR 0713), so the light goes as those layers leave it untouched; a flat one dims it by its coverage.
 * - **The Environment's rotation** turns the whole sky, so every direction goes turned.
 * - **A bake** is asked for by its number (`bakeVersion`): `SkyBakeScheduler` says when, after a change of the settings,
 *   of the time or of the World's Fog, whose share of the sky the cube has in it. The light on a lit Fog is the core's to
 *   know, and it bakes again by itself for that one.
 * - **The images** of the moon and of the Milky Way are the frame's own textures (`materialTextures.ts`).
 *
 * **A sky that stands still** is compared with what was packed from it and packed no more: only the clock is written, and
 * nothing is allocated. One whose time runs is packed each frame.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import { VOLUMETRIC_CLOUD_STEPS } from "../../../core/graphics";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { readSkyAsset, type LiveSky } from "../../../sky/skyAsset";
import { cloneSky, hexToLinear, isSkyPath, skyUnitScale, type SkySettings } from "../../../sky/skyFormat";
import { bodyDirections, cloudLight, moonPhase, SkyBakeScheduler, skyLight, starRotation, sunElevation, sunRadiance, sunTint, turnSky } from "../../../sky/skyMath";
import { volumetricLayers } from "../../clouds/cloudFrame";
import { Environment, Fog, Light } from "../../components";
import type { RenderFeature } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { SKY_QUALITY } from "../../sky/skyUniforms";
import { skyPlacedBySun } from "../../sunLight";
import { CLOUD_LAYER_FLAGS, CLOUD_VALUES, SKY_FLAGS, SKY_VALUES } from "../abi";
import type { FrameInputs } from "../CoreHost";
import type { BuiltinDrawerFactory, CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { decodeOnPage, MaterialTextures, type ImageDecoder } from "./materialTextures";
import { waitsFor } from "./worldReady";

/** A record's bytes as they are kept between frames. */
type Kept = DataView<ArrayBuffer>;
interface Field {
  readonly offset: number;
  readonly type: string;
}

/** Writes `values` as `field`'s lanes, from its lane `first`. */
function put(record: Kept, { offset, type }: Field, values: ArrayLike<number>, first = 0): void {
  for (let i = 0; i < values.length; i++) put1(record, type, offset, first + i, values[i]!);
}
function put1(record: Kept, type: string, offset: number, lane: number, value: number): void {
  const v = Number.isFinite(value) ? value : 0;
  if (type === "f32") record.setFloat32(offset + 4 * lane, v, true);
  else if (type === "u32") record.setUint32(offset + 4 * lane, v, true);
  else if (type === "u16") record.setUint16(offset + 2 * lane, v, true);
  else record.setUint8(offset + lane, v);
}

/** Whether two sky settings (plain values, records and lists of them) say the same. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a !== a && b !== b;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  for (const key in x) if (!same(x[key], y[key])) return false;
  for (const key in y) if (!(key in x)) return false;
  return true;
}

/** What of a Fog a sky's cube has in it: whether there is one, its colour, its light, its share, its height fog. */
const FOG_VALUES = 9;
/** How much a number of the fog changes, of itself, before the cube is baked again (`skyFogChanged`). */
const FOG_CHANGED = 0.01;

class CoreSky {
  private readonly images: MaterialTextures;
  private readonly scheduler = new SkyBakeScheduler();
  /** The bakes asked for. */
  private bakes = 0;
  /** Something changed that a bake is of: the scheduler is asked, until it says yes or has nothing it puts off any more. */
  private owed = false;
  private changed = false;
  private putOffUntil = 0;
  private rebakes = 0;

  /** The World has a sky this frame. */
  private live = false;
  /** It is drawn behind the World (`Environment.skybox`), not only its light. */
  private behind = false;
  /** The Environment's map as it is written, and the sky asset it names, if it does. */
  private written = "";
  private path = "";
  /** What the records were packed from: the settings, where a sun Light put the sun, the time, the turn, the tier. */
  private settings: SkySettings | null = null;
  /** The settings with the sun where that Light puts it: what a bake is of. */
  private stood: SkySettings | null = null;
  private readonly sunAxis = new Float64Array(3);
  private placed = false;
  private time = Number.NaN;
  private rotation = Number.NaN;
  private level = "";
  private marched = "";
  private seconds = 0;
  private bakesLight = false;
  private moon = "";
  private milkyWay = "";
  private readonly fog = new Float64Array(FOG_VALUES);
  private readonly bakedFog = new Float64Array(FOG_VALUES);

  private readonly sky: Kept = new DataView(new ArrayBuffer(SKY_VALUES.stride));
  private readonly clouds: Kept = new DataView(new ArrayBuffer(CLOUD_VALUES.stride));

  constructor(
    private readonly context: CoreFrameContext,
    decode: ImageDecoder,
  ) {
    this.images = new MaterialTextures(context, decode);
    waitsFor(context.host, () => this.settled());
  }

  /** The render features' sync: the World's sky as it is now. */
  sync(world: World, liveSky: (world: World) => LiveSky | null): void {
    const env = this.environment(world);
    if (env === null) {
      if (this.live) this.drop();
      return;
    }
    this.behind = env.skybox;
    const live = liveSky(world);
    const settings = live === null ? readSkyAsset(this.path) : live.settings;
    const time = live === null ? settings.sun.timeOfDay : live.currentTime;
    const tier = Graphics.tier, level = tier.shaderLevel, marched = tier.volumetricClouds;
    this.seconds = world.time.realtimeSinceStartup;
    const again = !this.live || this.settings === null || !same(settings, this.settings);
    const moved = this.sunMoved(world, live?._timed ?? false);
    const turned = env.rotation !== this.rotation, tiered = level !== this.level || marched !== this.marched;
    if (again || moved || turned || tiered || time !== this.time) {
      if (again) this.settings = cloneSky(settings);
      this.live = true;
      this.time = time;
      this.rotation = env.rotation;
      this.level = level;
      this.marched = marched;
      this.stood = this.placed ? skyPlacedBySun(world, this.settings!, false) : this.settings!;
      this.pack(this.stood);
      this.changed = true;
      // (the settings it compares hold neither)
      if (tiered || turned) this.scheduler.request();
    }
    this.readFog(world);
    this.schedule(live?._rebakes ?? 0);
  }

  /** The World's first active Environment while its map is a sky asset; else null. */
  private environment(world: World): Environment | null {
    let env: Environment | null = null;
    const all = world._componentsOfType(Environment);
    for (let i = 0; i < all.length && env === null; i++) if (all[i]!.isActiveAndEnabled) env = all[i]!;
    const map = env === null ? "" : env.map;
    if (map !== this.written) {
      this.written = map;
      const path = normalizeAssetPath(map);
      this.path = isSkyPath(path) ? path : "";
    }
    return this.path === "" ? null : env;
  }

  /** Whether the Light flagged as the sun (ADR 0539) stands otherwise than when the sky was packed, or there is another, or none. */
  private sunMoved(world: World, timed: boolean): boolean {
    const lights = world._componentsOfType(Light), axis = this.sunAxis;
    let flagged = 0, x = 0, y = 0, z = 0;
    for (let i = 0; !timed && i < lights.length; i++) {
      const light = lights[i]!;
      if (!light.sun || light.type !== "directional" || !light.isActiveAndEnabled) continue;
      const e = light.node.entity, m = world.worldMatrix(e), o = e * 16;
      // (of several the brightest is the sun, which a change of any may change: each counts)
      flagged++;
      const share = flagged * (1 + light.intensity + light.color.r * 3 + light.color.g * 5 + light.color.b * 7);
      x += m[o + 8]! * share;
      y += m[o + 9]! * share;
      z += m[o + 10]! * share;
    }
    const placed = flagged > 0;
    if (placed === this.placed && x === axis[0] && y === axis[1] && z === axis[2]) return false;
    this.placed = placed;
    axis[0] = x;
    axis[1] = y;
    axis[2] = z;
    return true;
  }

  private readFog(world: World): void {
    const fogs = world._componentsOfType(Fog), v = this.fog;
    let fog: Fog | null = null;
    for (let i = 0; i < fogs.length && fog === null; i++) if (fogs[i]!.isActiveAndEnabled) fog = fogs[i]!;
    v.fill(0);
    if (fog === null) return;
    v[0] = 1;
    v[1] = fog.color.r;
    v[2] = fog.color.g;
    v[3] = fog.color.b;
    v[4] = fog.colorMode === "lit" ? 1 : 0;
    v[5] = fog.affectsSkybox ? fog.skyboxFog : 0;
    if (!fog.heightFog) return;
    v[6] = fog.heightFogDensity;
    v[7] = fog.heightFogBase;
    v[8] = fog.heightFogFalloff;
  }

  private fogChanged(): boolean {
    const a = this.fog, b = this.bakedFog;
    for (let i = 0; i < FOG_VALUES; i++) if (Math.abs(a[i]! - b[i]!) > FOG_CHANGED * Math.max(Math.abs(a[i]!), Math.abs(b[i]!), 1e-6)) return true;
    return false;
  }

  /** Asks for a bake when one is due. The scheduler writes the settings out to compare them, so it is asked only while something changed. */
  private schedule(rebakes: number): void {
    const settings = this.stood!, light = settings.lighting;
    this.bakesLight = light.bake;
    if (!light.bake) return;
    const size = Math.min(light.bakeSize, SKY_QUALITY[Graphics.tier.shaderLevel].maxBakeSize), at = SKY_VALUES.fields.bakeSize.offset;
    if (rebakes !== this.rebakes || size !== this.sky.getUint16(at, true)) {
      this.rebakes = rebakes;
      this.sky.setUint16(at, size, true);
      this.scheduler.invalidate();
      this.changed = true;
    }
    if (this.fogChanged()) {
      this.scheduler.request();
      this.changed = true;
    }
    const now = performance.now() / 1000;
    if (this.changed) {
      this.changed = false;
      this.owed = true;
      this.putOffUntil = now + light.rebakeInterval;
    }
    if (!this.owed) return;
    const due = this.scheduler.update(now, settings, this.time);
    this.owed = !due && now < this.putOffUntil;
    if (!due) return;
    this.bakedFog.set(this.fog);
    this.bakes++;
    this.sky.setUint32(SKY_VALUES.fields.bakeVersion.offset, this.bakes, true);
  }

  /** Packs `placed`, the sky's settings with its sun where it stands, into the records; contributes its sun. */
  private pack(placed: SkySettings): void {
    const s = turnSky(placed, this.rotation), time = this.time, r = this.sky, f = SKY_VALUES.fields;
    const quality = SKY_QUALITY[Graphics.tier.shaderLevel];
    const { sun, moon } = bodyDirections(s, time);
    const units = skyUnitScale(s);
    const flags = SKY_FLAGS.LIVE | (s.mode === "gradient" ? SKY_FLAGS.GRADIENT : 0) | (s.physicalUnits ? SKY_FLAGS.PHYSICAL : 0) | (s.lighting.bake ? SKY_FLAGS.BAKE : 0);
    const one = (field: Field, value: number): void => put1(r, field.type, field.offset, 0, value);
    one(f.flags, flags);
    one(f.viewSteps, quality.viewSteps);
    one(f.lightSteps, quality.lightSteps);
    one(f.cloudOctaves, quality.cloudOctaves);
    one(f.exposure, s.exposure);
    one(f.unitScale, units);
    put(r, f.sunDirection, sun);
    one(f.sunRadiance, sunRadiance(s));
    put(r, f.moonDirection, moon);
    one(f.moonLight, s.moon.enabled ? 0.5 * (1 - Math.cos(2 * Math.PI * moonPhase(s))) : 0);
    put(r, f.sunTint, sunTint(s, sunElevation(sun)));
    one(f.sunDiscSize, s.sunDisc.size);
    put(r, f.sunDiscColor, hexToLinear(s.sunDisc.color));
    one(f.sunDiscIntensity, s.sunDisc.enabled ? s.sunDisc.intensity : 0);
    one(f.sunDiscGlow, s.sunDisc.glow);
    one(f.moonDiscSize, s.moon.size);
    one(f.moonDiscIntensity, s.moon.enabled ? s.moon.intensity : 0);
    one(f.moonDiscGlow, s.moon.glow);
    put(r, f.moonColor, hexToLinear(s.moon.color));
    one(f.rayleigh, s.atmosphere.rayleigh);
    one(f.mie, s.atmosphere.mie);
    one(f.mieAnisotropy, s.atmosphere.mieAnisotropy);
    put(r, f.groundAlbedo, hexToLinear(s.atmosphere.groundColor));
    // the sky's own light on level ground, in the air's units (ADR 0705)
    const light = skyLight(s, time);
    const onGround = (light.intensity / units / 2 ** s.exposure) * Math.max(light.direction[1]!, 0) / Math.PI;
    for (let i = 0; i < 3; i++) put1(r, f.groundLight.type, f.groundLight.offset, i, light.color[i]! * onGround);
    put(r, f.gradientZenith, hexToLinear(s.gradient.zenith));
    put(r, f.gradientHorizon, hexToLinear(s.gradient.horizon));
    put(r, f.gradientGround, hexToLinear(s.gradient.ground));
    one(f.gradientSharpness, s.gradient.sharpness);
    one(f.starDensity, s.stars.density);
    one(f.starBrightness, s.stars.enabled ? s.stars.brightness : 0);
    one(f.starTwinkle, s.stars.twinkle);
    one(f.milkyWayIntensity, s.stars.milkyWayIntensity);
    put(r, f.starRotation, starRotation(s, time));
    put(r, f.horizonColor, hexToLinear(s.horizon.color));
    one(f.horizonBlend, s.horizon.fogBlend);
    one(f.horizonHeight, s.horizon.height);
    this.moon = this.use(this.moon, s.moon.enabled ? s.moon.texture : "");
    this.milkyWay = this.use(this.milkyWay, s.stars.enabled ? s.stars.milkyWay : "");
    this.packClouds(s);

    const contribute = this.context.renderHost.lighting.contribute;
    contribute({ sun: s.lighting.driveSunLight ? (volumetricLayers(s, "low").length > 0 ? skyLight(s, time, 1) : light) : null });
  }

  private packClouds(s: SkySettings): void {
    const r = this.clouds, f = CLOUD_VALUES.fields;
    const { lit, ambient } = cloudLight(s, this.time);
    const steps = Graphics.tier.volumetricClouds;
    put1(r, f.viewSteps.type, f.viewSteps.offset, 0, steps === "off" ? 0 : VOLUMETRIC_CLOUD_STEPS[steps]);
    put(r, f.light, lit);
    put(r, f.ambient, ambient);
    for (let i = 0; i < f.layerFlags.lanes; i++) {
      const c = s.clouds[i];
      const lane = (field: Field, value: number): void => put1(r, field.type, field.offset, i, value);
      lane(f.layerFlags, c?.enabled ? CLOUD_LAYER_FLAGS.ENABLED | (c.type === "volumetric" ? CLOUD_LAYER_FLAGS.VOLUMETRIC : 0) : 0);
      if (!c) continue;
      lane(f.coverage, c.coverage);
      lane(f.density, c.density);
      lane(f.scale, c.scale);
      lane(f.speed, c.speed);
      lane(f.direction, ((c.direction + s.sun.northOffset) * Math.PI) / 180);
      lane(f.altitude, c.altitude);
      lane(f.bottom, c.bottom);
      lane(f.top, c.top);
      lane(f.cloudType, c.cloudType);
      put(r, f.color, hexToLinear(c.color), 3 * i);
    }
  }

  /** Holds the image at `path` in the place of `was`; what is held. */
  private use(was: string, path: string): string {
    const next = normalizeAssetPath(path);
    if (next === was) return was;
    if (next !== "") this.images.textureId(next, "color");
    if (was !== "") this.images.release(was, "color");
    return next;
  }

  /** Puts the sky behind the frame's settings. */
  prepare(settings: FrameInputs): void {
    if (!this.live) return;
    this.images.step();
    const f = SKY_VALUES.fields, r = this.sky, records = settings.records!;
    r.setFloat64(f.seconds.offset, this.seconds, true);
    r.setUint32(f.moonTexture.offset, this.moon === "" ? 0 : this.images.whole(this.moon, "color"), true);
    r.setUint32(f.milkyWayTexture.offset, this.milkyWay === "" ? 0 : this.images.whole(this.milkyWay, "color"), true);
    copy(r, records.data, records.add(SKY_VALUES));
    if (this.clouds.getUint16(CLOUD_VALUES.fields.layerFlags.offset, true) !== 0) copy(this.clouds, records.data, records.add(CLOUD_VALUES));
  }

  /**
   * Whether the sky is as it will stay (ADR 0189): its images have come or can't, and the World is lit by the last bake
   * asked for. True without a sky.
   */
  settled(): boolean {
    if (!this.live) return true;
    if (!this.landed(this.moon) || !this.landed(this.milkyWay)) return false;
    return !this.bakesLight || this.lit();
  }

  private landed(image: string): boolean {
    return image === "" || this.images.whole(image, "color") !== 0 || this.images.failure(image, "color") !== null;
  }

  /** The sky's diagnostics, by the Sky plugin's names (`SkyState`), without the clouds' shadow at the camera, which the core reads back for nobody. */
  diagnostics(): unknown {
    const live = this.live, clouds = live && this.marched !== "off" && volumetricLayers(this.settings!, "low").length > 0;
    return { active: live, drawn: live && this.behind, bakes: this.bakes, baked: live && this.bakesLight && this.lit(), time: live ? this.time : 0, lastBakeMs: 0, volumetricClouds: clouds };
  }

  /** The World is lit by the last bake asked for. */
  private lit(): boolean {
    return this.bakes !== 0 && this.context.host.diagnostics().environmentSettled === this.bakes;
  }

  /** The World has no sky any more. */
  drop(): void {
    this.live = false;
    this.settings = this.stood = null;
    this.moon = this.use(this.moon, "");
    this.milkyWay = this.use(this.milkyWay, "");
    this.scheduler.invalidate();
    this.context.renderHost.lighting.contribute({ sun: null });
  }
}

/** Copies a record's fields, behind its header, to its place in the frame's. */
function copy(record: Kept, into: DataView, at: number): void {
  for (let word = 4; word < record.byteLength; word += 4) into.setUint32(at + word, record.getUint32(word));
}

/** No live sky: the asset as it is saved. */
const asSaved = (): null => null;

const skies = new WeakMap<object, CoreSky>();
function skyOf(context: CoreFrameContext, decode: ImageDecoder): CoreSky {
  let sky = skies.get(context.host);
  if (sky === undefined) skies.set(context.host, (sky = new CoreSky(context, decode)));
  return sky;
}

/** The two halves with the images decoded by `decode`. */
export const skyWith = (decode: ImageDecoder): { readonly drawer: BuiltinDrawerFactory<"sky">; readonly rows: RowWriterFactory } => ({
  drawer: (context, options): RenderFeature => {
    const sky = skyOf(context, decode);
    return { sync: (world) => sky.sync(world, options.liveSky ?? asSaved), diagnostics: () => sky.diagnostics(), dispose: () => sky.drop() };
  },
  rows: (context): RowWriter => {
    const sky = skyOf(context, decode);
    return {
      sync() {},
      prepare: (_capacities, settings) => sky.prepare(settings),
      settled: () => sky.settled(),
      releaseWorld: () => sky.drop(),
      dispose: () => sky.drop(),
    };
  },
});

/** The `sky` drawer's core half, and the row writer that sends what it read: the images decoded on the page. */
export const { drawer: skyDrawer, rows: skyRows } = skyWith(decodeOnPage);
