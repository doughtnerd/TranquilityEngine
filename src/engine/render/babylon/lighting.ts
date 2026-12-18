/**
 * The lighting rig on Babylon.js (ADR 0075 stages 2–3, ADR 0252): Light components (ADR 0043), which
 * lights cast shadows and how (ADR 0050, 0053; the frame graph draws the shadow maps, `shadowPasses.ts`),
 * and the World's environment (the Environment component's lighting and skybox, `environmentRig.ts`, ADR 0589).
 *
 * Other render features don't set its state; they contribute to it during the `lighting` phase (the
 * Sky plugin its sun and baked environment, the fog how much it covers the sky, `contribute`), and the
 * renderer resolves everything in one `sync` once the phase has run. The order the parts resolve in
 * (lights, then the environment and skybox) is the rig's own.
 *
 * A World without Lights is lit by the one default rig (ADR 0277, `defaultRig.ts`), as every thumbnail and preview is.
 */
import type { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import { cullClusteredLights } from "./clusteredLightCulling";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import { LightConstants } from "@babylonjs/core/Lights/lightConstants.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { RectAreaLight } from "@babylonjs/core/Lights/rectAreaLight.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { HDRCubeTexture } from "@babylonjs/core/Materials/Textures/hdrCubeTexture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { SHADOW_MAP_SIZE, type ShadowQuality } from "../../core/graphics";
import type { World } from "../../core/World";
import { Light } from "../components";
import { worldSun } from "../sunLight";
import { Graphics } from "../Graphics";
import type { ShadowRequest } from "./shadowPasses";
import { addDefaultLights, DEFAULT_RIG, DEFAULT_SUN, DEFAULT_SUN_TOWARD } from "./defaultRig";
import { BabylonEnvironment, type EnvironmentFrame } from "./environmentRig";
import { provideAreaLightTables } from "./areaLightTables";
import { BabylonIesProfiles } from "./iesTextures";
import { fitDirectionalShadow, type ShadowFit, type ShadowFitInput } from "../lights/shadowFit";
import { cascadeNormalBias, contactShadowChannels, pcssLightSizeUV, selectNearest, shadowFilterFor, shadowKernel, type ShadowKernel } from "../lights/lightRules";
import { CONTACT_LIGHT_FLOATS, contactShadowLights, type ContactShadowLights } from "../lights/contactShadowMarch";
import { setContactShadowLights } from "./contactShadowMaterial";
import { cloudShadowAtCamera, setCloudShadow, type CloudShadowMap } from "./cloudShadowMaterial";
import { effectiveLightUnit, lightIntensityScale } from "../exposure";
import { cookieKind } from "../lights/cookies";
import { MycoAreaLight, setAreaShapes } from "./areaLightShapes";
import { BabylonCookieAtlas, type CookieDecoder } from "./cookieAtlas";
import { COOKIE_ROW_FLOATS, setCookieLights, writeCookieRow } from "./cookieLights";

import { onceWarner } from "../../core/onceWarnings";
import { worldLightmaps } from "../lightmaps/worldLightmaps";
import { EVERYTHING } from "../../core/layers";
import { setLightLayers } from "./layerMasks";
import { feedsLight, manyLightsFeed, manyLightsRunning, type ManyLightsFeed } from "./manyLightsFeed";
import { staticContent } from "../staticContent";
import { lightmapsInactive } from "./lightmapPlugin";
import { addGiLight, beginGiLights, endGiLights } from "./giLightFeed";
import { anyManyLightsView, setManyLightsAreas, setManyLightsFed } from "./manyLightsMaterial";
import { setVirtualShadowRequests, virtualShadowRequest, virtualShadowsRun, type BabylonVirtualShadowRequest } from "./virtualShadowTask";
import { virtualShadowTier } from "../lights/virtualShadowRules";
import { Refill } from "./refill";
import { renderSpace } from "../renderOrigin";

/** Scratch vector for `fitShadowArea`. */
const tmpForward = new Vector3();
/** A camera's local forward, left- and right-handed (`Vector3.Forward` makes a new vector each call). */
const FORWARD_LEFT = new Vector3(0, 0, 1);
const FORWARD_RIGHT = new Vector3(0, 0, -1);

/** A RectAreaLight's edge vectors (Babylon keeps them private; `width`/`height` set only one component each). */
type RectEdges = { _width: Vector3; _height: Vector3 };

interface LightEntry {
  light: BabylonLight;
  type: string;
  /** In the clustered light container (ADR 0079) rather than a light of the scene's own. */
  clustered: boolean;
  /**
   * ADR 0700 §4: its last shadow map, while a point or spot light casts. Parked, it keeps asking for that map (undrawn)
   * and its `shadowEnabled`, so its materials keep their shadow variant for the next shadow-casting Light of its type.
   */
  shadow?: ShadowRequest;
  /**
   * Its shadow request, made with its first shadow map and updated in place each frame after (CPU pass 4): the frame
   * graph sees the same object for as long as the entry casts, whatever its values. `shadow` is this one while it parks.
   */
  request?: ShadowRequest;
  /** A directional light's plain-map normal bias (ADR 0719) and what it was worked out from, kept from frame to frame. */
  plainBias?: { normalBias: number; half: number; size: number; kernel: ShadowKernel; value: number };
  /** Its Light's `shadowSoftness` and the PCF kernel it gives (`shadowKernel`), kept from frame to frame. */
  softness?: number;
  kernel?: ShadowKernel;
  /** Its request for virtual shadow maps (ADR 0782), made once and updated in place each frame after (W1-A). */
  virtual?: BabylonVirtualShadowRequest;
  /** ADR 0785 T20: its place in this frame's many-lights feed (−1: not fed), for its cookie (`selectCookies`). */
  feedSlot?: number;
  /** ADR 0798: what its Light was when last mirrored, and what that gave (`syncLight` skips it while they hold). */
  seen?: SeenLight;
}

/** A Light as `syncLight` last mirrored it (ADR 0798): its field version, node, colour, state and the rig's epoch. */
interface SeenLight {
  version: number;
  t: number;
  r: number;
  g: number;
  b: number;
  active: boolean;
  slotted: boolean;
  epoch: number;
  on: boolean;
}

/** A light entry's shadow request, made once (`LightEntry.request`); `syncLights` sets every field each frame. */
function requestOf(entry: LightEntry, light: BabylonLight & IShadowLight): ShadowRequest {
  return (entry.request ??= { light, drawn: false, cascaded: false, mapSize: 0, numCascades: 0, shadowMaxZ: 0, filter: "pcf", kernel: "low", bias: 0, normalBias: 0, lightSizeUV: 0, casterThreshold: 0 });
}

/**
 * ADR 0709 §4: a local light's shadow map is smaller than the tier's (a directional light's) size: a spot light's half
 * of it, a point light's cube faces a quarter, never under 256. As Unity's URP gives local lights tiles of a shared atlas
 * smaller than the main light's map, and Unreal caps local-light shadow resolution: at Ultra (4096) a full-size cube
 * map is about 400 MB, and the tech demo's tavern went past what WebKit's WebGL allows and lost its context.
 */
/**
 * ADR 0710: the smallest radius over distance from the camera a caster needs to cast a sun shadow, per shadow quality:
 * Unreal's `r.Shadow.RadiusThreshold` at each of its shadow scalability levels (Low 0.06 to Epic 0.01).
 */
const SMALL_CASTER: Record<ShadowQuality, number> = { off: 0, low: 0.06, medium: 0.04, high: 0.02, ultra: 0.01 };

/**
 * A light's shadow map size on a tier whose size is `mapSize`: point lights a quarter (six faces), spot lights half, and
 * directional lights at least 1024 (ADR 0719), as Unity sizes its main light's map apart from the others: the sun
 * shades everything in view from one map, and 512 texels across a whole view left lit ground shadowing itself.
 */
function localShadowMapSize(type: string, mapSize: number): number {
  if (type === "point") return Math.max(256, mapSize / 4);
  if (type === "spot") return Math.max(256, mapSize / 2);
  return Math.max(DIRECTIONAL_MIN_MAP, mapSize);
}

const DIRECTIONAL_MIN_MAP = 1024;

/** ADR 0700 §4: whether a Light of this type keeps its shadow map parked (local lights: a directional one's cascades follow the camera). */
const parksShadow = (type: string) => type === "point" || type === "spot";

/** WebGPU's guaranteed number of values between shader stages (`maxInterStageShaderVariables`). */
const MIN_STAGE_VARIABLES = 16;

/**
 * A Light's `range` as Babylon's: metres, with 0 meaning no limit (Babylon's default, which the
 * clustered container bounds at its `maxRange`, 16 km). Materials use glTF falloff (`useEngineLightFalloff`),
 * so a point or spot light fades with the square of distance and reaches nothing past its range.
 */
/** The near distance of point and spot shadow maps (ADR 0711): casters closer to the light than this don't shadow. */
const LOCAL_SHADOW_NEAR = 0.05;

/**
 * ADR 0711: a point or spot light's shadow map stores distances between its own near and its range, not a camera's near
 * and far (Babylon's default when a light sets none). A map kept from an earlier frame (ADR 0702) then still means the
 * same after a cut to a camera with another far plane, and an 11 m light's distances aren't spread over 6 km of half
 * float. A light with no range keeps the camera's.
 */
function shadowDepthRange(light: PointLight | SpotLight, range: number): void {
  const l = light as unknown as { shadowMinZ: number | undefined; shadowMaxZ: number | undefined };
  // Compared branch by branch: a `number | undefined` local (`range > 0 ? near : undefined`) is boxed every call on Node 26's V8.
  if (range > 0) {
    if (l.shadowMinZ !== LOCAL_SHADOW_NEAR) l.shadowMinZ = LOCAL_SHADOW_NEAR;
    if (l.shadowMaxZ !== range) l.shadowMaxZ = range;
  } else {
    if (l.shadowMinZ !== undefined) l.shadowMinZ = undefined;
    if (l.shadowMaxZ !== undefined) l.shadowMaxZ = undefined;
  }
}

/** The shown static blocks' lights (`render/staticContent.ts`), placed in render space (cell origin − O, in doubles). */
function feedStaticLights(feed: ManyLightsFeed, world: World): void {
  const blocks = staticContent(world).blocks;
  if (blocks.length === 0) return;
  const f = renderSpace(world).frame;
  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    const ox = block.origin[0] - f.x, oy = block.origin[1] - f.y, oz = block.origin[2] - f.z;
    const lights = block.lights;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]!;
      feed.addStatic(l, ox + l.offset[0], oy + l.offset[1], oz + l.offset[2]);
    }
  }
}

