/**
 * @internal The core frame's light rows (ADR 0834; `docs/design/0827-render-core/core-frame.md` §5.4, task F4): the row
 * writer that mirrors a World's `Light` components into the core's light table
 * (14) from the engine's components and the render host's records, without Babylon. It is the hybrid path's light
 * writer (`render/core/LightWriter.ts`, ADR 0827 task B24) fed from the components instead of Babylon's lights.
 *
 * **What a row holds** is what Babylon's lighting rig hands its lights (`render/babylon/lighting.ts`, read as the oracle
 * of this file's tests, each rule with its line there):
 * - the position and the way it shines: the node's render-space world matrix, its +Z axis normalised (`pose`, 1131 to 1158);
 * - the colour in linear space, by the sRGB curve (`core/colorSpace.ts`, ruling R131; Babylon raises each channel to 2.2:
 *   `mirror`, 985);
 * - the intensity in the shader's scale: `intensity × lightIntensityScale` for a physical unit, the intensity itself for
 *   `legacy`, never below 0; of a spot in candela with an IES profile, the profile's peak times the intensity (`intensityOf`, 982);
 * - the reach (`range`; a range of 0 or less is "no limit", as Babylon's `lightRange`, 193) and a spot's cone: the full
 *   angle clamped to 1° to 179°, the inner angle `angle × (1 − softness)` with the softness clamped to 0 to 1 (1164);
 * - an area light's shape, and its width and height in metres. Its reach is its `range` too, from its centre, as Unreal's
 *   rect light has its attenuation radius and Godot's area light its range (Babylon's path never reads it of one). A tier
 *   whose `areaLights` is 0 draws none; above 0 the number limits nothing here, as every light is in the core's clusters (ruling R161);
 * - its node's +X, which an area light's width, a tube and a cookie lie along; its cookie and a spot's profile by their
 *   rows in the light atlas (`lightAtlasRows.ts`, which chooses the lights that have their cookie); and `cookieTiling`: a
 *   directional light's metres a repeat covers and its shift, with y below 0 for a node that is mirrored, whose +Y is the
 *   other way round (of every other light, y's sign alone is read);
 * - the layers it lights: `cullingMask` as a bit set (all ones for Everything), 0 lights nothing (`setLightLayers`,
 *   `layerMasks.ts` 44);
 * - the World's sun (`worldSun`: the flagged directional light, else the brightest) carries `MAIN`, and while a feature
 *   contributes a sun to the lighting rig (`CoreRenderHost.contributed`, ADR 0252) that light shines as the sky has it:
 *   along `−direction`, with the contributed linear colour and intensity (`applySun`, 853 to 859);
 * - the flags: `ENABLED` while the component is active and enabled (a light that is off keeps its row, as Babylon keeps
 *   its light at zero intensity), `CASTS_SHADOWS`, `CONTACT_SHADOWS`, `BAKED` and `MAIN`; and `CASCADED` on the first directional lights that cast and are on, in
 *   the World's order, up to the tier's `cascadedLights` (`lights/cascadedLights.ts`, the rule `syncLights` applies), on a
 *   tier with shadows and more than one cascade;
 * - **a `baked` light** (`BAKED`) while the World draws with its lightmaps and no dynamic GI lights it (`mirror`, 963):
 *   its light is in the atlases, so the row lights nothing, of no brightness and on no layer, and casts nothing. It stays
 *   `ENABLED`: a World whose lights are all baked has lights, and gets no default rig. Were it the sun, no other light is
 *   (the sky's sun is its, `applySun`'s caller, 527), and it takes no light's place among those with cascades.
 * - the shadow columns of a light that is not ambient (layout revision 10; `shadowColumns`): bias, normal bias, softness,
 *   a directional light's `shadowArea`, the filter it asks for, the emitter's size, the method; the map size and the
 *   cascade count stay 0 (the tier's: the component has none of its own). The tier's own shadow values go to the frame's
 *   settings in `prepare` (`tierShadows`).
 * - how strongly it lights volumetric fog: `volumetricIntensity`, never below 0 (`babylon/fog.ts`, 221 and 234; the fog
 *   multiplies it by the intensity);
 * - its `importance`: its brightness (intensity in the shader's scale times the colour's luminance), the order a view
 *   keeps its non-clustered lights in.
 *
 * **Not here**: the default sun and ambient a World with no light gets on Babylon's side (`addDefaultLights`): the row of
 * the lighting rig that sets them waits for the colour pass (F5).
 *
 * **Cost.** A steady frame reads each light's version, node transform version, render origin and colour (a map
 * lookup a light) and writes nothing: a light is rewritten only when one of them moved. Nothing is allocated a frame.
 * A removed light's row is given back (`release`, or the sweep of a light that left the World unannounced).
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import { srgbToLinear } from "../../../core/colorSpace";
import { SHADOW_MAP_SIZE, type ShadowQuality } from "../../../core/graphics";
import type { World } from "../../../core/World";
import { Light } from "../../components";
import { effectiveLightUnit, lightIntensityScale } from "../../exposure";
import { Graphics } from "../../Graphics";
import { CASTER_SETTLE_FRAMES } from "../../lights/casterMotion";
import { CASCADE_BLEND, CASCADE_LAMBDA, SMALL_CASTER, cascadedLightLimit, pickCascadedLights } from "../../lights/cascadedLights";
import { renderSpace } from "../../renderOrigin";
import {
  AREA_SHAPE_DISC,
  AREA_SHAPE_RECTANGLE,
  AREA_SHAPE_TUBE,
  CASCADES_MOST,
  LIGHT,
  LIGHT_FLAGS,
  LIGHT_KIND_AMBIENT,
  LIGHT_KIND_AREA,
  LIGHT_KIND_DIRECTIONAL,
  LIGHT_KIND_POINT,
  LIGHT_KIND_SPOT,
  SHADOW_FILTER_PCF,
  SHADOW_FILTER_PCSS,
  SHADOW_METHOD_AUTO,
  SHADOW_METHOD_MAP,
  SHADOW_METHOD_TRACED,
  SHADOW_QUALITY_HIGH,
  SHADOW_QUALITY_LOW,
  SHADOW_QUALITY_MEDIUM,
  SHADOW_QUALITY_OFF,
  SHADOW_QUALITY_ULTRA,
  TIER_FLAGS,
  type TableViews,
} from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import { LightWriter, lightRow, type LightRow } from "../LightWriter";
import { mainLightOf } from "./mainLight";
import { LightAtlasRows } from "./lightAtlasRows";
import { lightmapsDrawn } from "./lightmapRows";
import { listRoom } from "./listRoom";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";

/** The tier's `shadows` as `FrameSettings.shadow_quality` (off: the plan writes no shadow row). */
const SHADOW_QUALITY: Record<ShadowQuality, number> = {
  off: SHADOW_QUALITY_OFF,
  low: SHADOW_QUALITY_LOW,
  medium: SHADOW_QUALITY_MEDIUM,
  high: SHADOW_QUALITY_HIGH,
  ultra: SHADOW_QUALITY_ULTRA,
};

