/**
 * Render components (ADR 0004, 0010, 0014). Engine-native: none of these expose the renderer.
 * The render backend mirrors them into Babylon.js objects each frame (ADR 0075, 0081).
 * The Camera (`camera.ts`) and the mesh components (`meshRenderer.ts`) hold logic of their own and live apart
 * (ADR 0556); this module re-exports them, so every render component is importable from here.
 */
import { Component } from "../core/Component";
import { Color, Vector2, Vector3 } from "../core/math";
import { AssetRef, PlainObject, component, field } from "../core/registry";
import { World } from "../core/World";
import { EVERYTHING } from "../core/layers";
import { sampleLights2D } from "./lights2D/sample";
import type { LightUnit, MeteringMode } from "./exposure";
import type { FilmGrainType } from "./filmGrain";
import { LIGHT_SHADOW_METHODS, type LightShadowMethod } from "./lights/manyLightRules";
import type { PlanarRefresh, PlanarResolution } from "./planarReflection";

export type { LightUnit } from "./exposure";

export { Camera, type Projection } from "./camera";
export { LODGroup, MeshRenderer, type LodFade, type MaterialPropertyValue } from "./meshRenderer";

/** Draws a textured quad (ADR 0014). */
@component("engine.SpriteRenderer")
export class SpriteRenderer extends Component {
  /** Asset path of the texture. Empty draws a plain colored quad. */
  @field(AssetRef, { kind: "sprite" }) sprite = "";
  @field(Color) color = Color.white;
  /** Size in world units. When null, the texture's pixel size / pixelsPerUnit is used. */
  @field(Vector2) size: Vector2 | null = null;
  /** Overrides the project's pixels-per-unit when > 0. */
  @field(Number) pixelsPerUnit = 0;
  @field(Boolean) flipX = false;
  @field(Boolean) flipY = false;
  /** Sorting layer name from project settings (back to front). */
  @field(String, { choices: (s) => s.render.sortingLayers }) sortingLayer = "Default";
  @field(Number, { integer: true }) orderInLayer = 0;
  /**
   * A sprite material asset (ADR 0399: shader `"sprite-lit"` or `"sprite-unlit"`). Empty: the default, Sprite Lit, which
   * draws unlit while the World has no 2D lights.
   */
  @field(AssetRef, { kind: "material", description: "A Sprite Lit or Sprite Unlit material asset. Empty: Sprite Lit, lit by 2D lights when the World has any." }) material = "";

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

export type Light2DType = "global" | "point" | "freeform" | "sprite";
/** How a 2D light lights normal maps (ADR 0415): not at all, by its batch's averaged direction, or per light (point lights, high tier). */
export type Light2DNormals = "off" | "fast" | "accurate";
/** How a 2D light meets the light below it in its light texture (ADR 0415, Unity's overlap operation). */
export type Light2DOverlap = "additive" | "alphaBlend";

/**
 * A 2D light (ADR 0399): lights the layered 2D draws (sprites, tiles, 2D decals, 2D lines, skinned sprites) whose
 * material is Sprite Lit, on its target sorting layers, through one of the project's light blend styles. Global lights
 * fill their layers with a flat colour; point lights (a spot when their angles are under 360°) fall off between two
 * radii; freeform lights fill a polygon with a falloff band outside it; sprite lights are shaped and coloured by a
 * sprite. A 2D light lights no mesh, and a 3D `Light` no 2D draw.
 */
@component("engine.Light2D")
export class Light2D extends Component {
  @field(String, { choices: ["global", "point", "freeform", "sprite"] }) type: Light2DType = "point";
  @field(Color) color = Color.white;
  @field(Number, { description: "How bright the light is (no upper limit: light textures are HDR)." }) intensity = 1;
  @field(String, { choices: (s) => s.lighting2D.blendStyles.map((b) => b.name), description: "Which of the project's blend styles it lights through." }) blendStyle = "Multiply";
  @field([String], { choices: (s) => s.render.sortingLayers, description: "The sorting layers it lights. Empty: every sorting layer." }) targetSortingLayers: string[] = [];
  /** Point: full brightness inside this radius, in world units. */
  @field(Number) innerRadius = 0;
  /** Point: no light past this radius, in world units. */
  @field(Number) outerRadius = 3;
  /** Point: the full-brightness cone's full angle in degrees, along the node's +Y (360: all round). */
  @field(Number) innerAngle = 360;
  /** Point: the cone's full angle in degrees, past which there's no light (360: all round). */
  @field(Number) outerAngle = 360;
  /** Point: the falloff's shape, 0 (linear) to 1 (sharp, most light near the inner radius). */
  @field(Number) falloff = 0.5;
  /** Freeform: the lit polygon, in the node's local XY. */
  @field([Vector2]) shape: Vector2[] = [new Vector2(-1, -1), new Vector2(1, -1), new Vector2(1, 1), new Vector2(-1, 1)];
  /** Freeform: how far the light fades out past the polygon, in world units. */
  @field(Number) falloffSize = 0.5;
  /** Sprite: the sprite whose colour and alpha shape the light, at its size (like a SpriteRenderer's). */
  @field(AssetRef, { kind: "sprite" }) sprite = "";
  /**
   * How it lights lit sprites' normal maps (their sidecar's `normalMap`, ADR 0414). Off: flat. Fast: by the direction of
   * its layer batch's lights, averaged. Accurate (ADR 0415): per light, for point lights on tiers that allow it (high);
   * elsewhere as fast.
   */
  @field(String, { choices: ["off", "fast", "accurate"] }) normalMaps: Light2DNormals = "off";
  /** With `normalMaps`: the light's height above the sprites' plane, in world units (low: grazing light). */
  @field(Number) height = 1;
  /**
   * How it meets the lights below it (ADR 0415): added to them, or blended over them by its own falloff (an alpha blend
   * light replaces what's under its core). Lights in a texture draw additive first, then alpha blend in scene order.
   */
  @field(String, { choices: ["additive", "alphaBlend"] }) overlap: Light2DOverlap = "additive";
  /**
   * A visible glow of the light itself (ADR 0415; 0: none): its shape drawn additively over its target layers' sprites,
   * at this share of its intensity. Not for global lights; unshadowed.
   */
  @field(Number) volumeIntensity = 0;
  /** Shadows from ShadowCaster2Ds (ADR 0413). */
  @field(Boolean) shadows = false;
  /** How dark its shadows are, 0 (none) to 1 (no light). */
  @field(Number) shadowStrength = 1;
  @field([String], { choices: (s) => s.lighting2D.shadowLayers, description: "The shadow layers whose casters shadow it (ADR 0415). Empty: every caster." }) shadowMask: string[] = [];
  /** How soft its shadows' edges are, 0 (hard) to 1, on qualities with soft shadows (ADR 0400). */
  @field(Number) shadowSoftness = 0.3;