function lightRange(range: number): number {
  return range > 0 ? range : Number.MAX_VALUE;
}

let clustering = true;

/**
 * @internal Check pages only (`spikes/babylon/lights.ts`): turn clustering off for Worlds made after
 * this, so point and spot lights are the scene's own, to compare a frame against the clustered one.
 */
export function _setClustering(on: boolean): void {
  clustering = on;
}

/** The range a parked clustered light gets, so it falls in almost no cluster and costs almost nothing. */
const PARKED_RANGE = 0.001;

/**
 * @internal Before a camera's render pass (`scenePasses.ts`): make the scene's clustered light
 * container sort its lights and fill its depth slices again, for that camera. Babylon does it once a
 * frame (`_lightDataRenderId`), for whichever camera renders first, so a second camera in the same
 * frame (the editor's camera preview, split screen) shaded against the first camera's slices (ADR 0079).
 */
export function reclusterForNextCamera(scene: Scene): void {
  for (const light of scene.lights) {
    if (light.getTypeID() === LightConstants.LIGHTTYPEID_CLUSTERED_CONTAINER) (light as unknown as { _lightDataRenderId: number })._lightDataRenderId = -1;
  }
}

/**
 * The most Babylon lights the backend keeps, lit or parked: a material lights with the first
 * `maxSimultaneousLights` (8, `enginePbr.ts`) enabled ones, so a parked light past that could push
 * a lit one out of the material's list.
 */
const MAX_KEPT_LIGHTS = 8;

/**
 * @internal A light's `shadowEnabled`: true only while it has a shadow map this frame. Babylon's
 * frame graph object renderer sets every shadow-capable light's flag to "has a shadow map in this
 * graph" before each render and restores it after; a light left at Babylon's default (true) without
 * one flipped twice a frame, and each flip marks every mesh it lights as needing its shader defines
 * rebuilt, which cost tens of milliseconds a frame in the pirates sample.
 */
export function setShadowEnabled(light: BabylonLight, casts: boolean): void {
  if (light.shadowEnabled !== casts) light.shadowEnabled = casts;
}

/** Dispose of a Babylon light, but not a spot's IES profile, which the rig's profile cache owns and shares (ADR 0688). */
function disposeLight(light: BabylonLight | undefined): void {
  if (light instanceof SpotLight) light.iesProfileTexture = null;
  light?.dispose();
}

/** @internal A sun the sky drives the main directional light with (ADR 0114): a unit direction toward it, linear colour, intensity. */
export interface SunContribution {
  /** Towards the sun. */
  readonly direction: readonly number[];
  readonly color: readonly number[];
  readonly intensity: number;
  /** ADR 0723: the clouds' shadow map, which shadows the sun per surface (`cloudShadowMaterial.ts`). */
  readonly cloudShadow?: CloudShadowMap | null;
}

/**
 * @internal What a render feature contributes to the lighting rig in one frame (ADR 0252). Each field
 * left out keeps what another feature contributed this frame; a field nobody contributes this frame
 * is off at the next `sync` (no sun override, no sky environment, no sky fog). When two features
 * contribute the same field, the later one wins.
 */
export interface LightingContribution {
  /** Drive the main directional light (and the default sun) with this sun; null leaves the Lights as authored. */
  sun?: SunContribution | null;
  /** A procedural sky's baked environment (ADR 0112): lights the scene when the Environment's map is a sky; null until its first bake. */
  skyEnvironment?: BaseTexture | null;
  /** How much the World's fog covers the sky, 0 to 1 (ADR 0071): the skybox dims by it and hides at 1. */
  skyFog?: number;
}

/** @internal What a render feature (core or a plugin's, ADR 0135) sees of the lighting rig: it contributes, it never sets. */
export interface LightingContributions {
  contribute(c: LightingContribution): void;
}

/** @internal How the rig gets its studio room: made and owned by it (the default), or someone else's (the asset thumbnails share one, ADR 0153), or none (null). */
export interface LightingOptions {
  studio?: HDRCubeTexture | null;
  /** How light cookies are read (ADR 0785 §2.2; default: the browser's decode of the asset). */
  decodeCookie?: CookieDecoder;
  /** A render texture asset's texture, for render-texture cookies (ADR 0785 §2.2, ADR 0109; WebGPU). */
  renderTexture?: (path: string) => BaseTexture | null;
}

/** A cookie light's pose this frame (`writeCookieRow`), reused. */
interface CookiePoseScratch {
  kind: "spot" | "point" | "directional" | "area";
  origin: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
  spotAngle: number;
  size: [number, number];
  offset: [number, number];
}

/** A unit copy of the matrix column `m[o..o+2]` into `out`; false when it has no length. */
function unitColumn(m: ArrayLike<number>, o: number, out: [number, number, number]): boolean {
  const x = m[o]!, y = m[o + 1]!, z = m[o + 2]!, len = Math.sqrt(x * x + y * y + z * z); // not `Math.hypot`: it boxes three numbers
  if (!(len > 1e-12 && Number.isFinite(len))) return false;
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
  return true;
}

/**
 * @internal The lighting rig (ADR 0075 stages 2–3, ADR 0252): lights, shadows, environment and skybox on
 * the Babylon backend. Features contribute during the `lighting` phase (`contribute`); the renderer
 * calls `sync` once after it, which resolves the frame's lights, shadow requests, environment and
 * skybox from the World and those contributions, then clears the contributions for the next frame.
 */