/** What the writer last wrote for one light, to leave a light that did not change alone. */
interface Mirrored {
  /** The row's handle (0: none yet, or the host refused it). */
  handle: number;
  /** The row the handle named at the last write (0: not written). */
  row: number;
  /** What the row was written from. */
  version: number;
  transform: number;
  origin: number;
  active: boolean;
  /** Its light is the lightmaps' (see the file's header). */
  out: boolean;
  main: boolean;
  /** The row carried `CASCADED` (the first lights of the World's order that cast, on a tier with cascades). */
  cascaded: boolean;
  /** The sky's sun contribution the row was written with (the writer's `sunEpoch`), −1 for a light that is not main. */
  sun: number;
  r: number;
  g: number;
  b: number;
  /** Its cookie's row in the light atlas and its profile's, each plus one, and the profile's peak; 0: none. */
  cookie: number;
  ies: number;
  peak: number;
  /** A directional light's cookie: its size and its shift, which a project may move without the light's version. */
  sizeX: number;
  sizeY: number;
  shiftX: number;
  shiftY: number;
  /** The frame this light was last seen in the World's list. */
  seen: number;
}

const DEG = Math.PI / 180;

/** A channel of a light's colour as linear light; below 0 there is none, above 1 a light may be. */
const linear = (c: number): number => srgbToLinear(Math.max(0, c));

/**
 * How bright a light looks, to pick the sun: `worldSun`'s measure (`sunLight.ts`: intensity × the colour's Rec. 709
 * luminance in linear space), here for the light as written, so by the row's own linear colour: the core ranks the rows
 * by the same number (`render-core/src/lights/mod.rs`).
 */
function brightness(l: Light): number {
  const { r, g, b } = l.color;
  return Math.max(0, l.intensity) * (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));
}

/** The kind column of a light's type, or −1 for one that is no light's. */
function kindOf(type: string): number {
  switch (type) {
    case "directional":
      return LIGHT_KIND_DIRECTIONAL;
    case "point":
      return LIGHT_KIND_POINT;
    case "spot":
      return LIGHT_KIND_SPOT;
    case "ambient":
      return LIGHT_KIND_AMBIENT;
    case "area":
      return LIGHT_KIND_AREA;
    default:
      return -1;
  }
}