  /**
   * The light the current World's 2D lights give at `point` (world units) on sorting layer `sortingLayer`, through blend
   * style `blendStyle` (default the first), as linear RGB: every enabled light's colour × intensity × falloff, shadows
   * included, without normal maps (flat). For gameplay, such as how visible a character is; computed on the CPU from
   * the lights' fields, the same rule the light pass draws by. A sprite light counts as its rectangle.
   */
  static sampleAt(point: Vector2 | Vector3, sortingLayer = "Default", blendStyle?: string): Color {
    return sampleLights2D(World.require(), point.x, point.y, sortingLayer, blendStyle);
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

export type ShadowCaster2DShape = "auto" | "collider" | "sprite" | "custom";

/**
 * Casts shadows from 2D lights with `shadows` on (ADR 0413). Its outline comes from the node's 2D collision shapes (a
 * Tilemap's merged solid tiles, its 2D colliders), its SpriteRenderer's slice outline (ADR 0414) or a custom path.
 */
@component("engine.ShadowCaster2D")
export class ShadowCaster2D extends Component {
  /** `auto`: collision shapes on the node if any, else the sprite's outline, else its rectangle. */
  @field(String, { choices: ["auto", "collider", "sprite", "custom"] }) shape: ShadowCaster2DShape = "auto";
  /** Custom: a closed outline in the node's local XY. */
  @field([Vector2]) path: Vector2[] = [];
  @field(Boolean) castShadows = true;
  /** Shadow its own interior too. Off: what lies behind it is dark and its own face stays lit. */
  @field(Boolean) selfShadows = false;
  @field([String], { choices: (s) => s.lighting2D.shadowLayers, description: "The shadow layers it's on (ADR 0415): it shadows lights whose mask shares one. Empty: every light." }) shadowMask: string[] = [];
  @field([String], { choices: (s) => s.render.sortingLayers, description: "The sorting layers whose lighting it shadows. Empty: every sorting layer." }) targetSortingLayers: string[] = [];

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

/**
 * Merges the ShadowCaster2Ds on its node and below it into one caster (ADR 0415, Unity's Composite Shadow Caster 2D):
 * their outlines cast together with these settings (their own are ignored), and edges inside another member's outline
 * don't cast, so a wall built of many pieces shadows as one.
 */
@component("engine.CompositeShadowCaster2D")
export class CompositeShadowCaster2D extends Component {
  @field(Boolean) castShadows = true;
  /** Shadow the members' interiors too. Off: what lies behind is dark and their faces stay lit. */
  @field(Boolean) selfShadows = false;
  @field([String], { choices: (s) => s.render.sortingLayers, description: "The sorting layers whose lighting it shadows. Empty: every sorting layer." }) targetSortingLayers: string[] = [];
  @field([String], { choices: (s) => s.lighting2D.shadowLayers, description: "The shadow layers it's on (ADR 0415). Empty: every light." }) shadowMask: string[] = [];
}

export type LightType = "directional" | "point" | "spot" | "ambient" | "area";

/** What the lightmap bake takes of a Light (ADR 0690 §1). */
export type LightBakeMode = "realtime" | "mixed" | "baked";

/** How a Light filters its shadow map (ADR 0688): percentage-closer, or percentage-closer soft shadows (contact hardening). */
export type LightShadowQuality = "pcf" | "pcss";

/** How an area Light is shaped (ADR 0785 §3). */
export type LightAreaShape = "rectangle" | "disc" | "tube";

/** Whether a `distanceFade` value fades anything (its end is past its start). */
const distanceFades = (v: unknown): boolean => typeof v === "object" && v !== null && (v as Vector2).x < (v as Vector2).y;

/** A Light takes a cookie (ADR 0785 §2.1) unless it is ambient, or a disc or tube area light. */
const takesCookie = (t: Readonly<Record<string, unknown>>): boolean => t.type !== "ambient" && !(t.type === "area" && t.areaShape !== "rectangle");

/** Whether the Light has a cookie assigned. */
const hasCookie = (t: Readonly<Record<string, unknown>>): boolean => typeof t.cookie === "string" && t.cookie !== "";

/** Directional, point and spot lights cast shadow maps; with `castShadows` on, their shadow fields show (ADR 0688). */
const castsShadowMaps = (t: Readonly<Record<string, unknown>>): boolean => (t.type === "directional" || t.type === "point" || t.type === "spot") && t.castShadows === true;

/**
 * A light (ADR 0043). Directional and spot lights shine along their node's +Z axis (like a
 * Camera); point lights shine every way; ambient light lights everything evenly; area lights are a
 * rectangle facing their node's +Z (ADR 0688). Intensity is
 * physical: 1 is full brightness for a directional light, and point and spot lights fade with the
 * square of distance (1 = full brightness at 1 m). They and area lights reach nothing beyond `range`.
 */
@component("engine.Light")
export class Light extends Component {
  /**
   * @internal Grows with every write of a field to another value (ADR 0798, as Unreal's `MarkRenderStateDirty`): the
   * renderer re-mirrors only the lights whose count, node or colour changed. A colour changed in place (`color.r = …`)
   * is compared by value.
   */
  _version = 0;

  /** @internal */
  _fieldChanged(): void {
    this._version++;
  }

  @field(String, { choices: ["directional", "point", "spot", "ambient", "area"] }) accessor type: LightType = "directional";
  @field(Color) accessor color = Color.white;
  @field(Number) accessor intensity = 1;
  /**
   * ADR 0686: what `intensity` is measured in. `legacy` (the default) keeps the unitless scale above. Directional
   * lights take `lux`; point and spot `lumen` or `candela`; area lights `lumen` or `nits`; any other pairing reads as
   * `legacy`. A spot light with an IES profile in `candela` shines at the profile's own candela times `intensity`.
   */
  @field(String, {
    choices: ["legacy", "lux", "lumen", "candela", "nits"],
    description: "What intensity is measured in. Legacy keeps the engine's unitless scale; physical units (lux for the sun, lumen or candela for lamps, nits for area lights) pair with a physical or automatic exposure.",
    shownWhen: (t) => t.type !== "ambient",
  })
  accessor unit: LightUnit = "legacy";
  /** Point, spot and area: how far the light reaches, in metres (0 = no limit); an area light's is from its centre. */
  @field(Number) accessor range = 10;
  /** Spot: the cone's full angle in degrees. */
  @field(Number) accessor spotAngle = 30;
  /** Spot: how soft the cone's edge is, 0 (hard) to 1. */
  @field(Number) accessor spotSoftness = 0.2;
  /**
   * Area (ADR 0785 §3): the light's shape. `rectangle` (the default) is a rectangle facing +Z; `disc` an ellipse with
   * axes `width` and `height` facing +Z; `tube` a capsule along the node's X, `width` long and `height` across, that
   * shines all around.
   */
  @field(String, {
    choices: ["rectangle", "disc", "tube"],
    description: "The area light's shape: a rectangle or disc facing the node's +Z axis, or a tube along its X axis that shines all around.",
    shownWhen: (t) => t.type === "area",
  })
  accessor areaShape: LightAreaShape = "rectangle";
  /** Area (ADR 0688): the rectangle's width along the node's X axis, in metres (a disc's X axis; a tube's length). */
  @field(Number, { description: "The area light's width (along its node's X axis), in metres: a tube's length.", shownWhen: (t) => t.type === "area" })
  accessor width = 1;
  /** Area: the rectangle's height along the node's Y axis, in metres (a disc's Y axis; a tube's diameter). */
  @field(Number, { description: "The area light's height (along its node's Y axis), in metres: a tube's diameter.", shownWhen: (t) => t.type === "area" })
  accessor height = 1;
  /**
   * Spot (ADR 0688): a photometric profile (`.ies`, IESNA LM-63) that shapes the light by angle in place of the
   * cone's soft edge. Empty: none. Point lights don't take profiles yet.
   */
  @field(AssetRef, { kind: "ies", description: "A photometric profile (.ies) that shapes the light by angle, in place of the cone's soft edge.", shownWhen: (t) => t.type === "spot" })
  accessor iesProfile = "";
  /**
   * ADR 0785 §2: a texture the light's colour is multiplied by, by direction (a cookie): blinds, stained glass, a
   * window's frame. Spot and directional lights project a 2D texture; point lights take a cube, laid out in one image
   * (a cross, six faces in a row or a column, or an equirectangular panorama, told apart by its aspect ratio); a
   * rectangle area light emits a 2D texture; disc and tube area lights and ambient lights take none. Empty: none. It
   * never changes what casts the light's shadow.
   */
  @field(AssetRef, {
    kind: ["texture", "rendertexture"],
    description: "A texture that shapes the light's colour by direction: blinds, stained glass, a window's frame. Spot and directional lights project it; a rectangle area light emits it; a point light reads it as a cube (a cross, six faces in a row, or a panorama).",
    shownWhen: takesCookie,
  })
  accessor cookie = "";
  /** Directional (ADR 0785 §2.1): how many metres one repeat of the cookie covers on the light's plane. */
  @field(Vector2, { description: "How many metres one repeat of the cookie covers (directional lights tile it, for cloud shadows and foliage dapple).", shownWhen: (t) => t.type === "directional" && hasCookie(t) })
  accessor cookieSize = new Vector2(10, 10);
  /** Directional: where the cookie is shifted to on the light's plane, in metres. */
  @field(Vector2, { description: "Shifts the cookie along the light's plane, in metres (animate it to drift clouds).", shownWhen: (t) => t.type === "directional" && hasCookie(t) })
  accessor cookieOffset = new Vector2(0, 0);
  /**
   * Directional: this is the World's sun (ADR 0393), the light shader graphs' Main Light nodes read. Its rotation
   * places a procedural sky's sun, which colours it (ADR 0539), unless a `Sky` component runs the time of day. Without one flagged, the brightest directional light is the sun; with several, the
   * brightest of them.
   */
  @field(Boolean, { description: "The World's sun, which shader graphs' Main Light reads: rotating it moves a procedural sky's sun (unless a Sky component sets the time of day). With none flagged, the sky drives the brightest directional light." })
  accessor sun = false;
  /**
   * Directional, point and spot: cast shadows from meshes with `castShadows`. A directional
   * light's shadows cover `shadowArea` metres around its node.
   */
  @field(Boolean) accessor castShadows = false;
  @field(Number) accessor shadowArea = 20;
  /**
   * ADR 0688: `pcss` softens shadows with distance from their caster (contact hardening), sized by `lightSize` or
   * `sourceRadius`, on tiers with soft shadows; other tiers, and point lights, use `pcf`.
   */
  @field(String, { choices: ["pcf", "pcss"], description: "PCSS softens shadows with distance from what casts them, on quality tiers with soft shadows; PCF keeps an even edge.", shownWhen: castsShadowMaps })
  accessor shadowQuality: LightShadowQuality = "pcf";
  /** How soft shadow edges are, 0 (hard) to 1: PCF's kernel, or PCSS's light size (0.3 is the light's own size). */
  @field(Number, { description: "How soft shadow edges are, 0 (hard) to 1. With PCSS, 0.3 is the light's physical size.", shownWhen: castsShadowMaps })
  accessor shadowSoftness = 0.3;
  /** The shadow map's depth bias, against shadow acne. */
  @field(Number, { description: "Pushes shadow tests away from surfaces, against shadow acne. Too much detaches shadows from their casters.", shownWhen: castsShadowMaps })
  accessor shadowBias = 0.0005;
  /** The shadow map's normal bias, along the surface's normal. */
  @field(Number, { description: "Moves shadow tests along the surface's normal, against acne on surfaces at grazing angles.", shownWhen: castsShadowMaps })
  accessor shadowNormalBias = 0.02;
  /** Directional, PCSS: the light's angular diameter in degrees (the sun is about 0.53). */
  @field(Number, { description: "The light's angular size in degrees, which sizes PCSS penumbrae (the sun is about 0.53).", shownWhen: (t) => t.type === "directional" && castsShadowMaps(t) && t.shadowQuality === "pcss" })
  accessor lightSize = 0.53;
  /** Spot, PCSS: the emitter's radius in metres. */
  @field(Number, { description: "The emitter's radius in metres, which sizes PCSS penumbrae.", shownWhen: (t) => t.type === "spot" && castsShadowMaps(t) && t.shadowQuality === "pcss" })
  accessor sourceRadius = 0.05;
  /**
   * ADR 0783 §4 (Unreal's per-light Shadow Method): point, spot and area lights under many lights (WebGPU). `auto` follows
   * the virtual shadow maps' nearest-first rule, `shadowMap` puts it first in line for a map, `traced` never takes one
   * (its shadows are traced). No effect on WebGL2.
   */
  @field(String, {
    choices: LIGHT_SHADOW_METHODS,
    description: "How its shadows are made where Many Lights is on (WebGPU). Auto: the nearest lights get a shadow map, the rest are traced. Shadow Map: first in line for a map. Traced: always traced. No effect on WebGL2.",
    shownWhen: (t) => (t.type === "point" || t.type === "spot" || t.type === "area") && t.castShadows === true,
  })
  accessor shadowMethod: LightShadowMethod = "auto";
  /**
   * ADR 0688: short screen-space shadows toward the light, for contact detail below the shadow map's texel size.
   * Saved and shown; not drawn yet (a later wave builds the pass).
   */
  @field(Boolean, { description: "Short screen-space shadows toward the light, for small contact details the shadow map misses.", shownWhen: (t) => t.type !== "ambient" })
  accessor contactShadows = false;
  /** How far contact shadows reach toward the light, in metres. */
  @field(Number, { description: "How far contact shadows reach toward the light, in metres.", shownWhen: (t) => t.type !== "ambient" && t.contactShadows === true })
  accessor contactShadowLength = 0.3;
  /**
   * Directional, point and spot: how strongly the light lights volumetric fog (ADR 0675), times its intensity; 0 keeps
   * it out of the fog. The sun's fog has its shadows; point and spot lights (the 8 nearest the camera) have none.
   */
  @field(Number, { description: "How strongly this light lights volumetric fog (times its intensity); 0 keeps it out of the fog.", shownWhen: (t) => t.type !== "ambient" })
  accessor volumetricIntensity = 1;
  /**
   * ADR 0690 §1: what the lightmap bake takes of it. `realtime`: nothing. `mixed`: its bounced light is baked, its direct
   * light and shadows stay real-time. `baked`: direct and bounced light are baked; once the scene's lightmaps are
   * loaded it lights nothing at runtime (lightmapped meshes have it baked, others get it through the light probes).
   */
  @field(String, {
    choices: ["realtime", "mixed", "baked"],
    description: "What the lightmap bake takes of it. Realtime: nothing. Mixed: its bounced light is baked, its direct light and shadows stay real-time. Baked: all of its light is baked, and it costs nothing at runtime once the lightmaps load.",
    shownWhen: (t) => t.type !== "ambient",
  })
  accessor bakeMode: LightBakeMode = "realtime";
  /**
   * The layers it lights (ADR 0696, Unity's `Light.cullingMask`): bit `n` for layer `n`, -1 for Everything (the default).
   * A point or spot light with any other mask is one of the scene's own lights rather than a clustered one (ADR 0079).
   * It doesn't choose which objects cast its shadows.
   */
  @field(Number, { integer: true, layerMask: true, animatable: false, description: "The layers this light lights. Objects on other layers are left unlit by it (they still cast its shadows).", shownWhen: (t) => t.type !== "ambient" })
  accessor cullingMask = EVERYTHING;

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

export type ToneMapping = "none" | "aces" | "agx" | "neutral";

/** How a camera's exposure is set (ADR 0686). */
export type ExposureMode = "manual" | "physical" | "automatic";

/**
 * Post-processing for the camera on the same node (ADR 0051). Effects run when this component
 * asks for them and the graphics quality tier allows them. The main (lowest-depth) camera gets
 * them in this version; other cameras draw without effects.
 */
@component("engine.PostProcessing")
export class PostProcessing extends Component {
  /** Tone mapping curve applied to the HDR scene. */
  @field(String, { choices: ["none", "aces", "agx", "neutral"] }) toneMapping: ToneMapping = "agx";
  /**
   * ADR 0686: `manual` multiplies by `exposure`; `physical` exposes like a camera (`aperture`, `shutterSpeed`, `iso`);
   * `automatic` adapts to the scene's brightness like an eye.
   */
  @field(String, { choices: ["manual", "physical", "automatic"], description: "Manual multiplies by Exposure; Physical exposes like a camera (aperture, shutter, ISO); Automatic adapts to the scene's brightness like an eye." })
  exposureMode: ExposureMode = "manual";
  /** Exposure multiplier applied before tone mapping (1 = unchanged), in `manual` mode. */
  @field(Number, { shownWhen: (t) => t.exposureMode !== "physical" && t.exposureMode !== "automatic" }) exposure = 1;
  /** Physical: the lens's f-number (16 = the sunny 16 rule). */
  @field(Number, { description: "The lens's f-number: higher lets in less light.", shownWhen: (t) => t.exposureMode === "physical" }) aperture = 16;
  /** Physical: the shutter time in seconds. */
  @field(Number, { description: "How long the shutter is open, in seconds (0.01 = 1/100 s).", shownWhen: (t) => t.exposureMode === "physical" }) shutterSpeed = 0.01;
  /** Physical: the sensor's sensitivity. */
  @field(Number, { description: "The sensor's sensitivity (ISO): higher is brighter.", shownWhen: (t) => t.exposureMode === "physical" }) iso = 100;
  /** Physical and automatic: stops added to the exposure (+1 = twice as bright). */
  @field(Number, { description: "Stops added to the exposure: +1 is twice as bright, -1 half.", shownWhen: (t) => t.exposureMode === "physical" || t.exposureMode === "automatic" }) exposureCompensation = 0;
  /** Automatic: the darkest scene brightness (EV100) it adapts to; darker scenes look darker. */
  @field(Number, { description: "The darkest scene brightness it adapts to, in EV100 (darker scenes look darker).", shownWhen: (t) => t.exposureMode === "automatic" }) autoExposureMin = -4;
  /** Automatic: the brightest scene brightness (EV100) it adapts to. */
  @field(Number, { description: "The brightest scene brightness it adapts to, in EV100 (brighter scenes look brighter).", shownWhen: (t) => t.exposureMode === "automatic" }) autoExposureMax = 16;
  /** Automatic: pixels darker than this percentile (0 to 100) are left out of the average. */
  @field(Number, { description: "Pixels darker than this percentile are left out of the average (0 to 100).", shownWhen: (t) => t.exposureMode === "automatic" }) autoExposureLowPercent = 50;
  /** Automatic: pixels brighter than this percentile (a sky, a lamp; 0 to 100) are left out of the average. */
  @field(Number, { description: "Pixels brighter than this percentile (a sky, a lamp) are left out of the average (0 to 100).", shownWhen: (t) => t.exposureMode === "automatic" }) autoExposureHighPercent = 95;
  /**
   * Automatic (ADR 0722): how pixels are weighted when metering. `centerWeighted` (the default, as HDRP's) counts a pixel
   * less the farther it is from the centre of the screen; `average` counts every pixel the same.
   */
  @field(String, { choices: ["centerWeighted", "average"], description: "Center Weighted counts what is near the middle of the screen more (a bright sky at the top sways it less); Average counts every pixel the same.", shownWhen: (t) => t.exposureMode === "automatic" })
  autoExposureMetering: MeteringMode = "centerWeighted";
  /** Automatic: how fast it adapts to a brighter scene, in stops per second. */
  @field(Number, { description: "How fast it adapts to a brighter scene, in stops per second.", shownWhen: (t) => t.exposureMode === "automatic" }) adaptationSpeedUp = 3;
  /** Automatic: how fast it adapts to a darker scene, in stops per second. */
  @field(Number, { description: "How fast it adapts to a darker scene, in stops per second.", shownWhen: (t) => t.exposureMode === "automatic" }) adaptationSpeedDown = 1;

  /** Bloom glow around bright areas. */
  @field(Boolean) bloom = false;
  /** Strength of the bloom glow (1 = default: 30% of the light above the threshold is scattered; ADR 0722). */
  @field(Number, { description: "How much of the light above the threshold is scattered into the glow (1 = 30%)." }) bloomIntensity = 1;
  /**
   * Exposed brightness above which pixels bloom, with a soft knee (ADR 0722): compared after exposure, so 1 is a
   * surface the exposure shows as white; 0 blooms everything (threshold-less, as HDRP and Unreal).
   */
  @field(Number, { description: "Brightness, after exposure, above which pixels glow (1 = white). 0 lets the whole image glow a little, as HDRP and Unreal do." }) bloomThreshold = 0.9;
  /** Spread of the bloom glow, 0 to 1 (its scatter across the mip chain; ADR 0722). */
  @field(Number, { description: "How far the glow spreads, 0 to 1." }) bloomRadius = 0.85;

  /** Ambient occlusion: darkens creases and contact points. */
  @field(Boolean) ambientOcclusion = false;
  /** Strength of the ambient occlusion (2 = default). */
  @field(Number) aoIntensity = 2;
  /** Radius of the occlusion search, in metres. */
  @field(Number) aoRadius = 1;

  /** Brightness after exposure, in stops, -1 to 1 (0 = unchanged; +1 doubles; ADR 0722). */
  @field(Number, { description: "Brightness after exposure, in stops: +1 is twice as bright, -1 half (0 = unchanged)." }) brightness = 0;
  /** Contrast around mid grey (0.18, after exposure), -1 to 1 (0 = unchanged; ADR 0722). */
  @field(Number, { description: "Contrast around mid grey, -1 to 1 (0 = unchanged)." }) contrast = 0;
  /** Saturation, -1 (greyscale) to 1 (0 = unchanged). */
  @field(Number) saturation = 0;
  /** Hue rotation in degrees (0 = unchanged). */
  @field(Number) hue = 0;
  /** White balance temperature, -100 (cooler, bluer) to 100 (warmer, yellower); 0 = unchanged (ADR 0722, HDRP's). */
  @field(Number, { description: "White balance: negative is cooler (bluer), positive warmer (yellower), -100 to 100 (0 = unchanged)." }) temperature = 0;
  /** White balance tint, -100 (greener) to 100 (magenta); 0 = unchanged (ADR 0722, HDRP's). */
  @field(Number, { description: "White balance tint: negative is greener, positive more magenta, -100 to 100 (0 = unchanged)." }) tint = 0;
  /**
   * A colour lookup table (`.cube`, ADR 0111) applied to the final, tone-mapped image, as exported by
   * grading tools (DaVinci Resolve, Photoshop). Empty: none.
   */
  @field(AssetRef, { kind: "lut" }) lut = "";
  /** How much of the lookup table's look to apply, 0 to 1. */
  @field(Number) lutIntensity = 1;

  /** Darkens the edges of the screen. */
  @field(Boolean) vignette = false;
  /** How dark the vignette gets, 0 to 1. */
  @field(Number) vignetteDarkness = 0.5;
  /** How far in from the edges the vignette starts, 0 to 1. */
  @field(Number) vignetteOffset = 0.5;

  /** Blurs what is out of focus. */
  @field(Boolean) depthOfField = false;
  /** Distance to the focused plane, in metres. */
  @field(Number) focusDistance = 10;
  /** Depth range around the focus distance that stays sharp, in metres. */
  @field(Number) focusRange = 5;
  /** Size of the out-of-focus blur (bokeh) shapes. */
  @field(Number) bokehScale = 2;

  /** Splits red, green and blue at the screen edges. */
  @field(Boolean) chromaticAberration = false;
  /** Offset of the colour split, as a fraction of the screen (0.002 = default). */
  @field(Number) chromaticAberrationAmount = 0.002;

  /** Blurs moving objects along their motion (ADR 0685; the quality tier must allow it). */
  @field(Boolean) motionBlur = false;
  /** The shutter, as a fraction of the frame, 0 to 1 (0.5 = default): how far the blur reaches along the motion. */
  @field(Number) motionBlurIntensity = 0.5;
  /** The most samples taken along a pixel's motion, 2 to 64 (16 = default). */
  @field(Number, { integer: true }) motionBlurSamples = 16;

  /** Screen-space reflections of what's on screen (ADR 0687; the quality tier must allow it). Misses keep the probe or environment reflection. */
  @field(Boolean) screenSpaceReflections = false;
  /** Strength of the screen-space reflections (1 = default). */
  @field(Number) ssrIntensity = 1;
  /** The farthest a reflected ray travels, in metres. */
  @field(Number) ssrMaxDistance = 50;
  /** How thick surfaces are assumed to be behind the depth buffer, in metres: thicker hides gaps, thinner avoids false hits. */
  @field(Number) ssrThickness = 0.5;

  /** Screen-space global illumination: light bounced from what's on screen (ADR 0687; the quality tier must allow it). */
  @field(Boolean) screenSpaceGI = false;
  /** Strength of the bounced light (1 = default). */
  @field(Number) ssgiIntensity = 1;
  /** How far the bounce rays reach, in metres. */
  @field(Number) ssgiRadius = 5;

  /**
   * ADR 0780 §1.7: how strongly the temporal upscaler sharpens its output (FSR's RCAS), 0 to 1 (0.25 = default; 0 turns
   * the sharpen pass off). Artistic and per camera; it applies where the camera's tier anti-aliases with TAA, which
   * upscales (or reconstructs at native resolution with Native AA).
   */
  @field(Number, { description: "How strongly the temporal upscaler sharpens the image, 0 to 1 (0 = off). Applies on quality tiers whose anti-aliasing is TAA." }) sharpening = 0.25;

  /**
   * ADR 0785 §4.4 (HDRP's Panini Projection, Sharpless 2010): a cylindrical remap that keeps vertical lines straight and
   * squeezes the stretched edges of a wide field of view. Runs after the upscaler; skipped when `paniniDistance` is 0 or
   * the horizontal field of view is under 60 degrees.
   */
  @field(Boolean, { description: "Remaps a wide view so vertical lines stay straight and the edges stretch less (Panini projection). Has no effect below a 60 degree horizontal field of view." }) panini = false;
  /** How strong the Panini remap is, 0 (none) to 1 (full; HDRP's Distance). */
  @field(Number, { description: "How strong the Panini remap is, 0 (none) to 1 (full).", shownWhen: (t) => t.panini === true }) paniniDistance = 1;
  /** How much the remap is cropped so the image fills the screen, 0 (no crop) to 1 (fills the screen; HDRP's Crop to Fit). */
  @field(Number, { description: "How much the image is cropped so it fills the screen: 0 leaves curved empty corners, 1 fills the screen.", shownWhen: (t) => t.panini === true }) paniniCropToFit = 1;

  /**
   * ADR 0785 §4.5 (HDRP's Film Grain): noise added in the final pass, after tone mapping. `fine`, `medium` and `large`
   * are procedural; `custom` tiles `filmGrainTexture`.
   */
  @field(String, { choices: ["off", "fine", "medium", "large", "custom"], description: "Film grain added to the final image: off, a procedural grain in three sizes, or your own tileable texture." })
  filmGrain: FilmGrainType = "off";
  /** Custom grain: a tileable greyscale texture. */
  @field(AssetRef, { kind: "texture", description: "The tileable greyscale texture the custom grain repeats.", shownWhen: (t) => t.filmGrain === "custom" }) filmGrainTexture = "";
  /** How strong the grain is, 0 to 1 (0.3 = default). */
  @field(Number, { description: "How strong the grain is, 0 to 1.", shownWhen: (t) => t.filmGrain !== "off" }) filmGrainIntensity = 0.3;
  /** How much brighter areas get less grain, 0 (the same everywhere) to 1 (HDRP's Response; 0.8 = default). */
  @field(Number, { description: "How much brighter areas get less grain: 0 is the same everywhere, 1 the least in highlights.", shownWhen: (t) => t.filmGrain !== "off" }) filmGrainResponse = 0.8;

  /**
   * ADR 0785 §4.3 (HDRP's Screen Space Lens Flare): ghosts, a halo and streaks made from the bloom image. Runs where the
   * quality tier's `screenSpaceLensFlare` is on and bloom runs.
   */
  @field(Boolean, { description: "Adds lens flare made from the bright parts of the image: ghosts, a halo and streaks. Needs Bloom and a quality tier that allows it." }) screenSpaceLensFlare = false;
  /** Strength of the whole effect (1 = default). */
  @field(Number, { description: "Strength of the whole screen-space lens flare.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfIntensity = 1;
  /** Colour the effect is multiplied by. */
  @field(Color, { description: "The colour the lens flare is multiplied by.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfTint = Color.white;
  /** Multiplier of the regular ghosts (the image flipped through the centre; 1 = default). */
  @field(Number, { description: "Strength of the regular ghosts.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfRegular = 1;
  /** Multiplier of the reversed ghosts (1 = default). */
  @field(Number, { description: "Strength of the reversed ghosts.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfReversed = 1;
  /** Multiplier of the warped halo (1 = default). */
  @field(Number, { description: "Strength of the warped halo around the centre.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfWarped = 1;
  /** Multiplier of the streaks (1 = default). */
  @field(Number, { description: "Strength of the streaks.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfStreaks = 1;
  /** How long the streaks are, 0 to 1 (0.5 = default). */
  @field(Number, { description: "How long the streaks are, 0 to 1.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfStreakLength = 0.5;
  /** The streaks' angle in degrees (0 = horizontal). */
  @field(Number, { description: "The streaks' angle in degrees (0 is horizontal).", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfStreakAngle = 0;
  /** How bright a pixel must be, after exposure, to make a streak, 0 to 1 (0.25 = default). */
  @field(Number, { description: "How bright a pixel must be to make a streak, 0 to 1.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfStreakThreshold = 0.25;
  /** How much the colours split along the effect, 0 (none) to 1. */
  @field(Number, { description: "How much red, green and blue split apart in the lens flare, 0 to 1.", shownWhen: (t) => t.screenSpaceLensFlare === true }) sslfChromaticAberration = 0;
}

/**
 * The scene environment (ADR 0053): image-based lighting and the skybox. One per World; the first
 * active one wins. Without one, lit materials reflect the built-in studio room.
 */
@component("engine.Environment")
export class Environment extends Component {
  /** An .hdr, .exr, .png or .jpg equirectangular image, an .env/.dds cube or a .cubemap.json (ADR 0113), or a .sky.json procedural sky (ADR 0112). Empty: the built-in studio room. */
  @field(AssetRef, { kind: "environment" }) map = "";
  /** Strength of the environment lighting (1 = unchanged). */
  @field(Number) intensity = 1;
  /** Draw the map as the background. Off keeps the camera's background colour. */
  @field(Boolean) skybox = true;
  /** Brightness of the skybox (1 = unchanged). */
  @field(Number) skyboxIntensity = 1;
  /** Blur of the skybox, 0 to 1. */
  @field(Number) skyboxBlur = 0;
  /** Rotation of the environment around the Y axis, in degrees. */
  @field(Number) rotation = 0;
  /**
   * Where the scene's bounced light comes from (ADR 0784 §8). `auto`: on quality tiers with dynamic global illumination
   * (WebGPU), it is traced each frame and the scene's lightmaps and baked light probes aren't read; elsewhere the bake
   * lights it. `baked`: the bake lights it on every tier, for a scene whose bake was tuned.
   */
  @field(String, {
    choices: ["auto", "baked"],
    description:
      "Where bounced light comes from. Auto: on quality tiers with dynamic global illumination it is traced every frame, so lights, doors and emissive signs change it, and the scene's lightmaps and baked light probes aren't used; elsewhere the bake lights the scene. Baked: always the bake, for a scene whose lightmaps were tuned.",
  })
  indirectLighting: IndirectLighting = "auto";
}

/** Where a scene's bounced light comes from (ADR 0784 §8; `Environment.indirectLighting`). */
export type IndirectLighting = "auto" | "baked";

/** How analytic fog's colour is used (ADR 0701; `Fog.colorMode`). */
export type FogColorMode = "constant" | "lit";

/** How volumetric fog reads each depth slice (ADR 0677; `Fog.volumetricSampling`). */
export type VolumetricSampling = "stable" | "jittered" | "jitteredSupersampled";

/**
 * Distance fog for the World (ADR 0071): the first enabled one applies to every material that
 * takes fog. Every field can change each frame (a storm fading in) without recompiling materials.
 */
@component("engine.Fog")
export class Fog extends Component {
  /** Distance fog's curve, or `none` for height fog alone (ADR 0110). */
  @field(String, { choices: ["linear", "exponential", "none"] }) mode: FogMode = "linear";
  @field(Color) color = new Color(0.7, 0.75, 0.8, 1);
  /**
   * How `color` is used where fog is analytic (distance and height fog, fog volumes, the sky's fade; ADR 0701):
   * `constant`, the colour as given; `lit`, a tint of the light reaching the fog (the sun and the sky's ambient light,
   * as volumetric fog is lit). Use `lit` in a scene lit in physical units, where a constant colour is all but black.
   */
  @field(String, { choices: ["constant", "lit"], description: "Constant: fog has the colour as given. Lit: the colour tints the light reaching the fog (the sun and the sky), as volumetric fog is lit; use it in scenes lit in physical units (lux), where a constant colour is all but black." })
  colorMode: FogColorMode = "constant";
  /** Distance where linear fog starts, in metres. */
  @field(Number) near = 10;
  /** Distance where linear fog is total, in metres. */
  @field(Number) far = 100;
  /** Thickness of exponential fog (about 1 / the distance it fades out over). */
  @field(Number) density = 0.02;
  /** Fade the sky to the fog colour too, by `skyboxFog`. */
  @field(Boolean) affectsSkybox = false;
  /** How far the sky fades to the fog colour when `affectsSkybox` is on, 0 to 1. */
  @field(Number) skyboxFog = 1;
  /** Height fog (ADR 0110): thick near `heightFogBase` and thinning above it, on top of distance fog. */
  @field(Boolean) heightFog = false;
  /** Height fog's thickness at `heightFogBase` (about 1 / the distance it fades out over there). */
  @field(Number) heightFogDensity = 0.05;
  /** The height, in metres, where height fog has `heightFogDensity`; it's thicker below and thinner above. */
  @field(Number) heightFogBase = 0;
  /** How fast height fog thins with height: it falls to about a third every 1 / falloff metres up. */
  @field(Number) heightFogFalloff = 0.2;
  /**
   * Volumetric fog (ADR 0675): height fog, fog volumes and fog particles lit in a froxel grid near the camera (sun with
   * shadows, point and spot lights, ambient), on tiers whose `volumetricFog` isn't off; analytic beyond the grid and on
   * other tiers. Distance fog (`mode`) stays analytic.
   */
  @field(Boolean, { description: "Light the height fog and fog volumes near the camera: sunbeams, shadows in the fog, glows around lamps (ADR 0675). Off on tiers without volumetric fog, where fog stays analytic." })
  volumetric = false;
  /** How far from the camera the froxel grid reaches, in metres; beyond it fog is analytic. */
  @field(Number, { description: "How far from the camera volumetric fog reaches, in metres; beyond it fog is analytic.", shownWhen: (t) => t.volumetric === true })
  volumetricDistance = 100;
  /** The colour fog scatters light with (its albedo); FogVolumes' colours tint it. */
  @field(Color, { description: "The colour volumetric fog scatters light with (white keeps the light's colour). Fog volumes' colours tint it.", shownWhen: (t) => t.volumetric === true })
  albedo = Color.white;
  /** Henyey-Greenstein g, −0.9 to 0.9: above 0 scatters forward (bright looking toward the light), below 0 backward. */
  @field(Number, { description: "Which way fog scatters light, -0.9 to 0.9: above 0 it glows looking toward the light (sunbeams), below 0 looking away.", shownWhen: (t) => t.volumetric === true })
  anisotropy = 0.2;
  /** How much of the environment's ambient light the fog scatters, 0 to 1. */
  @field(Number, { description: "How much of the environment's ambient light volumetric fog scatters, 0 to 1.", shownWhen: (t) => t.volumetric === true })
  ambient = 1;
  /** Blend each frame with the last (steadier, but trails behind fast changes); off trades that for noise. */
  @field(Boolean, { description: "Blend volumetric fog with the frames before it: steady, but it trails behind fast-moving lights and fog. Off: noisier.", shownWhen: (t) => t.volumetric === true })
  temporal = true;
  /**
   * How each froxel reads the fog within its depth slice (ADR 0677): `stable`, four fixed points (steady; may band faintly
   * on very thin, dense fog); `jittered`, one point a frame moved through the slice for the blend to average (ADR 0675's
   * method: cheapest, flickers on dense, sharp-edged fog); `jitteredSupersampled`, four points each moved within its
   * quarter. Without `temporal` the jittered ones read fixed points.
   */
  @field(String, {
    choices: ["stable", "jittered", "jitteredSupersampled"],
    description: "How volumetric fog is sampled within each depth slice. Stable: four fixed points, steady (may band faintly on thin, dense fog). Jittered: one point a frame, moved for the blend to average; cheapest, flickers on dense, sharp-edged fog. Jittered supersampled: four moving points, no banding, a quarter of jittered's flicker.",
    shownWhen: (t) => t.volumetric === true,
  })
  volumetricSampling: VolumetricSampling = "stable";
  /**
   * The fog graph (ADR 0676) that makes volumetric fog's medium: a material whose shader graph has the Fog target, or
   * empty for the built-in one (height fog broken up by drifting noise). The fields below are values it reads.
   */
  @field(AssetRef, { kind: "material", description: "A Fog material (a shader graph with the Fog target) that makes volumetric fog. Empty: the built-in one, height fog broken up by drifting noise.", shownWhen: (t) => t.volumetric === true })
  material = "";
  /** How much drifting noise breaks the volumetric fog up, 0 (smooth) to 1 (patchy); the built-in graph reads it. */
  @field(Number, { description: "How much drifting noise breaks volumetric fog up, 0 (smooth) to 1 (patchy).", shownWhen: (t) => t.volumetric === true })
  noise = 0.5;
  /** The size of the noise's patches, in metres. */
  @field(Number, { description: "The size of the fog's patches, in metres.", shownWhen: (t) => t.volumetric === true })
  noiseScale = 12;
  /** How the noise drifts, in metres per second. */
  @field(Vector3, { description: "How the fog's patches drift, in metres per second.", shownWhen: (t) => t.volumetric === true })
  wind = new Vector3(1, 0, 0.4);
}

export type FogMode = "linear" | "exponential" | "none";

/**
 * Local fog (ADR 0672): an ellipsoid of fog, evaluated analytically wherever height fog is (every lit and
 * unlit material, sprites, water, particles), so it costs the same however thick it is. A sphere of
 * `radius` metres around the node, shaped by the node's transform: scale the node to flatten or stretch
 * it. Any number may exist; the renderer applies the 8 nearest the camera that are in view (4 on the low
 * particle quality). Unlit: it neither catches light nor casts shadows.
 */
@component("engine.FogVolume")
export class FogVolume extends Component {
  /** How thick the fog is at the centre: about 1 / the distance it hides things over, per metre. */
  @field(Number) density = 0.3;
  @field(Color) color = Color.white;
  /** 0: uniform fog with a hard edge; 1: thinning from the centre to nothing at the surface (quadratically). */
  @field(Number) falloff = 1;
  /** The radius of the sphere in metres, before the node's scale. */
  @field(Number) radius = 10;
  /**
   * The fog graph (ADR 0676) that makes the volume's medium in volumetric fog: a material whose shader graph has the
   * Fog target, or empty for the built-in one (this shape broken up by drifting noise). The analytic fog ignores it.
   */
  @field(AssetRef, { kind: "material", description: "A Fog material (a shader graph with the Fog target) that makes this volume in volumetric fog. Empty: the built-in one, the sphere broken up by drifting noise." })
  material = "";
  /** How much drifting noise breaks the volume up in volumetric fog, 0 (smooth) to 1 (patchy). */
  @field(Number, { description: "How much drifting noise breaks the volume up in volumetric fog, 0 (smooth) to 1 (patchy)." })
  noise = 0.5;
  /** The size of the noise's patches, in metres. */
  @field(Number, { description: "The size of the volume's patches in volumetric fog, in metres." })
  noiseScale = 4;
  /** How the noise drifts, in metres per second. */
  @field(Vector3, { description: "How the volume's patches drift in volumetric fog, in metres per second." })
  wind = new Vector3(1, 0, 0.4);
  /**
   * Only in volumetric fog (ADR 0712), as HDRP's Local Volumetric Fog: left out where fog is analytic (tiers without
   * volumetric fog, a Fog without `volumetric`). For fog that only reads right lit and shadowed, such as light shafts
   * or a room's haze: analytic fog isn't shadowed, so indoors it filled the room with the sky's light.
   */
  @field(Boolean, { description: "Only in volumetric fog: left out on tiers without it. For light shafts and indoor haze, which unshadowed analytic fog fills with the sky's light." })
  volumetricOnly = false;
}

/**
 * An interior that keeps the World's fog out (ADR 0814): a room, a cave, a ship's hold. While the camera is inside this
 * node's box, the World's Fog is drawn as if everything were `factor` times as far, where that fog is analytic: a Fog
 * that isn't `volumetric`, or a tier without volumetric fog. Analytic fog isn't shadowed, and a `lit` one carries the
 * sun's and sky's light, so without this a room fogged like the land around it fills with bright murk. Volumetric fog
 * needs none of it (ADR 0812): the walls and roof shadow it, so the room is dark but for the shafts through its
 * windows. As an HDRP local Volume overriding the fog indoors, and what Unreal games do by hand with a trigger volume.
 *
 * It changes how the Fog is drawn for that camera, not the Fog: its fields stay as authored, and the sky's baked
 * lighting (the fog outside is still there) doesn't follow the camera through the door. Fog volumes aren't thinned.
 */
@component("engine.IndoorFog")
export class IndoorFog extends Component {
  /** The interior's size in metres (x, y, z), centred on the node, before the node's scale; its rotation turns it. */
  @field(Vector3, { description: "The interior's size in metres, centred on this node. The node's rotation and scale shape it." })
  size = new Vector3(10, 4, 10);
  /** How much of the World's fog is left inside, 0 (none) to 1 (all of it). */
  @field(Number, { description: "How much of the scene's fog is left inside, 0 (none) to 1 (all of it)." })
  factor = 0.05;
  /** How far inside the box, in metres, the fog has thinned all the way; 0: at its faces (a doorway is a cut). */
  @field(Number, { description: "How far inside the box, in metres, the fog has thinned all the way. 0: at once on entering." })
  blendDistance = 0;
}

/**
 * A wind source (ADR 0761 §5, as Unity's WindZone): wind blowing along the node's forward (+Z), what sways the grass and
 * plants a terrain's layers grow. Directional: it blows the same everywhere. A scene uses one: the strongest when it
 * has several.
 */
@component("engine.WindZone")
export class WindZone extends Component {
  /** The wind's speed in metres per second. */
  @field(Number, { description: "The wind's speed in metres per second." })
  strength = 3;
  /** How much gusts vary it, 0 (steady) to 1 (gusts as strong as the wind). */
  @field(Number, { description: "How much gusts vary the wind, 0 (steady) to 1 (gusts as strong as the wind)." })
  turbulence = 0.5;
  /** How often the wind pulses, in hertz. */
  @field(Number, { description: "How often the wind swells and eases, in hertz." })
  pulseFrequency = 0.2;
}

export type ProbeRefresh = "onLoad" | "everyFrame" | "baked";

/**
 * Captures the scene around its node into a local environment map (ADR 0054). Lit and physical
 * meshes whose bounds centre lies inside the probe's box reflect it instead of the global
 * Environment; where boxes overlap, the smallest wins.
 */
@component("engine.ReflectionProbe")
export class ReflectionProbe extends Component {
  /** The box of influence in metres, centred on the node. */
  @field(Vector3) size = new Vector3(10, 10, 10);
  /** Strength of the reflections. */
  @field(Number) intensity = 1;
  /**
   * `onLoad` captures once after the scene loads; `everyFrame` recaptures continuously; `baked` uses
   * `bakedMap`, captured ahead of time in the editor (ADR 0110), and captures on load without one. Bake probes in
   * static scenery (ADR 0697): a baked probe never captures, on load or when the quality tier changes.
   */
  @field(String, { choices: ["onLoad", "everyFrame", "baked"] }) refresh: ProbeRefresh = "onLoad";
  /**
   * Box projection (ADR 0110): reflections are corrected as if the surroundings were the probe's box,
   * so they line up with a room's walls near them. For rooms and interiors; off suits open spaces.
   */
  @field(Boolean) boxProjection = false;
  /**
   * Where meshes start blending towards this probe from a neighbour, in metres inside its box's
   * faces (ADR 0110). 0: no blending, the probe takes over at its box's edge.
   */
  @field(Number) blendDistance = 1;
  /** A capture baked in the editor (a prefiltered `.env` cube map), used when `refresh` is `baked`. */
  @field(AssetRef, { kind: "envmap" }) bakedMap = "";

  /** @internal Bumped by `capture()`; the render backend recaptures when it changes. */
  _captureRequests = 0;

  /** Recapture the surroundings on the next frame, e.g. after the scene around the probe changed. */
  capture(): void {
    this._captureRequests++;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

/**
 * A mirror for planar reflections (ADR 0785 §1, HDRP's Planar Reflection Probe): a rectangle in the node's XY plane,
 * its normal the node's +Z. Smooth, flat surfaces (floors, water, glass) near it reflect a mirrored render of the scene
 * instead of reflection probes. The quality tier caps how many probes render per camera (`planarReflections`) and at
 * what size (`planarResolution`); the largest on screen win.
 */
@component("engine.PlanarReflectionProbe")
export class PlanarReflectionProbe extends Component {
  /** The mirror's rectangle in the node's XY plane, in metres. */
  @field(Vector2, { description: "The mirror's width and height in metres, in the node's XY plane. The mirror faces the node's +Z axis." })
  size = new Vector2(10, 10);
  /** How far off the plane, in metres, a surface may lie and still take the probe (HDRP's influence volume, as a slab). */
  @field(Number, { description: "How far off the mirror's plane, in metres, a surface may lie and still reflect it." }) influenceDepth = 0.5;
  /** Multiplier of the reflection (1 = default). */
  @field(Number, { description: "Strength of the reflection." }) intensity = 1;
  /**
   * `everyFrame` renders the mirrored view each frame; `onEnable` once when the probe turns on; `onDemand` only when
   * `capture()` is called (HDRP's Realtime Mode).
   */
  @field(String, { choices: ["everyFrame", "onEnable", "onDemand"], description: "When the mirrored view is redrawn: every frame, once when the probe turns on, or only when a script calls capture()." })
  refresh: PlanarRefresh = "everyFrame";
  /** The mirrored view's size: `tier` takes the quality tier's share of the camera's internal size, or a fixed fraction of it. */
  @field(String, { choices: ["tier", "quarter", "half", "full"], description: "The mirrored view's size as a share of the camera's: the quality tier's, or a quarter, half or all of it." })
  resolution: PlanarResolution = "tier";
  /** Metres the clip plane sits below the mirror, so contact seams don't show. */
  @field(Number, { description: "How far below the mirror, in metres, the mirrored view is clipped, so seams where objects touch it don't show." }) clipOffset = 0.02;
  /** Far distance of the mirrored view in metres; 0 uses the viewing camera's. */
  @field(Number, { description: "How far the mirrored view sees, in metres. 0 uses the camera's far distance." }) far = 0;
  /** The layers the mirrored view draws (HDRP's Culling Mask): leave out small props to save draws. */
  @field(Number, { integer: true, layerMask: true, animatable: false, description: "The layers the mirrored view draws. Leave out small props to save draws." })
  cullingMask = EVERYTHING;
  /** Builds the mip chain rough receivers read; off is a pure mirror, cheaper (HDRP's Rough Reflections). */
  @field(Boolean, { description: "Blurs the reflection for rough surfaces. Off is a pure mirror and costs less." }) roughReflections = true;
  /** Receivers rougher than this ignore the probe and use reflection probes, 0 to 1. */
  @field(Number, { description: "Surfaces rougher than this ignore the probe and reflect reflection probes instead, 0 to 1." }) maxRoughness = 0.5;

  /** @internal Bumped by `capture()`; the render backend redraws the mirrored view when it changes. */
  _captureRequests = 0;

  /** Redraw the mirrored view on the next frame: how an `onDemand` probe refreshes. */
  capture(): void {
    this._captureRequests++;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

/**
 * A lens flare at its node, usually on a light (ADR 0785 §4.2, HDRP's Lens Flare (SRP)): the elements of a
 * `*.lensflare.json` asset drawn along the axis from the light through the screen's centre, hidden where the light is
 * behind geometry.
 */
@component("engine.LensFlare")
export class LensFlare extends Component {
  /** The lens flare asset (`asset:flares/sun.lensflare.json`). Empty: nothing is drawn. */
  @field(AssetRef, { kind: "lensflare", description: "The lens flare asset (.lensflare.json) to draw: its ghosts, rings and streaks." }) flare = "";
  /** Multiplier of every element's brightness (1 = default). */
  @field(Number, { description: "Brightness of the whole flare." }) intensity = 1;
  /** Multiplier of every element's size (1 = default). */
  @field(Number, { description: "Size of the whole flare." }) scale = 1;
  /** On a spot light: no flare when the camera sees the light from behind or the side, outside its cone. */
  @field(Boolean, { description: "Fades the flare out when the camera is outside a spot light's cone, so a lamp seen from behind gives none." }) attenuationByLightShape = true;
  /** Metres from the camera where the flare starts to fade and where it is gone; start at or past end: no fade. */
  @field(Vector2, { description: "The distance, in metres from the camera, where the flare starts to fade and where it is gone. Leave both at 0 for no fade." })
  distanceFade = new Vector2(0, 0);
  /** The flare's scale at the start and at the end of `distanceFade`, as multipliers of `scale` (1, 1 = unchanged). */
  @field(Vector2, { description: "How the flare's size changes over the distance fade: its size multiplier at the start and at the end.", shownWhen: (t) => distanceFades(t.distanceFade) })
  scaleByDistance = new Vector2(1, 1);
  /** The share of the screen's half-size, at its edge, over which the flare fades out (0: none; 0.1 = default). */
  @field(Number, { description: "How close to the screen's edge the flare starts to fade out, as a fraction of the screen (0 = no fade)." }) screenEdgeFade = 0.1;
  /** Hides the flare where geometry covers the light (a depth test of `occlusionSamples` points; HDRP's Occlusion). */
  @field(Boolean, { description: "Hides the flare where something stands between the camera and the light." }) occlusion = true;
  /** Radius, in metres, of the disc of test points around the light. */
  @field(Number, { description: "Radius, in metres, of the area around the light that is tested for cover.", shownWhen: (t) => t.occlusion === true }) occlusionRadius = 0.1;
  /** How many points are tested (16 = default): more gives a smoother fade as the light passes behind an edge. */
  @field(Number, { integer: true, description: "How many points are tested for cover: more fades smoothly as the light passes behind an edge.", shownWhen: (t) => t.occlusion === true }) occlusionSamples = 16;
  /** Metres the test points are moved toward the camera, so the light's own housing doesn't hide it. */
  @field(Number, { description: "How far the test points are moved toward the camera, in metres, so the light's own fixture doesn't hide it.", shownWhen: (t) => t.occlusion === true }) occlusionOffset = 0.05;
  /** Whether a light just off the screen still flares: its off-screen test points count as visible. */
  @field(Boolean, { description: "Keeps the flare when the light is just off the screen, drawing the part that reaches in.", shownWhen: (t) => t.occlusion === true }) allowOffScreen = false;
}

/**
 * Most commands a ParticleSystem holds for the render backend (ADR 0611): while none run (no backend, the system
 * inactive, its effect still loading) the oldest are dropped, so a script sending one a frame can't grow it forever.
 */
const MAX_PARTICLE_COMMANDS = 256;

/** A ParticleSystem command, run by the render backend on its next frame. */
export type ParticleCommand = { op: "play" | "pause" | "restart" | "clear" } | { op: "stop"; clear: boolean } | { op: "emit"; count: number } | { op: "event"; name: string };

/** A value for an effect's exposed property (ADR 0060): a number, a vector or colour as numbers, a `#rrggbb[aa]` colour, or a curve, gradient or texture value as in the effect file. */
export type ParticlePropertyValue = number | readonly number[] | string | boolean | Record<string, unknown>;

/**
 * Plays a particle effect asset at its node (ADR 0057, 0060): a `*.particles.json` graph authored
 * in the Particle Graph. Particles follow the World's time, so pausing time pauses them, and they
 * are cosmetic: never replicated, simulated on each client.
 */
@component("engine.ParticleSystem")
export class ParticleSystem extends Component {
  /** The particle effect asset (`asset:effects/sparks.particles.json`). */
  @field(AssetRef, { kind: "particles" }) effect = "";
  /**
   * @deprecated Effects are assets (ADR 0060); the editor moves embedded effects into asset files.
   * Still played, when `effect` is empty, so scenes saved before then keep working.
   */
  @field(PlainObject, { hidden: true }) embeddedEffect: Record<string, unknown> | null = null;
  /** This instance's values for the effect's exposed properties, by name (set them with `setProperty`). */
  @field(PlainObject, { hidden: true }) overrides: Record<string, ParticlePropertyValue> = {};
  /** Start playing when the node is created. Off: wait for `play()`. */
  @field(Boolean) playOnAwake = true;
  /** Simulation speed (1 = normal), on top of the World's time scale. */
  @field(Number) timeScale = 1;
  /** Multiplies the particles' start colours. */
  @field(Color) tint = Color.white;
  /** Multiplies emission rates and bursts. The particle limit (each emitter's `maxParticles`) stays as authored. */
  @field(Number) emissionScale = 1;
  /** Destroy the node once a non-looping effect has finished and its last particle is gone. */
  @field(Boolean) destroyOnFinish = false;
  /**
   * The effect type (ADR 0671) this instance plays under, overriding the effect's own: how it is culled by distance,
   * visibility and instance count and scaled at each particle quality. Empty: the effect's type.
   */
  @field(AssetRef, { kind: "effecttype", description: "Overrides the effect's effect type (culling and scaling per particle quality). Empty: the effect's." }) effectType = "";
  /**
   * Random seed. 0 = a new random sequence every play; any other integer = the same particles every
   * play and restart, for replays, tests and lockstep.
   */
  @field(Number) seed = 0;
  /**
   * 2D (ADR 0415): the sorting layer its particles draw on, among sprites and tiles, at `orderInLayer`; and with a lit
   * 2D `material`, lit by 2D lights like them (each output's flat light: no normal maps). Empty: drawn as 3D particles,
   * ordered by their outputs' render order.
   */
  @field(String, { choices: (s) => ["", ...s.render.sortingLayers], description: "The sorting layer its particles draw on as 2D content (lit by 2D lights). Empty: 3D particles." }) sortingLayer = "";
  /** With a `sortingLayer`: the order within it (higher draws on top), as a SpriteRenderer's. */
  @field(Number, { integer: true }) orderInLayer = 0;
  /**
   * With a `sortingLayer`: a 2D material asset (`"sprite-lit"`, the default when empty, or `"sprite-unlit"`) saying
   * whether 2D lights light the particles. Their colours and textures stay their outputs'.
   */
  @field(AssetRef, { kind: "material", description: "With a sorting layer: Sprite Lit (default) or Sprite Unlit, whether 2D lights light the particles." }) material = "";

  /** @internal Commands for the render backend, in order. */
  _commands: ParticleCommand[] = [];
  /** @internal Written by the render backend each frame. */
  _state = { playing: false, paused: false, time: 0, count: 0, alive: false };

  private command(cmd: ParticleCommand): void {
    if (this._commands.length >= MAX_PARTICLE_COMMANDS) this._commands.shift();
    this._commands.push(cmd);
  }

  /** Start, or resume after `pause()`. */
  play(): void {
    this.command({ op: "play" });
  }

  /** Freeze the effect where it is; `play()` resumes it. */
  pause(): void {
    this.command({ op: "pause" });
  }

  /** Stop emitting. Particles already out live out their lives, unless `clear` removes them at once. */
  stop(options: { clear?: boolean } = {}): void {
    this.command({ op: "stop", clear: !!options.clear });
  }

  /** Start again from the beginning, removing the particles already out. */
  restart(): void {
    this.command({ op: "restart" });
  }

  /** Remove every particle, without stopping. */
  clear(): void {
    this.command({ op: "clear" });
  }

  /** Emit `count` particles at once from every emitter (sub-emitters aside). */
  emit(count: number): void {
    this.command({ op: "emit", count: Math.max(0, Math.floor(count)) });
  }

  /** Set one of the effect's exposed properties for this instance; it applies on the next frame. */
  setProperty(name: string, value: ParticlePropertyValue): void {
    this.overrides = { ...this.overrides, [name]: value };
  }

  /** This instance's value of an exposed property, or undefined if it uses the effect's own value. */
  getProperty(name: string): ParticlePropertyValue | undefined {
    return this.overrides[name];
  }

  /** Send a custom event (an Event node named `name` in the graph), which starts or stops the systems it's wired to. */
  sendEvent(name: string): void {
    this.command({ op: "event", name });
  }

  /** True while emitting (not paused or stopped). */
  get isPlaying(): boolean {
    return this._state.playing;
  }

  /** True while emitting or any particle is still alive. */
  get isAlive(): boolean {
    return this._state.alive;
  }

  /** Seconds since the effect started (or restarted). */
  get playTime(): number {
    return this._state.time;
  }

  /** Particles alive now, across every emitter. */
  get particleCount(): number {
    return this._state.count;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}