export class BabylonLighting implements LightingContributions {
  private readonly lights = new Map<Light, LightEntry>();
  /**
   * Babylon lights whose Light went away, left enabled at zero intensity for the next Light of the
   * same type. A material's shader is compiled for the number and types of the lights on it
   * (`LIGHTCOUNT`, `POINTLIGHT3`…), so adding, removing, enabling or disabling one recompiles every
   * lit material, a 100–500 ms pause on WebGPU (the pirates match did it whenever a ship with a
   * lantern spawned or sank). Parked and reused, the set only grows to the most lights lit at once.
   */
  private readonly parked: LightEntry[] = [];
  /**
   * ADR 0079: point and spot lights without shadows go in one clustered light container, which takes
   * one slot on a material and keeps its shader the same however many lights it holds. Made with the
   * first such Light; null until then, and for good where the engine can't cluster (`clusterless`).
   */
  private cluster: ClusteredLightContainer | null = null;
  private clusterless = false;
  /** ADR 0783: the many-lights pass runs this frame (`manyLightsRunning`): set at the start of `syncLights`. */
  private manyLights = false;
  /**
   * ADR 0783 §1: the pass runs and a camera's draws read it (`anyManyLightsView`), so it traces the shadow-casting point
   * and spot lights it holds. Until a camera does (kernels still compiling, every camera ineligible: orthographic,
   * render-texture or probe-only scenes), those lights keep their shadow maps.
   */
  private manyLightsTraced = false;
  /** ADR 0785 T20: this frame's fed cookie lights (scene lights, not clustered), reused (`setManyLightsFed`). */
  private readonly fedCookieLights: BabylonLight[] = [];
  /** Clustered lights whose Light went away: dark, near zero range, for the next Light of their type. */
  private readonly clusterParked: LightEntry[] = [];
  private readonly defaults: BabylonLight[];
  private readonly warnOnce = onceWarner({ prefix: "[myco] " });
  /** The World's environment map, studio room and skybox, resolved after the lights (ADR 0589). */
  private readonly environment: BabylonEnvironment;
  /** Whether the last sync asked for cascaded shadows (the lighting diagnostics). */
  private cascading = false;
  /** How many lights the last sync gave cascades (ADR 0110; the lighting diagnostics). */
  private cascadedCount = 0;
  /**
   * The main light shader graphs read (Main Light Direction / Color nodes): the first shadow-casting
   * directional light, else the first directional
   * one, else the default sun when the World has no Lights, else toward the default sun (`DEFAULT_SUN_TOWARD`)
   * and white. `direction` is a unit world vector toward the light; `color` is linear colour × intensity.
   * Updated in place.
   */
  readonly mainLight = { direction: [...DEFAULT_SUN_TOWARD], color: [1, 1, 1] };
  /**
   * The sun volumetric fog scatters (ADR 0675): `mainLight` while it is a directional light (with that Babylon light,
   * whose shadow map the froxel grid reads), else null (no sun lights the fog). Updated by `sync`. Its colour is the
   * light's without the clouds' shadow at the camera: the froxel grid reads the cloud shadow map per froxel (ADR 0728).
   */
  volumetricSun: { readonly direction: readonly number[]; readonly color: readonly number[]; readonly light: unknown } | null = null;
  private readonly volumetricColor = [1, 1, 1];
  /** This frame's contributions so far (`contribute`), resolved and cleared by `sync`. */
  private readonly pending: Required<LightingContribution> = { sun: null, skyEnvironment: null, skyFog: 0 };
  /** What the environment resolves with, set by each `sync`. */
  private readonly environmentFrame: { -readonly [K in keyof EnvironmentFrame]: EnvironmentFrame[K] } = { far: 0, skyEnvironment: null, skyFog: 0 };
  /** The contributions the last `sync` resolved with. */
  private readonly resolved: Required<LightingContribution> = { sun: null, skyEnvironment: null, skyFog: 0 };
  /** The shadow maps the last `sync` asked for. */
  private requests: ShadowRequest[] = [];
  /** `requests`, refilled in place by each `sync` (the same list every frame, CPU pass 4). */
  private readonly requestList = new Refill<ShadowRequest>();
  /** Scratch, refilled each sync: the directional Lights given cascades, and the lights shadowed through virtual maps. */
  private readonly cascadeLights = new Refill<Light>();
  /** `fitShadowArea`'s input and fit, kept (W1-A). */
  private readonly shadowFitInput: { eye: [number, number, number]; forward: [number, number, number]; direction: [number, number, number] } & Omit<ShadowFitInput, "eye" | "forward" | "direction"> = {
    eye: [0, 0, 0],
    forward: [0, 0, 1],
    fovY: 1,
    aspect: 1,
    distance: 1,
    maxWidth: 1,
    direction: [0, -1, 0],
    mapSize: 1,
  };
  private readonly shadowFit: ShadowFit = { center: [0, 0, 0], half: 0 };
  private readonly vsmRequests = new Refill<BabylonVirtualShadowRequest>();
  /** Spot lights' IES profile textures (ADR 0688). */
  private readonly ies: BabylonIesProfiles;
  /** ADR 0688: this frame's enabled area Lights, their squared distances to the camera, and the ones given a slot (scratch, reused). */
  private readonly areaCandidates: Light[] = [];
  private readonly areaDistances: number[] = [];
  private readonly areaChosen: number[] = [];
  private readonly areaLit = new Set<Light>();
  /**
   * ADR 0688: this frame's contact-shadow lights, channel by channel (world space; the frame graph's pass reads them),
   * updated in place by `sync`.
   */
  readonly contactShadows: ContactShadowLights = contactShadowLights();
  /** ADR 0688: scratch for choosing them (reused), and each channel's Babylon light (the materials map it to an index). */
  private readonly contactCandidates: Light[] = [];
  private readonly contactTypes: string[] = [];
  private readonly contactDistances: number[] = [];
  private readonly contactChosen: number[] = [];
  private readonly contactScratch = { index: [] as number[], distance: [] as number[], chosen: [] as number[] };
  private readonly contactLights: BabylonLight[] = [];
  /** ADR 0785 §2.2: the cookie atlas, sized by the tier's `cookieAtlas`. */
  private readonly cookies: BabylonCookieAtlas;
  /** Counts syncs: the atlas evicts the cookies seen least recently. */
  private cookieFrame = 0;
  /** The `cookieLights` cap last warned about (−1: none). */
  private cookieCapWarned = -1;
  /** ADR 0785 §2.4: scratch for choosing this frame's cookie lights (reused), their Babylon lights and table rows. */
  private readonly cookieCandidates: Light[] = [];
  private readonly cookieDistances: number[] = [];
  private readonly cookieChosen: number[] = [];
  private readonly cookieLights: BabylonLight[] = [];
  /** Each cookie light's Light, for the fog (`cookieOf`). */
  private readonly cookieOwners: Light[] = [];
  private cookieRows = new Float32Array(16 * COOKIE_ROW_FLOATS);
  private readonly cookiePose: CookiePoseScratch = { kind: "spot", origin: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], spotAngle: 30, size: [10, 10], offset: [0, 0] };
  /** ADR 0785 §3: whether a lit area light this frame is a disc or a tube. */
  private shapedAreas = false;

  constructor(
    private readonly scene: Scene,
    options: LightingOptions = {},
  ) {
    this.environment = new BabylonEnvironment(scene, this.warnOnce, options.studio);
    this.ies = new BabylonIesProfiles(scene);
    this.cookies = new BabylonCookieAtlas(scene, { decode: options.decodeCookie, renderTexture: options.renderTexture, warn: this.warnOnce });
    // The light a World without Lights gets: the default rig's (ADR 0277).
    const { ambient, sun } = addDefaultLights(scene, "myco.default");
    this.defaults = [ambient, sun];
  }

  /** Add to this frame's contributions (see {@link LightingContribution}). */
  contribute(c: LightingContribution): void {
    if (c.sun !== undefined) this.pending.sun = c.sun;
    if (c.skyEnvironment !== undefined) this.pending.skyEnvironment = c.skyEnvironment;
    if (c.skyFog !== undefined) this.pending.skyFog = c.skyFog;
  }

  /**
   * Step 8, once the `lighting` phase's features have contributed: resolve the frame's lights and shadow
   * requests, then the environment and skybox, from the World and this frame's contributions, and clear
   * the contributions. `camera` draws the main view (cascades follow it), or null; `far` is its far plane,
   * which the skybox fits inside until `fit` sizes it per camera.
   */
  sync(world: World, camera: BabylonCamera | null, far: number): void {
    const { pending, resolved } = this;
    resolved.sun = pending.sun;
    resolved.skyEnvironment = pending.skyEnvironment;
    resolved.skyFog = Math.min(1, Math.max(0, pending.skyFog));
    pending.sun = pending.skyEnvironment = null;
    pending.skyFog = 0;
    this.requests = this.syncLights(world, camera);
    const frame = this.environmentFrame; // set in place: nothing made a frame
    frame.far = far;
    frame.skyEnvironment = resolved.skyEnvironment;
    frame.skyFog = resolved.skyFog;
    this.environment.sync(world, frame);
  }

  /** The shadow maps the last `sync` asked for: one per shadow-casting light, drawn while it's on (ADR 0699). */
  shadows(): ShadowRequest[] {
    return this.requests;
  }

  /**
   * Mirror the World's Lights, and return their shadow maps: one per shadow-casting light (drawn while it's on, ADR
   * 0699), cascaded for the first `cascadedLights` directional ones (ADR 0110) on tiers
   * with cascades when a camera draws the view (cascades follow it).
   */
  private syncLights(world: World, camera: BabylonCamera | null): ShadowRequest[] {
    const tier = Graphics.tier;
    const mapSize = SHADOW_MAP_SIZE[tier.shadows];
    const cascadeFill = this.cascadeLights;
    cascadeFill.begin();
    // Indexed loops in this function (CPU pass 4): a `for…of` made an array iterator a frame whenever V8 didn't inline the
    // calls around it (`node --max-inlined-bytecode-size=200` showed it every run, about 56 bytes a frame).
    const worldLights = world._componentsOfType(Light);
    if (camera && mapSize && tier.shadowCascades > 1) {
      for (let i = 0; i < worldLights.length; i++) {
        const l = worldLights[i]!;
        if (cascadeFill.count >= this.cascadeLimit(tier.cascadedLights ?? 1)) break;
        if (l.type === "directional" && l.castShadows && l.isActiveAndEnabled) cascadeFill.push(l);
      }
    }
    const cascadeLights = cascadeFill.end();
    let any = false;
    this.cascading = false;
    this.cascadedCount = 0;
    const shadows = this.requestList;
    shadows.begin();
    // ADR 0783 (T18): while the many-lights pass runs, the clustered point and spot lights are fed to it too.
    this.manyLights = manyLightsRunning(this.scene.getEngine(), tier) !== null;
    this.manyLightsTraced = this.manyLights && anyManyLightsView(this.scene);
    this.lightsBakedOut = worldLightmaps(world).active && !lightmapsInactive(this.scene);
    this.stepEpoch(world, tier);
    const feed = this.manyLights ? manyLightsFeed(this.scene) : null;
    feed?.begin();
    let main: BabylonLight | null = null;
    const sun = this.sunLight(world);
    // ADR 0782 (T12): on WebGPU with the tier's virtual shadows, the sun casts through the paged pool, not cascades.
    const vsmTier = virtualShadowsRun(this.scene.getEngine()) ? virtualShadowTier(tier.shadows, tier.virtualShadows ?? false) : null;
    const vsmRequests = this.vsmRequests;
    vsmRequests.begin();
    this.virtualLocal = vsmTier !== null;
    this.selectAreaLights(world, camera, tier.areaLights);
    // ADR 0783 T23: under the pass the lit area lights are fed to it (and compiled out of opaque draws with it) only
    // while every one of them can be: one with a restricted layer mask keeps them all forward lights. A cookie doesn't
    // (ADR 0785 T20: the pass reads a rectangle's cookie too).
    const areasFed = this.manyLights && this.areasFeedable();
    setManyLightsAreas(this.scene, areasFed);
    this.shapedAreas = false;
    const giLights = beginGiLights(this.scene);
    const fedCookies = this.fedCookieLights;
    let fedCookieCount = 0;
    for (let i = 0; i < worldLights.length; i++) {
      const l = worldLights[i]!;
      const slotted = l.type !== "area" || this.areaLit.has(l);
      // An area light past the tier's slots is never made; one that had a slot stays, dark (see `parked`).
      if (!slotted && !this.lights.has(l)) continue;
      const on = this.syncLight(world, l, slotted);
      const entry = this.lights.get(l)!;
      // ADR 0785 T20: a point or spot light with a cookie is a scene light (`wantsCluster`) the pass holds all the same;
      // opaque draws with the pass compile its forward copy out, whether it's on or not (no recompile as it turns on).
      const fedCookie = !!feed && !entry.clustered && !!l.cookie && (l.type === "point" || l.type === "spot") && feedsLight(l) && (l.cullingMask | 0) === EVERYTHING;
      if (fedCookie) fedCookies[fedCookieCount++] = entry.light;
      entry.feedSlot = -1;
      if (feed && on && (entry.clustered || fedCookie || (areasFed && l.type === "area" && slotted))) {
        entry.feedSlot = feed.count;
        feed.add(l, entry.light as PointLight | SpotLight | RectAreaLight, l.castShadows && !!mapSize);
      }
      if (on && l.type === "area" && (l.areaShape ?? "rectangle") !== "rectangle") this.shapedAreas = true;
      if (on && l === sun) {
        if (this.resolved.sun) this.applySun(entry.light);
        main = entry.light;
      }
      // ADR 0784 §4: while GI lights the world, it lights with the same lights (the sun as the sky set it).
      if (giLights && on) addGiLight(giLights, l.type, entry.light, l.castShadows, l === sun);
      // ADR 0699: a shadow-casting Light keeps its shadow map while it's off, undrawn, as it keeps its light (see `parked`):
      // otherwise turning it on (a lantern lit at dusk, a station's lights) recompiled every material it lights.
      // ADR 0783: a clustered light has no shadow map (under the many-lights pass a shadow-casting one is traced instead),
      // nor a fed cookie light once a camera reads the pass (ADR 0785 T20: traced as the clustered ones are).
      const tracedCookie = fedCookie && this.manyLightsTraced;
      const casts = l.castShadows && l.type !== "ambient" && l.type !== "area" && !!mapSize && slotted && !entry.clustered && !tracedCookie;
      // ADR 0782 wave 4 (T24): spot and point lights too, through local maps; Babylon makes them no shadow map.
      if (casts && vsmTier && ((l.type === "directional" && l === sun) || l.type === "spot" || l.type === "point")) {
        setShadowEnabled(entry.light, false);
        delete entry.shadow;
        vsmRequests.push((entry.virtual = virtualShadowRequest(entry.light as DirectionalLight | SpotLight | PointLight, l, on, tier.softShadows, entry.virtual)));
        if (on) any = true;
        continue;
      }
      // ADR 0783 T22: a shadow-casting spot or point light the many-lights pass holds (clustered, no shadow map) traces
      // virtual maps where the tier has them: its request is `sampled` (the samples request its pages; its slots ordered
      // by its `shadowMethod`).
      if (!casts && vsmTier && this.manyLightsTraced && (entry.clustered || tracedCookie) && l.castShadows && !!mapSize && slotted && (l.type === "spot" || l.type === "point")) {
        vsmRequests.push((entry.virtual = virtualShadowRequest(entry.light as SpotLight | PointLight, l, on, tier.softShadows, entry.virtual, true)));
      }
      setShadowEnabled(entry.light, casts);
      if (on) any = true;
      if (!casts) {
        delete entry.shadow;
        continue;
      }
      const light = entry.light as BabylonLight & IShadowLight;
      const cascaded = cascadeLights.includes(l);
      if (cascaded) {
        this.cascading = true;
        this.cascadedCount++;
      }
      const size = localShadowMapSize(l.type, mapSize);
      // Worked out again only when the softness changed (W1-A): a fractional argument is boxed when V8 doesn't inline the call.
      if (entry.softness !== l.shadowSoftness) {
        entry.softness = l.shadowSoftness;
        entry.kernel = shadowKernel(l.shadowSoftness);
      }
      const kernel = entry.kernel!;
      let normalBias = l.shadowNormalBias;
      if (!cascaded && light instanceof DirectionalLight) {
        // ADR 0719: the plain map's normal bias grows with its texel, as each cascade's does (`cascadeBias.ts`).
        this.fitShadowArea(light, l, camera, tier.shadowDistance, size);
        // Worked out again only when what it's made of changed (W1-A): a call V8 doesn't inline boxes fractional arguments.
        const half = this.shadowFit.half, bias = (entry.plainBias ??= { normalBias: NaN, half: NaN, size: 0, kernel: "low", value: 0 });
        if (bias.normalBias !== l.shadowNormalBias || bias.half !== half || bias.size !== size || bias.kernel !== kernel) {
          bias.normalBias = l.shadowNormalBias;
          bias.half = half;
          bias.size = size;
          bias.kernel = kernel;
          bias.value = cascadeNormalBias(l.shadowNormalBias, 1 / half, size, kernel);
        }
        normalBias = bias.value;
      }
      const filter = shadowFilterFor(l.shadowQuality, l.type, tier.softShadows);
      // In place (CPU pass 4): the same request each frame, so the frame graph's consumers keep it.
      const request = requestOf(entry, light);
      request.light = light;
      request.drawn = on;
      request.cascaded = cascaded;
      request.mapSize = size;
      request.numCascades = tier.shadowCascades;
      request.shadowMaxZ = tier.shadowDistance;
      request.filter = filter;
      request.kernel = kernel;
      request.bias = l.shadowBias;
      request.normalBias = normalBias;
      request.lightSizeUV = filter === "pcss" ? pcssLightSizeUV(l) : 0;
      request.casterThreshold = l.type === "directional" ? SMALL_CASTER[tier.shadows] : 0;
      shadows.push(request);
      if (parksShadow(l.type)) entry.shadow = request;
      else delete entry.shadow;
    }
    if (fedCookies.length !== fedCookieCount) fedCookies.length = fedCookieCount;
    setManyLightsFed(this.scene, fedCookies);
    // ADR 0786 §2.4 (T14): streamed cells' static lights go into the many-lights table after the Lights (no Babylon light).
    if (feed) feedStaticLights(feed, world);
    // ADR 0700 §4: parked lights that cast keep their maps, undrawn, as Unity's shadowed-light slots: the next
    // shadow-casting Light of their type takes one and recompiles nothing. A tier without shadows lets them go.
    for (let i = 0; i < this.parked.length; i++) {
      const e = this.parked[i]!;
      if (!e.shadow) continue;
      // Under virtual shadow maps no spot or point light has a Babylon map to keep (T24).
      if (!mapSize || (vsmTier && parksShadow(e.type))) {
        delete e.shadow;
        setShadowEnabled(e.light, false);
        continue;
      }
      // Its own request, kept from its last frame lit: no Light syncs it while it parks, and taking it back sets it again.
      const parked = e.shadow;
      parked.drawn = false;
      parked.mapSize = localShadowMapSize(e.type, mapSize);
      shadows.push(parked);
    }
    setVirtualShadowRequests(this.scene, vsmTier, tier.shadowDistance, vsmRequests.end());
    this.selectContactShadows(world, camera, sun, tier.contactShadows);
    setAreaShapes(this.scene, this.shapedAreas);
    this.selectCookies(world, camera, tier.cookieAtlas ?? 0, tier.cookieLights ?? 0);
    endGiLights(giLights); // after the cookies: GI's lights take this frame's (ADR 0785 §2.4, T23)
    this.reservePointLights();
    // A World with no Light of its own gets the default ones, so meshes never draw black.
    for (let i = 0; i < this.defaults.length; i++) {
      const d = this.defaults[i]!;
      if (d.isEnabled(false) === any) d.setEnabled(!any); // setting it again has every mesh look its lights up again
      setShadowEnabled(d, false);
    }
    this.syncDefaultSun();
    // ADR 0723: the light the sky drives takes the clouds' shadow map.
    const sunOver = this.resolved.sun;
    setCloudShadow(this.scene, sunOver ? (main ?? (any ? null : this.defaults[1])) : null, sunOver?.cloudShadow ?? null, sunOver?.direction ?? null);
    this.syncMainLight(main ?? (any ? null : this.defaults[1]));
    return shadows.end();
  }

  /**
   * ADR 0688: the enabled area Lights that light this frame, in `areaLit`: the tier's `areaLights` nearest the camera
   * (Babylon doesn't cluster area lights, so each costs every lit pixel). Without a camera, the first ones.
   */
  private selectAreaLights(world: World, camera: BabylonCamera | null, max: number): void {
    const { areaCandidates: candidates, areaDistances: distances, areaChosen: chosen, areaLit: lit } = this;
    if (lit.size) lit.clear(); // a Set's clear makes a new table, even an empty one's

    // Indexed loops, and the candidates written by index and cut once (W1-A): `for…of` made an iterator whenever V8
    // didn't inline around it, and `length = 0` then pushes gave the list's storage back each frame.
    const eye = camera?.globalPosition;
    const worldLights = world._componentsOfType(Light);
    let n = 0;
    for (let i = 0; i < worldLights.length; i++) {
      const l = worldLights[i]!;
      if (l.type !== "area" || !l.isActiveAndEnabled) continue;
      const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
      distances[n] = eye ? (m[o + 12] - eye.x) ** 2 + (m[o + 13] - eye.y) ** 2 + (m[o + 14] - eye.z) ** 2 : 0;
      candidates[n++] = l;
    }
    if (candidates.length !== n) candidates.length = n;
    selectNearest(distances, n, max, chosen);
    for (let i = 0; i < chosen.length; i++) lit.add(candidates[chosen[i]!]!);
  }

  /** ADR 0783 T23: whether the pass can hold every area light `selectAreaLights` chose (every layer; cookies too, ADR 0785 T20). */
  private areasFeedable(): boolean {
    const { areaCandidates: candidates, areaChosen: chosen } = this;
    for (let i = 0; i < chosen.length; i++) {
      const l = candidates[chosen[i]!]!;
      if (!feedsLight(l) || (l.cullingMask | 0) !== EVERYTHING) return false;
    }
    return true;
  }

  /**
   * ADR 0688: the lit Lights with `contactShadows` on that get a mask channel this frame (`contactShadowChannels`: the
   * sun first, then the nearest point, spot and area lights, 4 in all), into `contactShadows` and the materials' table.
   */
  private selectContactShadows(world: World, camera: BabylonCamera | null, sun: Light | null, enabled: boolean): void {
    const { contactCandidates: candidates, contactTypes: types, contactDistances: distances, contactChosen: chosen, contactLights: lights } = this;
    // Indexed loops, the lists written by index and cut once, and no three-argument `Math.hypot` (W1-A; see `selectAreaLights`).
    let sunIndex = -1, n = 0;
    const eye = camera?.globalPosition;
    if (enabled) {
      const worldLights = world._componentsOfType(Light);
      for (let i = 0; i < worldLights.length; i++) {
        const l = worldLights[i]!;
        if (!l.contactShadows || !l.isActiveAndEnabled || l.type === "ambient" || !this.lights.has(l)) continue;
        if (this.lights.get(l)!.clustered) continue; // ADR 0783: in the container (the many-lights pass traces it): no index of its own
        if (l.type === "area" && !this.areaLit.has(l)) continue;
        const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
        if (l === sun) sunIndex = n;
        distances[n] = eye ? (m[o + 12] - eye.x) ** 2 + (m[o + 13] - eye.y) ** 2 + (m[o + 14] - eye.z) ** 2 : 0;
        types[n] = l.type;
        candidates[n++] = l;
      }
    }
    if (candidates.length !== n) candidates.length = types.length = n;
    const count = contactShadowChannels(types, distances, n, sunIndex, enabled, chosen, this.contactScratch);
    const data = this.contactShadows.data;
    for (let c = 0; c < count; c++) {
      const l = candidates[chosen[c]];
      const light = this.lights.get(l)!.light;
      const d = c * CONTACT_LIGHT_FLOATS;
      if (light instanceof DirectionalLight) {
        const v = light.direction, len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) || 1;
        data[d] = 1;
        data[d + 1] = -v.x / len;
        data[d + 2] = -v.y / len;
        data[d + 3] = -v.z / len;
      } else {
        const p = (light as BabylonLight & { position: Vector3 }).position;
        data[d] = 2;
        data[d + 1] = p.x;
        data[d + 2] = p.y;
        data[d + 3] = p.z;
      }
      data[d + 4] = Math.max(0, l.contactShadowLength);
      lights[c] = light;
    }
    if (lights.length !== count) lights.length = count;
    this.contactShadows.count = count;
    setContactShadowLights(this.scene, lights, count);
  }

  /**
   * ADR 0785 §2.4: this frame's forward cookie lights (spot, point, directional and rectangle area Lights with a `cookie`, lit and of the
   * scene's own), at most the tier's `cookieLights`, directional lights first, then nearest the camera; past the cap a
   * light draws without its cookie (warned once). Each gets its rectangle in the atlas (sized by the tier's
   * `cookieAtlas`; 0 is none) and its row in the materials' table (`cookieLights.ts`). A cookie still loading, or that
   * can't fit, leaves its light without one this frame. The many-lights pass's fed cookie lights take the same
   * rectangles (ADR 0785 T20, `ManyLightsFeed.setCookie`).
   */
  private selectCookies(world: World, camera: BabylonCamera | null, atlasSize: number, max: number): void {
    const { cookieCandidates: candidates, cookieDistances: distances, cookieChosen: chosen, cookieLights: lights, cookies: atlas } = this;
    const feed = this.manyLights ? manyLightsFeed(this.scene) : null;
    atlas.setSize(atlasSize);
    const frame = ++this.cookieFrame;
    // Indexed loops, the lists written by index and cut once (W1-A; see `selectAreaLights`).
    let n = 0;
    const eye = camera?.globalPosition;
    if (atlas.size > 0) {
      const worldLights = world._componentsOfType(Light);
      for (let i = 0; i < worldLights.length; i++) {
        const l = worldLights[i]!;
        if (!l.cookie || !l.isActiveAndEnabled) continue;
        const kind = cookieKind(l.type, l.areaShape ?? "rectangle");
        if (kind === "none") continue;
        const entry = this.lights.get(l);
        if (!entry || entry.clustered || entry.light.intensity <= 0) continue;
        const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
        distances[n] = l.type === "directional" ? -1 : eye ? (m[o + 12] - eye.x) ** 2 + (m[o + 13] - eye.y) ** 2 + (m[o + 14] - eye.z) ** 2 : 0;
        candidates[n++] = l;
      }
    }
    if (candidates.length !== n) candidates.length = n;
    selectNearest(distances, n, max, chosen);
    if (candidates.length > chosen.length && this.cookieCapWarned !== max) {
      this.cookieCapWarned = max; // the message is built once a cap, not each frame
      this.warnOnce(`cookie|cap|${max}`, `${candidates.length} lights have cookies, more than this quality tier draws (cookieLights ${max}); the farthest light without their cookies.`);
    }
    if (this.cookieRows.length < chosen.length * COOKIE_ROW_FLOATS) this.cookieRows = new Float32Array(chosen.length * 2 * COOKIE_ROW_FLOATS);
    const pose = this.cookiePose;
    let count = 0;
    const owners = this.cookieOwners;
    for (let c = 0; c < chosen.length; c++) {
      const l = candidates[chosen[c]!]!;
      const kind = l.type === "directional" ? "directional" : l.type === "point" ? "point" : l.type === "area" ? "area" : "spot";
      const rect = atlas.rect(l.cookie, kind, frame);
      if (!rect) continue;
      const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
      if (!unitColumn(m, o, pose.right) || !unitColumn(m, o + 4, pose.up) || !unitColumn(m, o + 8, pose.forward)) continue;
      pose.kind = kind;
      pose.origin[0] = m[o + 12]!;
      pose.origin[1] = m[o + 13]!;
      pose.origin[2] = m[o + 14]!;
      pose.spotAngle = l.spotAngle;
      pose.size[0] = l.cookieSize.x;
      pose.size[1] = l.cookieSize.y;
      pose.offset[0] = l.cookieOffset.x;
      pose.offset[1] = l.cookieOffset.y;
      writeCookieRow(this.cookieRows, count * COOKIE_ROW_FLOATS, pose, rect, atlas.size);
      const entry = this.lights.get(l)!;
      lights[count] = entry.light;
      owners[count] = l;
      count++;
      if (feed && (entry.feedSlot ?? -1) >= 0) feed.setCookie(entry.feedSlot!, rect, pose.right, pose.up, pose.forward);
    }
    if (lights.length !== count) lights.length = count;
    if (owners.length !== count) owners.length = count;
    setCookieLights(this.scene, atlas.texture, lights, this.cookieRows, count, owners);
    // ADR 0785 T20: the many-lights pass has no cap (one table row a light): a fed cookie light past `cookieLights` still
    // gets its rectangle for the pass, without a forward row (opaque draws keep its cookie, blended ones lose it).
    if (!feed) return;
    for (let c = 0; c < n; c++) {
      const l = candidates[c]!;
      const slot = this.lights.get(l)!.feedSlot ?? -1;
      if (slot < 0 || feed.lights[slot]!.cookie) continue;
      const rect = atlas.rect(l.cookie, l.type === "point" ? "point" : l.type === "area" ? "area" : "spot", frame);
      const m = renderSpace(world).matrix(world, l.node.entity), o = l.node.entity * 16;
      if (!rect || !unitColumn(m, o, pose.right) || !unitColumn(m, o + 4, pose.up) || !unitColumn(m, o + 8, pose.forward)) continue;
      feed.setCookie(slot, rect, pose.right, pose.up, pose.forward);
    }
  }

  /**
   * The World's sun (ADR 0393), which the sky drives and shader graphs' Main Light reads, whatever the
   * shadow tier: the enabled directional Light flagged `sun`, else the brightest enabled directional one.
   * Several flagged: the brightest of them, with a warning once. Ties go to the first.
   */
  private sunLight(world: World): Light | null {
    const { light, flagged } = worldSun(world);
    if (light && flagged > 1) {
      this.warnOnce("sun|several", `${flagged} directional lights are flagged sun; using the brightest, "${light.node.name}". Flag only one.`);
    }
    return light;
  }

  /**
   * @internal The editor: the way a directional Light shines now, the sky's when the sky drives it; null for other Lights
   * and ones off. The same array each call, valid until the next (the editor draws each light's wires with it, every frame).
   */
  lightDirection(l: Light): readonly [number, number, number] | null {
    const light = this.lights.get(l)?.light;
    if (!(light instanceof DirectionalLight) || !l.isActiveAndEnabled) return null;
    const { x, y, z } = light.direction, n = Math.sqrt(x * x + y * y + z * z) || 1, out = this.direction;
    out[0] = x / n;
    out[1] = y / n;
    out[2] = z / n;
    return out;
  }
  private readonly direction: [number, number, number] = [0, 0, 0];

  private applySun(light: BabylonLight): void {
    const sun = this.resolved.sun;
    if (!sun || !(light instanceof DirectionalLight)) return;
    light.direction = light.direction.set(-sun.direction[0], -sun.direction[1], -sun.direction[2]);
    light.diffuse.set(sun.color[0], sun.color[1], sun.color[2]);
    light.specular.copyFrom(light.diffuse);
    light.intensity = Math.max(0, sun.intensity);
  }

  /** The default sun (a World without Lights) follows the sky too, and goes back when it stops. */
  private syncDefaultSun(): void {
    const sun = this.defaults[1] as DirectionalLight;
    if (this.resolved.sun) return this.applySun(sun);
    sun.direction = sun.direction.copyFrom(DEFAULT_SUN);
    sun.diffuse.set(1, 1, 1);
    sun.specular.set(1, 1, 1);
    sun.intensity = DEFAULT_RIG.sun;
  }

  /**
   * How many lights may have cascades: the tier's `cascadedLights`, but one on devices at WebGPU's
   * minimum of 16 values between shader stages. Each cascaded light passes two more (its position from
   * the camera and depth metric), and a material past the device's limit fails to compile and draws
   * black (see `clusterContainer`).
   */
  private cascadeLimit(wanted: number): number {
    const max = this.scene.getEngine().getCaps().maxVaryingVectors;
    return max <= MIN_STAGE_VARIABLES ? 1 : Math.max(1, Math.min(4, wanted));
  }

  private syncMainLight(light: BabylonLight | null): void {
    const { direction, color } = this.mainLight;
    const unshadowed = this.volumetricColor;
    // The same object while the same light is the sun (its arrays are set in place below): nothing made a frame.
    const sun = light instanceof DirectionalLight && light.isEnabled() ? light : null;
    if (!sun) this.volumetricSun = null;
    else if (this.volumetricSun?.light !== sun) this.volumetricSun = { direction, color: unshadowed, light: sun };
    if (light instanceof DirectionalLight) {
      const d = light.direction;
      const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z) || 1; // not `Math.hypot`, which boxes its numbers (see `pose`)
      direction[0] = -d.x / len;
      direction[1] = -d.y / len;
      direction[2] = -d.z / len;
      const c = light.diffuse; // already linear (`syncLight`)
      // ADR 0723: graph materials' Main Light reads no cloud shadow map: the sun as at the camera. Volumetric fog reads the
      // map per froxel (ADR 0728), so it takes the sun unshadowed.
      const k = light.intensity * cloudShadowAtCamera(this.scene, light);
      color[0] = c.r * k;
      color[1] = c.g * k;
      color[2] = c.b * k;
      unshadowed[0] = c.r * light.intensity;
      unshadowed[1] = c.g * light.intensity;
      unshadowed[2] = c.b * light.intensity;
    } else {
      [direction[0], direction[1], direction[2]] = DEFAULT_SUN_TOWARD;
      color[0] = color[1] = color[2] = 1;
      unshadowed[0] = unshadowed[1] = unshadowed[2] = 1;
    }
  }

  /**
   * ADR 0798: the rig's state every mirrored light depends on, as one number that grows when any of it changes: the
   * tier, whether the many-lights pass traces, whether baked lights are out, the clustered container, the render origin.
   */
  private stepEpoch(world: World, tier: object): void {
    const o = renderSpace(world).fromWorld;
    const k = this.epochKey;
    if (k.tier === tier && k.version === Graphics._version && k.traced === this.manyLightsTraced && k.baked === this.lightsBakedOut && k.cluster === this.cluster && k.x === o[12] && k.y === o[13] && k.z === o[14]) return;
    k.tier = tier;
    k.version = Graphics._version;
    k.traced = this.manyLightsTraced;
    k.baked = this.lightsBakedOut;
    k.cluster = this.cluster;
    k.x = o[12]!;
    k.y = o[13]!;
    k.z = o[14]!;
    this.lightEpoch++;
  }
  private readonly epochKey: { tier: object | null; version: number; traced: boolean; baked: boolean; cluster: unknown; x: number; y: number; z: number } = { tier: null, version: -1, traced: false, baked: false, cluster: null, x: 0, y: 0, z: 0 };
  private lightEpoch = 0;
  /** This frame: `baked` Lights light nothing (the World draws with its lightmaps, ADR 0690 §1). */
  private lightsBakedOut = false;

  /**
   * Mirror one Light; true if it lights the scene. `slotted` false (an area light past the tier's slots) keeps it dark.
   * ADR 0798 (Unreal's `MarkRenderStateDirty`, Godot's `light_set_*`): a point, spot or area Light whose fields, node,
   * colour, state and the rig's epoch are as when last mirrored is left as it is.
   */
  private syncLight(world: World, l: Light, slotted: boolean): boolean {
    let entry = this.lights.get(l);
    const active = l.isActiveAndEnabled;
    const s = entry?.seen;
    const c = l.color;
    if (s && s.version === l._version && s.t === world.tVersion[l.node.entity] && s.epoch === this.lightEpoch && s.active === active && s.slotted === slotted && s.r === c.r && s.g === c.g && s.b === c.b) return s.on;
    const clustered = this.wantsCluster(l);
    if (!entry || entry.type !== l.type || entry.clustered !== clustered) {
      if (entry) this.release(l);
      entry = this.unpark(l, clustered, this.castsLocal(l)) ?? this.create(l, clustered);
      entry.seen = undefined;
      this.lights.set(l, entry);
    }
    const on = this.mirror(world, l, entry, clustered, active, slotted);
    // Directional lights follow the sky and their shadow fit, and an IES profile loads late: those are mirrored each frame.
    if (l.type === "directional" || l.iesProfile) return on;
    const seen = (entry.seen ??= { version: 0, t: 0, r: 0, g: 0, b: 0, active: false, slotted: false, epoch: 0, on: false });
    seen.version = l._version;
    seen.t = world.tVersion[l.node.entity]!;
    seen.r = c.r;
    seen.g = c.g;
    seen.b = c.b;
    seen.active = active;
    seen.slotted = slotted;
    seen.epoch = this.lightEpoch;
    seen.on = on;
    return on;
  }

  private mirror(world: World, l: Light, entry: LightEntry, clustered: boolean, active: boolean, slotted: boolean): boolean {
    const { light } = entry;
    setLightLayers(light, l.cullingMask); // ADR 0696: the layers it lights
    // A Light that's off stays enabled at zero intensity, so its material variants stay (see `parked`).
    // ADR 0690 §1: a `baked` light's light is in the lightmaps (lightmapped meshes) and the light probes (the rest), so
    // once the World draws with lightmaps it lights nothing at runtime. Before a bake it lights as a real-time light.
    // ADR 0784 §8: while dynamic GI lights the world the lightmaps aren't read, so a `baked` light is live again.
    const on = active && slotted && !(l.bakeMode === "baked" && this.lightsBakedOut);
    if (!light.isEnabled()) light.setEnabled(true);
    if (!on) {
      light.intensity = 0;
      if (clustered) (light as PointLight | SpotLight).range = PARKED_RANGE;
      return false;
    }
    // In place: no new colours or vectors per light per frame (Babylon reads them by value).
    const color = light.diffuse.set(l.color.r, l.color.g, l.color.b).toLinearSpaceToRef(light.diffuse);
    light.intensity = this.intensityOf(l);
    return this.pose(world, l, light, color);
  }

  /**
   * ADR 0686: a Light's intensity in the shader's scale (Babylon's photometric one: lux, candela, nits), from its unit.
   * A spot light with an IES profile in candela shines at the profile's peak candela times `intensity` (once loaded).
   */
  private intensityOf(l: Light): number {
    const intensity = Math.max(0, l.intensity);
    const unit = effectiveLightUnit(l.type, l.unit ?? "legacy");
    if (unit === "legacy") return intensity;
    if (unit === "candela" && l.type === "spot" && l.iesProfile) {
      const peak = this.ies.peakCandela(l.iesProfile);
      if (peak !== null) return intensity * peak;
    }
    return intensity * lightIntensityScale(l.type, unit, l.width, l.height, l.areaShape);
  }

  /**
   * Once the World has a point light, fill the slots a material has left with dark point lights, so
   * point lights coming later (a ship's lantern as it spawns) take one instead of recompiling every
   * lit material once per new high (see `parked`). A dark light costs a little shading per pixel.
   */
  private reservePointLights(): void {
    if (this.cluster) return; // point lights cluster: nothing to reserve
    this.countLights();
    if (!this.counted.points) return;
    while (this.regularCount() < MAX_KEPT_LIGHTS) {
      const light = new PointLight("myco.parked", Vector3.Zero(), this.scene);
      light.intensity = 0;
      setShadowEnabled(light, false);
      this.parked.push({ light, type: "point", clustered: false });
    }
  }

  /** Lights of the scene's own, lit or parked: what counts against a material's 8 (the container takes one). */
  private regularCount(): number {
    this.countLights();
    return this.counted.regular + this.parked.length + (this.cluster ? 1 : 0);
  }

  /**
   * Counts the lights in use into `counted`. With `forEach` and a callback made once: a `for…of` over the Map's values
   * makes an iterator each call where V8 can't optimise it away (CPU pass 4, about 370 bytes a frame here).
   */
  private countLights(): void {
    this.counted.points = false;
    this.counted.regular = 0;
    this.lights.forEach(this.countLight);
  }
  private readonly counted = { points: false, regular: 0 };
  private readonly countLight = (e: LightEntry): void => {
    if (e.type === "point") this.counted.points = true;
    if (!e.clustered) this.counted.regular++;
  };

  /** Whether `l` goes in the clustered light container (ADR 0079): a point or spot light without a shadow map, where the engine can cluster. */
  private wantsCluster(l: Light): boolean {
    if (l.type !== "point" && l.type !== "spot") return false;
    if ((l.cullingMask | 0) !== EVERYTHING) return false; // ADR 0696: the container's shader lights every mesh
    // ADR 0783 (T18): while the many-lights pass runs, it traces the shadows (and contact shadows) of the lights it holds,
    // so a shadow-casting point or spot light it holds goes in the container too, with no shadow map.
    const traced = this.manyLightsTraced && feedsLight(l);
    if (!traced && l.castShadows && SHADOW_MAP_SIZE[Graphics.tier.shadows]) return false;
    if (l.type === "spot" && l.iesProfile) return false; // the container's shader has no IES profiles (ADR 0688)
    // ADR 0688: contact shadows multiply a light's own shadow by its index in the material; the container's lights have none.
    if (!traced && l.contactShadows && Graphics.tier.contactShadows) return false;
    // ADR 0785 §2.4: a cookie is read by the light's index in the material; the container's lights have none. While the
    // tier draws cookies at all, a Light with one stays a scene light even past the cap, so the cap moving recompiles nothing.
    if (l.cookie && (Graphics.tier.cookieAtlas ?? 0) > 0 && (Graphics.tier.cookieLights ?? 0) > 0) return false;
    return this.clusterContainer() !== null;
  }

  /** The scene's clustered light container, made on first use; null where the engine can't cluster (WebGL2 without float blending, NullEngine). */
  private clusterContainer(): ClusteredLightContainer | null {
    if (this.cluster || this.clusterless) return this.cluster;
    if (!clustering) return null; // the comparison page's regular-lights run (`_setClustering`)
    // Clustering adds a value passed from the vertex to the fragment stage; a material with cascaded
    // shadows and two-sided lighting then needs 17, past WebGPU's minimum of 16, and its pipeline fails
    // (the pass drew black). Devices at the minimum keep regular lights.
    if (this.scene.getEngine().getCaps().maxVaryingVectors <= MIN_STAGE_VARIABLES) {
      this.clusterless = true;
      return null;
    }
    const container = new ClusteredLightContainer("myco.clustered", [], this.scene);
    if (!container.isSupported) {
      container.dispose();
      this.clusterless = true;
      return null;
    }
    cullClusteredLights(container); // each view lists only the lights reaching into it
    this.cluster = container;
    return container;
  }

  private create(l: Light, clustered: boolean): LightEntry {
    const name = `light:${l.node.name}`;
    if (clustered) {
      // Never in the scene's own list: the container draws it.
      const light =
        l.type === "point" ? new PointLight(name, Vector3.Zero(), this.scene, true) : new SpotLight(name, Vector3.Zero(), new Vector3(0, 0, 1), Math.PI / 6, 2, this.scene, true);
      setShadowEnabled(light, false); // a light with shadows can't cluster
      this.cluster!.addLight(light);
      return { light, type: l.type, clustered };
    }
    // Make room past the cap by giving up a parked light, so the new one stays in materials' first 8.
    if (this.regularCount() >= MAX_KEPT_LIGHTS) disposeLight(this.parked.shift()?.light);
    if (l.type === "area") provideAreaLightTables(this.scene); // the engine's LTC tables, before Babylon fetches its own
    const light =
      l.type === "area"
        ? new MycoAreaLight(name, Vector3.Zero(), 1, 1, this.scene) // ADR 0785 §3: a rectangle, disc or tube
        : l.type === "point"
        ? new PointLight(name, Vector3.Zero(), this.scene)
        : l.type === "spot"
          ? new SpotLight(name, Vector3.Zero(), new Vector3(0, 0, 1), Math.PI / 6, 2, this.scene)
          : l.type === "ambient"
            ? new HemisphericLight(name, new Vector3(0, 1, 0), this.scene)
            : new DirectionalLight(name, new Vector3(0, -1, 0), this.scene);
    return { light, type: l.type, clustered };
  }

  /** Whether `l` is a point or spot light with a shadow map on this tier: what takes a parked light's map (ADR 0700 §4). */
  private castsLocal(l: Light): boolean {
    return parksShadow(l.type) && l.castShadows && !!SHADOW_MAP_SIZE[Graphics.tier.shadows] && !this.virtualLocal;
  }

  /** This frame's spot and point lights cast through virtual shadow maps (ADR 0782 T24): none has a Babylon map. */
  private virtualLocal = false;

  /**
   * A parked light of `l`'s type (clustered or not), renamed for it; null if there's none. One with a shadow map goes to a
   * Light that casts first, and one without to a Light that doesn't (ADR 0700 §4), so neither changes its variant.
   */
  private unpark(l: Light, clustered: boolean, casts = false): LightEntry | null {
    const pool = clustered ? this.clusterParked : this.parked;
    let i = pool.findIndex((e) => e.type === l.type && !!e.shadow === casts);
    if (i < 0) i = pool.findIndex((e) => e.type === l.type);
    if (i < 0) return null;
    const entry = pool.splice(i, 1)[0];
    entry.light.name = `light:${l.node.name}`;
    return entry;
  }

  /** Place `light` at `l`'s node and set its type's shape. */
  private pose(world: World, l: Light, light: BabylonLight, color: Color3): boolean {
    const m = renderSpace(world).matrix(world, l.node.entity);
    const o = l.node.entity * 16;
    if (light instanceof HemisphericLight) {
      light.groundColor.copyFrom(color); // an ambient light: the same from every direction
      light.specular.set(0, 0, 0);
      return true;
    }
    light.specular.copyFrom(color);
    if (light instanceof RectAreaLight) {
      this.poseArea(l, light, m, o);
      return true;
    }
    // Set in place, then handed back so lights that react to a new position or direction (spot) do.
    const shadowLight = light as BabylonLight & IShadowLight;
    // Handed over only when changed (CPU pass 4): fractional numbers passed to a call V8 doesn't inline are boxed, a
    // steady light needs nothing redone, and Babylon's setters mark the light's matrices dirty however equal the values.
    const position = shadowLight.position, px = m[o + 12], py = m[o + 13], pz = m[o + 14];
    // From the matrix itself, not `set(px, py, pz)` (W1-A): a directional light's plain map moves it each frame (`fitShadowArea`).
    if (position.x !== px || position.y !== py || position.z !== pz) shadowLight.position = Vector3.FromArrayToRef(m, o + 12, position);
    if (light instanceof DirectionalLight || light instanceof SpotLight) {
      // +Z, where cameras look too. A node scaled to nothing along it has no direction: the light keeps its last one
      // (a zero direction gave NaN shading and a NaN shadow camera).
      // A square root, not `Math.hypot`: V8 calls hypot of three numbers as a builtin, boxing each.
      const x = m[o + 8], y = m[o + 9], z = m[o + 10], len = Math.sqrt(x * x + y * y + z * z);
      const d = light.direction, dx = x / len, dy = y / len, dz = z / len;
      if (len > 1e-12 && Number.isFinite(len) && (d.x !== dx || d.y !== dy || d.z !== dz)) light.direction = d.set(dx, dy, dz);
    }
    if (light instanceof SpotLight || light instanceof PointLight) shadowDepthRange(light, l.range);
    // Handed over only when changed: a fractional number passed to a setter V8 doesn't inline is boxed each frame.
    if (light instanceof SpotLight) {
      const range = lightRange(l.range);
      if (light.range !== range) light.range = range;
      const angle = (Math.min(Math.max(l.spotAngle, 1), 179) * Math.PI) / 180;
      if (light.angle !== angle) light.angle = angle;
      const inner = angle * (1 - Math.min(Math.max(l.spotSoftness, 0), 1));
      if (light.innerAngle !== inner) light.innerAngle = inner;
      const profile = l.iesProfile ? this.ies.get(l.iesProfile) : null; // null while it loads
      if (light.iesProfileTexture !== profile) {
        light.iesProfileTexture = profile;
        light._markMeshesAsLightDirty(); // the profile is a shader define (Babylon only re-checks it on dirty meshes)
      }
    } else if (light instanceof PointLight) {
      const range = lightRange(l.range);
      if (light.range !== range) light.range = range;
    }
    return true;
  }

  /**
   * ADR 0688: an area light is a `width` × `height` rectangle centred on its node, facing the node's +Z. Babylon's LTC
   * shading lights the side `-(edgeW × edgeH)` faces, so the width edge runs along the node's -X and the height edge
   * along its +Y ((-X) × Y = -Z). Edge lengths are metres, whatever the node's scale; a degenerate axis keeps the last pose.
   */
  private poseArea(l: Light, light: RectAreaLight, m: ArrayLike<number>, o: number): void {
    light.position = light.position.set(m[o + 12], m[o + 13], m[o + 14]);
    // ADR 0785 §3: the shape rides in the light's own uniforms; its edges are the shape's axes (a tube: length, diameter).
    if (light instanceof MycoAreaLight) light.setShape(l.areaShape ?? "rectangle");
    // Square roots, not `Math.hypot`, which boxes three numbers (W1-A).
    const xl = Math.sqrt(m[o] * m[o] + m[o + 1] * m[o + 1] + m[o + 2] * m[o + 2]), yl = Math.sqrt(m[o + 4] * m[o + 4] + m[o + 5] * m[o + 5] + m[o + 6] * m[o + 6]);
    if (!(xl > 1e-12 && yl > 1e-12 && Number.isFinite(xl + yl))) return;
    const w = Math.max(0, l.width) / xl, h = Math.max(0, l.height) / yl;
    const edges = light as unknown as RectEdges;
    edges._width.set(-m[o] * w, -m[o + 1] * w, -m[o + 2] * w);
    edges._height.set(m[o + 4] * h, m[o + 5] * h, m[o + 6] * h);
  }

  /**
   * A directional light's plain shadow map: without a perspective camera, a box `shadowArea` metres wide around the
   * light's node. With one (ADR 0719), as Unity fits its single cascade: around the camera's view out to the tier's
   * `shadowDistance`, at most `shadowArea` wide, snapped to whole texels (`fitDirectionalShadow`). Either way the box
   * reaches `shadowArea` / 2 (at least its own width) toward the light and away from it, so casters outside the view
   * still shadow it. Returns half the box's width.
   */
  private fitShadowArea(light: DirectionalLight, l: Light, camera: BabylonCamera | null, distance: number, mapSize: number): void {
    // Its fit's input and output are kept (W1-A): made each frame, they and their arrays were about 320 B a plain-map sun.
    // The half width is left in `shadowFit.half`: a fractional number handed back from a call V8 doesn't inline is boxed.
    const area = Math.max(1, l.shadowArea);
    const fit = this.shadowFit;
    fit.half = area / 2;
    const center = light.position;
    if (camera && camera.mode === 0) {
      // Camera.PERSPECTIVE_CAMERA
      const eye = camera.globalPosition;
      camera.getDirectionToRef(this.scene.useRightHandedSystem ? FORWARD_RIGHT : FORWARD_LEFT, tmpForward);
      const forward = tmpForward, direction = light.direction, input = this.shadowFitInput;
      const aspect = this.scene.getEngine().getAspectRatio(camera);
      input.eye[0] = eye.x;
      input.eye[1] = eye.y;
      input.eye[2] = eye.z;
      input.forward[0] = forward.x;
      input.forward[1] = forward.y;
      input.forward[2] = forward.z;
      input.fovY = camera.fovMode === 1 ? 2 * Math.atan(Math.tan(camera.fov / 2) / aspect) : camera.fov; // FOVMODE_HORIZONTAL_FIXED
      input.aspect = aspect;
      input.distance = distance;
      input.maxWidth = area;
      input.direction[0] = direction.x;
      input.direction[1] = direction.y;
      input.direction[2] = direction.z;
      input.mapSize = mapSize;
      fitDirectionalShadow(input, fit);
    } else {
      fit.center[0] = center.x;
      fit.center[1] = center.y;
      fit.center[2] = center.z;
    }
    const half = fit.half;
    light.autoUpdateExtends = false;
    light.orthoLeft = light.orthoBottom = -half;
    light.orthoRight = light.orthoTop = half;
    // The shadow camera's box starts behind the centre (casters behind it still shadow); Babylon wants the
    // near plane in front, so the light moves back along its direction by that distance instead. Worked out here and
    // handed to Babylon in an array (W1-A): `set` and `scaleToRef` took fractional numbers, boxed whenever V8 didn't
    // inline them into this frame's large lighting sync.
    const reach = Math.max(half * 2, area / 2);
    const c = fit.center, direction = light.direction;
    c[0] -= direction.x * reach;
    c[1] -= direction.y * reach;
    c[2] -= direction.z * reach;
    light.position = Vector3.FromArrayToRef(c, 0, center);
    light.shadowMinZ = 0;
    light.shadowMaxZ = reach * 2;
  }

  /** Centre and size the skybox for the camera about to draw: its corners stay inside the far plane. */
  fit(camera: TargetCamera): void {
    this.environment.fit(camera);
  }

  /** Whether the Environment's map has loaded and lights the scene, as of the last sync (ADR 0189; `BabylonEnvironment.settled`). */
  settled(): boolean {
    return this.environment.settled();
  }

  /** Whether cascaded shadows are on, and the environment map's state (the lighting diagnostics). */
  state(): { cascades: boolean; cascadedLights: number; environment: string; environmentLoaded: boolean; skybox: boolean } {
    return { cascades: this.cascading, cascadedLights: this.cascadedCount, ...this.environment.state() };
  }

  /**
   * `l` went away: park its Babylon light for the next Light of its type (see `parked`), or dispose of
   * it past the cap. A clustered light always parks in the container: Babylon's `removeLight` hands it
   * back to the scene, which marks every mesh's lights dirty, and the container has no cap.
   */
  release(l: Light): void {
    const e = this.lights.get(l);
    if (!e) return;
    this.lights.delete(l);
    if (e.clustered) {
      e.light.intensity = 0;
      (e.light as PointLight | SpotLight).range = PARKED_RANGE;
      this.clusterParked.push(e);
      return;
    }
    if (this.regularCount() >= MAX_KEPT_LIGHTS) {
      disposeLight(e.light);
      return;
    }
    e.light.intensity = 0;
    // ADR 0700 §4: a point or spot light that cast keeps its map (`shadow`, asked for undrawn by `syncLights`).
    if (!e.shadow) setShadowEnabled(e.light, false);
    this.parked.push(e);
  }

  /**
   * Dispose of what it made: its lights (in use, parked, clustered, the container and the defaults), the
   * environment map and its sky copy, the studio room (unless it's shared), and the skybox. Not a
   * contributed sky environment, which the sky owns. Safe to call twice.
   */
  dispose(): void {
    for (const e of [...this.lights.values(), ...this.parked, ...this.clusterParked]) disposeLight(e.light);
    this.lights.clear();
    this.parked.length = 0;
    this.clusterParked.length = 0;
    this.cluster?.dispose();
    this.cluster = null;
    for (const d of this.defaults) d.dispose();
    this.environment.dispose();
    this.ies.dispose();
    this.cookies.dispose();
    setCookieLights(this.scene, null, this.cookieLights, this.cookieRows, 0);
    setAreaShapes(this.scene, false);
    this.requests = [];
    this.pending.sun = this.pending.skyEnvironment = this.resolved.sun = this.resolved.skyEnvironment = null;
    setCloudShadow(this.scene, null, null, null);
  }
}