const areaShapeOf = (shape: string): number => (shape === "disc" ? AREA_SHAPE_DISC : shape === "tube" ? AREA_SHAPE_TUBE : AREA_SHAPE_RECTANGLE);

/** The most plain directional maps the core's shadow plan draws a frame (`render_plan::shadows::PLAIN_MAPS_MOST`). */
const PLAIN_MAPS_MOST = 4;

/** What `pickCascadedLights` fills: the chosen lights, in order (at most `CASCADED_LIGHTS_MAX`). */
interface Picked {
  readonly items: Light[];
  count: number;
  /** The `baked` lights light nothing: none of them is taken. */
  bakedOut: boolean;
  push(l: Light): void;
}

/** `worldSun`'s rule (`sunLight.ts`), without its allocation: the flagged directional light, else the brightest. */
function sunOf(lights: readonly Light[]): Light | null {
  let flagged: Light | null = null, brightest: Light | null = null;
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]!;
    if (l.type !== "directional" || !l.isActiveAndEnabled) continue;
    if (!brightest || brightness(l) > brightness(brightest)) brightest = l;
    if (l.sun && (!flagged || brightness(l) > brightness(flagged))) flagged = l;
  }
  return flagged ?? brightest;
}

/** The intensity a light's row has: its own in its unit's scale, an IES profile's peak `peak` for one with the profile `ies`. */
function intensityOf(l: Light, ies: number, peak: number): number {
  const unit = effectiveLightUnit(l.type, l.unit ?? "legacy");
  const intensity = Math.max(0, l.intensity);
  if (unit === "candela" && ies !== 0) return intensity * peak;
  return unit === "legacy" ? intensity : intensity * lightIntensityScale(l.type, unit, l.width, l.height, l.areaShape);
}

/** The writer of one surface: see the file's header. */
class LightRows implements RowWriter {
  private readonly writer = new LightWriter();
  /** The main light being worked out ({@link followMain}). */
  private readonly main = new Float32Array(6);
  private readonly row: LightRow = lightRow();
  private readonly mirrored = new Map<Light, Mirrored>();
  private world: World | null = null;
  /** The frame's settings, as the writers after this one leave them too. */
  private inputs: FrameInputs | null = null;
  /** Lights the World holds that have rows. */
  private wanted = 0;
  /** The directional lights that cast, and the shadow views of the spot and point lights that cast (one, six). */
  private casting = 0;
  private localViews = 0;
  /** Counts the frames written, to tell the lights a frame saw from those that left. */
  private stamp = 0;
  /** The sky's sun contribution as last seen, and a counter that moves when it changes. */
  private sunEpoch = 0;
  private sunSeen = false;
  private sunD0 = 0;
  private sunD1 = 0;
  private sunD2 = 0;
  private sunR = 0;
  private sunG = 0;
  private sunB = 0;
  private sunI = 0;
  /** What `tierShadows` last worked out, and for which tier. */
  private tier: object | null = null;
  private quality = 0;
  private mapLog2 = 0;
  private cascades = 0;
  private lightLimit = 0;
  private threshold = 0;
  private soft = 0;
  private distance = 0;
  private cascading = false;
  /** The lights chosen for cascades this frame. */
  private readonly picked: Picked = { items: [], count: 0, bakedOut: false, push(l) { if (!this.bakedOut || l.bakeMode !== "baked") this.items[this.count++] = l; } };

  /** The cookies' images and the profiles. */
  private readonly atlas: LightAtlasRows;
  /** Whether the baked lights shine in the lightmaps alone, as of the last frame written. */
  private bakedOut = false;

  constructor(private readonly context: CoreFrameContext) {
    this.atlas = new LightAtlasRows(context);
  }

  sync(world: World): void {
    this.world = world;
    const lights = world._componentsOfType(Light);
    let wanted = 0, suns = 0, spots = 0, points = 0;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]!;
      if (kindOf(l.type) < 0) continue;
      wanted++;
      if (!l.castShadows) continue;
      if (l.type === "directional") suns++;
      else if (l.type === "spot") spots++;
      else if (l.type === "point") points++;
    }
    this.wanted = wanted;
    this.casting = suns;
    this.localViews = spots + 6 * points;
    this.followMain(world, lights);
  }

  /**
   * The frame's main light ({@link mainLightOf}), by the rule the core picks its first sun with (`lights.rs`): of the
   * directional lights that light something, the World's sun where it is one of them, else the brightest.
   */
  private followMain(world: World, lights: readonly Light[]): void {
    const bakedOut = this.lightsBakedOut(), sun = sunOf(lights);
    let main: Light | null = null, best = -1;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]!;
      if (l.type !== "directional" || !l.isActiveAndEnabled || (l.cullingMask >>> 0) === 0 || (bakedOut && l.bakeMode === "baked")) continue;
      if (l === sun) {
        main = l;
        break;
      }
      const bright = intensityOf(l, 0, 0) * (0.2126 * linear(l.color.r) + 0.7152 * linear(l.color.g) + 0.0722 * linear(l.color.b));
      if (bright > best) {
        best = bright;
        main = l;
      }
    }
    const record = mainLightOf(this.context.host), out = this.main;
    if (main === null) {
      record.take(null);
      return;
    }
    const sky = main === sun ? (this.context.renderHost.contributed.sun ?? null) : null;
    if (sky !== null) {
      // (the row's direction is minus the sky's, which the core normalises)
      const d = sky.direction, n = Math.sqrt(d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!) || 1, k = Math.max(0, sky.intensity);
      out[0] = d[0]! / n;
      out[1] = d[1]! / n;
      out[2] = d[2]! / n;
      out[3] = sky.color[0]! * k;
      out[4] = sky.color[1]! * k;
      out[5] = sky.color[2]! * k;
    } else {
      // Against the node's +Z; one scaled to nothing along it shines along +Z, as its row does.
      const matrix = world.worldMatrix(main.node.entity), o = main.node.entity * 16;
      const x = matrix[o + 8]!, y = matrix[o + 9]!, z = matrix[o + 10]!, n = Math.sqrt(x * x + y * y + z * z);
      const pointed = n > 1e-12 && Number.isFinite(n);
      out[0] = pointed ? -x / n : 0;
      out[1] = pointed ? -y / n : 0;
      out[2] = pointed ? -z / n : -1;
      const k = intensityOf(main, 0, 0), c = main.color;
      out[3] = linear(c.r) * k;
      out[4] = linear(c.g) * k;
      out[5] = linear(c.b) * k;
    }
    record.take(out);
  }

  /** Whether the baked lights shine in the lightmaps alone. */
  private lightsBakedOut(): boolean {
    return lightmapsDrawn(this.context.host) && ((this.inputs?.tierFlags ?? 0) & TIER_FLAGS.GLOBAL_ILLUMINATION) === 0;
  }

  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const host = this.context.host;
    this.inputs = settings;
    this.tierShadows(settings);
    capacities.lights = Math.max(capacities.lights ?? 0, this.wanted);
    this.shadowRoom(capacities, settings);
    this.writer.request(host); // the core's lists, where the host serves them to a core frame (a `CoreHost.ts` line, see the report)
    this.writer.reserve(host, this.wanted);
    // (whether GI runs, and so whether the baked lights shine, is said by writers after this one: the last frame's answer)
    if (this.world !== null) this.atlas.prepare(this.world, this.world._componentsOfType(Light), settings, this.bakedOut, Graphics.tier.areaLights > 0);
  }

  /**
   * Room for the rows the core's shadow plan writes on a core frame (layout revision 10, `layouts.md` section 11): the
   * host writes none of them, but the tables are as long as the host's capacities say, and the plan writes nothing past
   * a table (a light whose rows do not fit is left out whole, `render_plan::shadows`). So, with shadows on:
   * - **cascade view rows** (table 9): each cascaded light's cascades (the lights `CASCADED` can go to: at most the
   *   tier's `cascadedLights`, a casting directional light each), a plain map for each casting directional light not
   *   cascaded (task C18: Babylon's `ShadowGenerator`, at most `PLAIN_MAPS_MOST`), a spot light's view, a point light's
   *   six faces;
   * - **pass rows** (table 8) after the host's (`settings.passCount`, every writer before this one counted: `parts.ts`
   *   registers the light rows after the World's rows, whose views count the geometry rows): the casters' row, then
   *   at most three a layer (a draw, a save or a restore, a draw over it);
   * - the casters' pass's and each view's (a cascade, a spot map, a point light's face) **instances and ranges** after
   *   batching's, counted from what one list can hold (`listRoom.ts`, which the World's rows keep): its instances once
   *   a view (every drawable, and a second copy of each that can crossfade; a view's still draw and its movers' draw
   *   share them out) and its draws twice a view (each of the two draws can hold a range of every batch, drawn once a
   *   submesh: the core sizes the shadow passes' draw lists from these rows). A list that finds its table full is
   *   cut short, and the core says so once and draws its layer again rather than keep it (`render-core/src/casters`),
   *   but with this room none is;
   * - the **caster feed** (`Capacities.casters`), twice over: the cascade cache's lists of changed and moving boxes take
   *   two an instance of the casters' list (a still caster that moved: where it stood and where it stands; with less,
   *   every change is an overflow and the cache draws every cascade again), and the caster list the virtual shadow maps
   *   draw takes a row a submesh of each instance, whose ids are given out again a frame after they come back, so a
   *   frame that exchanges every caster holds two sets. A caster with no row casts nothing.
   * Capacities only grow (`CoreHost.beginFrame` keeps the largest asked), so a steady frame reserves nothing new.
   *
   * And the frames a caster stays a mover after it last moved (`settle_frames`, ADR 0741's rule: `CASTER_SETTLE_FRAMES`,
   * as the hybrid frame's caster feed sets it): at 0 no caster is ever a mover, so a caster that moves is a still one
   * that changed every frame and the cascades it reaches are drawn again whole, never restored with it drawn over.
   */
  private shadowRoom(capacities: FrameCapacities, settings: FrameInputs): void {
    if (this.mapLog2 === 0) return;
    if (settings.settleFrames < CASTER_SETTLE_FRAMES) settings.settleFrames = CASTER_SETTLE_FRAMES;
    const cascaded = this.cascading ? Math.min(this.casting, this.lightLimit) | 0 : 0;
    const cascadeViews = cascaded * this.cascades;
    // the casting suns not cascaded, a plain map each (task C18; every casting sun when no view is followed, which
    // the cascades' room covers)
    const plainViews = Math.min(PLAIN_MAPS_MOST, this.casting - cascaded) | 0;
    const views = cascadeViews + plainViews + this.localViews;
    if (views === 0) return;
    capacities.cascades = Math.max(capacities.cascades, views);
    capacities.passes = Math.max(capacities.passes, settings.passCount + 1 + 3 * views);
    // the casters' list, then each view's, a local light's as a cascade's: its draws (a still one and one of movers)
    // share out the list's instances, but each can hold a range of every batch, drawn once a submesh. Counted by the
    // World's rows (`listRoom.ts`); with no such feed on this host, from the row tables as before.
    const room = listRoom(this.context.host);
    const instances = Math.max(room.instances, capacities.drawables), draws = Math.max(room.draws, capacities.batches);
    capacities.instances += instances * (1 + views);
    capacities.ranges += draws * (1 + 2 * views);
    capacities.casters = Math.max(capacities.casters, 2 * Math.max(instances, room.casters));
  }

  write(): void {
    const world = this.world;
    if (world === null) return;
    const host = this.context.host, writer = this.writer, row = this.row, map = this.mirrored, atlas = this.atlas;
    const areas = Graphics.tier.areaLights > 0;
    const lights = world._componentsOfType(Light);
    const stamp = ++this.stamp;
    const space = renderSpace(world), origin = space.frame.epoch;
    const contributed = this.context.renderHost.contributed.sun ?? null;
    this.watchSun(contributed);
    // The sun: the flagged directional light, else the brightest (`worldSun`'s rule, without its allocation).
    const sun = sunOf(lights);
    // Read as the rows are written: the lightmaps' rows are, and every writer's `prepare` has said whether GI runs.
    const bakedOut = this.lightsBakedOut();
    this.bakedOut = bakedOut;
    const picked = this.pickCascaded(lights, bakedOut);
    /** The lights given (or keeping) an entry this frame: those with rows. */
    let seen = 0;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]!;
      const kind = kindOf(l.type);
      let m = map.get(l);
      if (kind < 0) {
        // A type that is no light's has no row: one that was a point light before gives its row back.
        if (m !== undefined) this.drop(l, m);
        continue;
      }
      if (m === undefined) {
        m = { handle: 0, row: 0, version: -1, transform: -1, origin: -1, active: false, out: false, main: false, cascaded: false, sun: -1, r: NaN, g: NaN, b: NaN, cookie: 0, ies: 0, peak: 0, sizeX: 0, sizeY: 0, shiftX: 0, shiftY: 0, seen: -1 };
        map.set(l, m);
      }
      if (m.seen !== stamp) seen++; // a light listed twice counts once
      m.seen = stamp;
      const e = l.node.entity;
      const active = l.isActiveAndEnabled && (areas || kind !== LIGHT_KIND_AREA), out = bakedOut && l.bakeMode === "baked", main = l === sun && !out;
      const c = l.color;
      const sunEpoch = main && contributed !== null ? this.sunEpoch : -1;
      const cascaded = kind === LIGHT_KIND_DIRECTIONAL && this.isPicked(l, picked);
      const cookie = atlas.cookieOf(l), ies = atlas.profileOf(l), peak = atlas.peakOf(l);
      const tiled = kind === LIGHT_KIND_DIRECTIONAL && cookie !== 0, size = l.cookieSize, shift = l.cookieOffset;
      const still = !tiled || (m.sizeX === size.x && m.sizeY === size.y && m.shiftX === shift.x && m.shiftY === shift.y);
      if (m.handle !== 0 && m.row !== 0 && m.version === l._version && m.transform === world.tVersion[e] && m.origin === origin && m.active === active && m.out === out && m.main === main && m.cascaded === cascaded && m.sun === sunEpoch && m.cookie === cookie && m.ies === ies && m.peak === peak && still && m.r === c.r && m.g === c.g && m.b === c.b) continue;
      if (m.handle === 0) {
        m.handle = writer.alloc(host);
        if (m.handle === 0) continue; // the table is full: reserved for the next frame (`prepare`)
      }
      const matrix = space.matrix(world, e), o = e * 16;
      let intensity = intensityOf(l, ies, peak);
      let r = linear(c.r), g = linear(c.g), b = linear(c.b);
      row.kind = kind;
      row.flags = (active ? LIGHT_FLAGS.ENABLED : 0) | (main ? LIGHT_FLAGS.MAIN : 0) | (kind !== LIGHT_KIND_AMBIENT && !out && l.castShadows ? LIGHT_FLAGS.CASTS_SHADOWS : 0) | (kind !== LIGHT_KIND_AMBIENT && !out && l.contactShadows ? LIGHT_FLAGS.CONTACT_SHADOWS : 0) | (l.bakeMode === "baked" ? LIGHT_FLAGS.BAKED : 0) | (cascaded ? LIGHT_FLAGS.CASCADED : 0);
      row.x = matrix[o + 12]!;
      row.y = matrix[o + 13]!;
      row.z = matrix[o + 14]!;
      row.cookie = cookie;
      row.ies = ies;
      // The reach of the lights that stand somewhere; 0 (no limit) is written after the row, below.
      const reach = kind === LIGHT_KIND_POINT || kind === LIGHT_KIND_SPOT || kind === LIGHT_KIND_AREA ? l.range : 0;
      row.range = reach > 0 ? reach : 1;
      row.layerMask = out ? 0 : l.cullingMask >>> 0;
      row.spotOuter = 0;
      row.spotInner = 0;
      if (kind === LIGHT_KIND_AMBIENT) {
        row.dx = 0;
        row.dy = 1;
        row.dz = 0;
      } else {
        // +Z, where cameras look too; a node scaled to nothing along it has no direction and shines along +Z (Babylon's keeps its last one: `pose`, 1157).
        row.dx = 0;
        row.dy = 0;
        row.dz = 1;
        const x = matrix[o + 8]!, y = matrix[o + 9]!, z = matrix[o + 10]!, len = Math.sqrt(x * x + y * y + z * z);
        if (len > 1e-12 && Number.isFinite(len)) {
          row.dx = x / len;
          row.dy = y / len;
          row.dz = z / len;
        }
        if (kind === LIGHT_KIND_SPOT) {
          const angle = (Math.min(Math.max(l.spotAngle, 1), 179) * Math.PI) / 180;
          row.spotOuter = angle;
          row.spotInner = angle * (1 - Math.min(Math.max(l.spotSoftness, 0), 1));
        }
      }
      if (main && contributed !== null && kind === LIGHT_KIND_DIRECTIONAL) {
        // The sky drives the sun (`applySun`, 853 to 859): along minus the direction toward it, in its colour and intensity.
        row.dx = -contributed.direction[0]!;
        row.dy = -contributed.direction[1]!;
        row.dz = -contributed.direction[2]!;
        r = contributed.color[0]!;
        g = contributed.color[1]!;
        b = contributed.color[2]!;
        intensity = Math.max(0, contributed.intensity);
      }
      if (out) intensity = 0;
      row.r = r;
      row.g = g;
      row.b = b;
      row.intensity = intensity;
      row.importance = intensity * (0.2126 * r + 0.7152 * g + 0.0722 * b);
      const at = writer.write(host, m.handle, row);
      if (at === 0) {
        // A stale handle (the host was replaced under it): a new row the next frame.
        m.handle = 0;
        m.row = 0;
        continue;
      }
      // "No limit" is a 0 reach in the table; the writer gives a non-positive reach the least positive one.
      const table = host.table(LIGHT);
      if (reach <= 0) table.positionRange[at * 4 + 3] = 0;
      if (kind !== LIGHT_KIND_AMBIENT) this.shadowColumns(table, at, l, kind);
      table.volumetric[at] = Math.max(0, l.volumetricIntensity);
      if (kind === LIGHT_KIND_AREA || cookie !== 0) this.shapeColumns(table, at, l, kind, matrix, o);
      m.row = at;
      m.version = l._version;
      m.transform = world.tVersion[e]!;
      m.origin = origin;
      m.active = active;
      m.out = out;
      m.main = main;
      m.cascaded = cascaded;
      m.sun = sunEpoch;
      m.r = c.r;
      m.g = c.g;
      m.b = c.b;
      m.cookie = cookie;
      m.ies = ies;
      m.peak = peak;
      if (!tiled) continue;
      m.sizeX = size.x;
      m.sizeY = size.y;
      m.shiftX = shift.x;
      m.shiftY = shift.y;
    }
    // A light that left the World without being released: its row goes back. Every entry the list did not see this
    // frame is one (an arrival and a departure in one frame do not hide it).
    if (map.size > seen) {
      for (const [l, m] of map) if (m.seen !== stamp) this.drop(l, m);
    }
  }

  release(component: Component): void {
    if (!(component instanceof Light)) return;
    const m = this.mirrored.get(component);
    if (m !== undefined) this.drop(component, m);
  }

  releaseWorld(): void {
    for (const [l, m] of this.mirrored) this.drop(l, m);
    this.atlas.clear();
    mainLightOf(this.context.host).take(null);
    this.world = null;
    this.bakedOut = false;
    this.wanted = this.casting = this.localViews = 0;
  }

  dispose(): void {
    this.mirrored.clear();
    this.atlas.clear();
    this.world = null;
  }

  /** Gives back `l`'s row and forgets it. */
  private drop(l: Light, m: Mirrored): void {
    this.writer.free(this.context.host, m.handle);
    this.mirrored.delete(l);
  }

  /**
   * The tier's shadow values into the frame's settings (layout revision 10), as `lighting.ts`'s `syncLights` and
   * `shadowPasses.ts` read them for the same tier: the map size as a power of two (`SHADOW_MAP_SIZE`; 0 with shadows
   * off), the cascades, the most cascaded lights (the device's inter-stage limit is the Babylon path's alone: the core
   * frame's device is WebGPU's), the small-caster threshold of the tier, the shared lambda and blend, and the soft
   * shadows bit. `shadowDistance` is also the cascades' reach, so it is set here as the LOD rows set it.
   */
  private tierShadows(settings: FrameInputs): void {
    const tier = Graphics.tier;
    // Worked out again only when the tier changed (fractional arguments are boxed where V8 does not inline the call).
    if (tier !== this.tier) {
      this.tier = tier;
      const size = SHADOW_MAP_SIZE[tier.shadows];
      const on = size > 0;
      // `| 0`: a small integer in the field, so reading it each frame makes no number object (the table's value is boxed)
      this.quality = SHADOW_QUALITY[tier.shadows] | 0;
      this.mapLog2 = on ? Math.round(Math.log2(size)) : 0;
      this.cascades = on ? Math.min(CASCADES_MOST, Math.max(1, Math.floor(tier.shadowCascades))) : 0;
      this.lightLimit = on ? cascadedLightLimit(tier.cascadedLights ?? 1, false) : 0;
      this.threshold = SMALL_CASTER[tier.shadows];
      this.soft = tier.softShadows ? TIER_FLAGS.SOFT_SHADOWS : 0;
      this.distance = tier.shadowDistance;
      this.cascading = on && tier.shadowCascades > 1;
    }
    settings.shadowDistance = this.distance;
    settings.shadowQuality = this.quality;
    settings.shadowMapLog2 = this.mapLog2;
    settings.shadowCascades = this.cascades;
    settings.cascadedLights = this.lightLimit;
    settings.cascadeLambda = CASCADE_LAMBDA;
    settings.cascadeBlend = CASCADE_BLEND;
    settings.shadowCasterThreshold = this.threshold;
    settings.tierFlags = ((settings.tierFlags ?? 0) & ~TIER_FLAGS.SOFT_SHADOWS) | this.soft;
  }

  /** The lights `CASCADED` goes to this frame: `lighting.ts`' rule (`pickCascadedLights`), on a tier with shadows and more than one cascade. */
  private pickCascaded(lights: readonly Light[], bakedOut: boolean): Picked {
    const picked = this.picked;
    picked.count = 0;
    picked.bakedOut = bakedOut;
    if (this.cascading) pickCascadedLights(lights, this.lightLimit, picked);
    return picked;
  }

  private isPicked(l: Light, picked: Picked): boolean {
    for (let i = 0; i < picked.count; i++) if (picked.items[i] === l) return true;
    return false;
  }

  /**
   * A shadow-casting light's shadow columns (what the plan reads, `passes/shadows.rs`), from the component as
   * `syncLights` reads it: depth bias, normal bias, softness and a directional light's shadowed distance; the filter
   * the light asks for (the tier's soft shadows decide in the core); the emitter's size for PCSS (a directional
   * light's angular diameter in radians, a spot or point light's radius); the many-lights method. The map size and
   * cascade count are the tier's (0): the component has no map size or cascade count of its own.
   */
  private shadowColumns(t: TableViews<typeof LIGHT>, row: number, l: Light, kind: number): void {
    const p = row * 4;
    t.shadowParams[p] = l.shadowBias;
    t.shadowParams[p + 1] = l.shadowNormalBias;
    t.shadowParams[p + 2] = l.shadowSoftness;
    t.shadowParams[p + 3] = kind === LIGHT_KIND_DIRECTIONAL ? l.shadowArea : 0;
    t.shadowFilter[row] = l.shadowQuality === "pcss" ? SHADOW_FILTER_PCSS : SHADOW_FILTER_PCF;
    t.shadowMethod[row] = l.shadowMethod === "shadowMap" ? SHADOW_METHOD_MAP : l.shadowMethod === "traced" ? SHADOW_METHOD_TRACED : SHADOW_METHOD_AUTO;
    t.shadowSizeLog2[row] = 0;
    t.cascadeCount[row] = 0;
    t.contactShadowLength[row] = Math.max(0, l.contactShadowLength);
    t.sourceSize[row] = kind === LIGHT_KIND_DIRECTIONAL ? l.lightSize * DEG : Math.max(0, l.sourceRadius);
  }

  /**
   * The columns of an area light and of a light with a cookie (the file's header): the node's +X, of length 1 (one scaled
   * to nothing along it has none, and the core takes a way of its own), the shape and size, the cookie's tiling.
   */
  private shapeColumns(t: TableViews<typeof LIGHT>, row: number, l: Light, kind: number, matrix: ArrayLike<number>, o: number): void {
    const p = row * 4;
    const x = matrix[o]!, y = matrix[o + 1]!, z = matrix[o + 2]!, length = Math.sqrt(x * x + y * y + z * z);
    const unit = length > 1e-12 && Number.isFinite(length) ? 1 / length : 0;
    t.tangent[p] = x * unit;
    t.tangent[p + 1] = y * unit;
    t.tangent[p + 2] = z * unit;
    t.areaShape[row] = areaShapeOf(l.areaShape);
    t.areaSize[row * 2] = Math.max(0, l.width);
    t.areaSize[row * 2 + 1] = Math.max(0, l.height);
    // Which side its +Y is on of what +Z and +X make: a node scaled below 0 along one axis or all three is mirrored.
    const ux = matrix[o + 4]!, uy = matrix[o + 5]!, uz = matrix[o + 6]!;
    const ax = matrix[o + 8]!, ay = matrix[o + 9]!, az = matrix[o + 10]!;
    const side = ux * (ay * z - az * y) + uy * (az * x - ax * z) + uz * (ax * y - ay * x) < 0 ? -1 : 1;
    const sun = kind === LIGHT_KIND_DIRECTIONAL;
    t.cookieTiling[p] = sun ? l.cookieSize.x : 1;
    t.cookieTiling[p + 1] = side * (sun ? l.cookieSize.y : 1);
    t.cookieTiling[p + 2] = sun ? l.cookieOffset.x : 0;
    t.cookieTiling[p + 3] = sun ? side * l.cookieOffset.y : 0;
  }

  /** Moves `sunEpoch` when the contribution's values changed since the last frame (a main light is then rewritten). */
  private watchSun(c: { readonly direction: readonly number[]; readonly color: readonly number[]; readonly intensity: number } | null): void {
    if (c === null) {
      if (this.sunSeen) {
        this.sunSeen = false;
        this.sunEpoch++;
      }
      return;
    }
    const d = c.direction, k = c.color;
    if (this.sunSeen && this.sunD0 === d[0] && this.sunD1 === d[1] && this.sunD2 === d[2] && this.sunR === k[0] && this.sunG === k[1] && this.sunB === k[2] && this.sunI === c.intensity) return;
    this.sunSeen = true;
    this.sunD0 = d[0]!;
    this.sunD1 = d[1]!;
    this.sunD2 = d[2]!;
    this.sunR = k[0]!;
    this.sunG = k[1]!;
    this.sunB = k[2]!;
    this.sunI = c.intensity;
    this.sunEpoch++;
  }
}

/** The row writer for a World's lights (registered in `hooks.ts`). */
export const lightRows: RowWriterFactory = (context) => new LightRows(context);
