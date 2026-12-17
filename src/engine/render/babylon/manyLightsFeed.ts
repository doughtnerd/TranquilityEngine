/**
 * The many-lights feed (ADR 0783 §2, T18): which of a scene's Lights the many-lights pass holds, and their descriptions
 * for its light table (`render/manyLights/`'s `ManyLightDescription`), refilled each frame by the lighting rig
 * (`lighting.ts`, the only writer) and read by the pass's task (`manyLightsTask.ts`). Not public API (ADR 0010).
 *
 * **When the pass runs at all** (`manyLightsRunning`): the tier's `manyLights` is on, the engine is WebGPU with compute
 * shaders and the tier anti-aliases with `taa` (`manyLightsLevel`, §1, §6; each camera's own eligibility is the task's).
 * While it runs, the rig puts every point and spot Light the clustered container can hold in it and feeds each lit one
 * here; once a camera's draws read the pass (`anyManyLightsView`), shadow-casting and contact-shadowed ones too (their
 * shadows are traced, so they take no shadow map). The clustered container still lights what the pass doesn't: blended
 * draws, cameras without the pass, and materials with lobes it can't shade (those multiply it by the pass's shadow
 * ratio, `manyLightsMaterial.ts`).
 *
 * **It holds** points and spots of every layer without an IES profile, and (T23) the rig's lit area lights of every
 * shape (`feedsLight`): IES spots stay forward lights. **Cookies** (ADR 0785 §2.4, T20): a point or spot Light with a
 * cookie is a scene light, not a clustered one (the container can't carry a cookie), and is fed all the same; opaque
 * draws with the pass compile its forward copy out (`setManyLightsFed`, `manyLightsMaterial.ts`), blended draws keep it.
 * The rig gives each fed cookie light its atlas rectangle and node axes (`setCookie`) after its cookie selection.
 *
 * **Per frame** nothing is allocated once the feed has seen the most lights: one description object a slot, rewritten in
 * place (the table compares rows and uploads only what changed).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { RectAreaLight } from "@babylonjs/core/Lights/rectAreaLight.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { QualityTier } from "../../core/graphics";
import type { Light } from "../components";
import type { AreaShape } from "../lights/areaShapes";
import type { CookieRect } from "../lights/cookies";
import type { ManyLightDescription } from "../manyLights/index";
import { manyLightsLevel, type ManyLightsLevel } from "../lights/manyLightRules";
import type { StaticLight } from "../staticContent";

/** A description the feed rewrites in place. */
interface FedLight {
  type: "point" | "spot" | "area";
  readonly position: number[];
  readonly direction: number[];
  readonly axisX: number[];
  readonly axisY: number[];
  areaShape: AreaShape;
  width: number;
  height: number;
  range: number;
  readonly color: number[];
  spotAngle: number;
  spotSoftness: number;
  readonly iesRow: number;
  castShadows: boolean;
  sourceRadius: number;
  shadowSoftness: number;
  virtualMap: number;
  /** ADR 0785 T20: its cookie's atlas rectangle this frame (`setCookie`), or null. */
  cookie: CookieRect | null;
}


/** The scene-wide part of `manyLightsLevel`: the tier's quality where the engine and the tier allow the pass, else null. */
export function manyLightsRunning(engine: AbstractEngine, tier: Pick<QualityTier, "manyLights" | "antialias">): ManyLightsLevel | null {
  const webgpu = engine.isWebGPU && engine.getCaps().supportComputeShaders && !!(engine as unknown as { _device?: unknown })._device;
  return manyLightsLevel({ quality: tier.manyLights, antialias: tier.antialias, webgpu, eligibleCamera: true });
}

/**
 * Whether the pass can hold `l`: a point or spot Light without IES profile, or an area Light of any shape (T23; the rig
 * feeds area lights only while every lit one can be fed, `lighting.ts`). A cookie doesn't keep it out (ADR 0785 T20).
 */
export function feedsLight(l: Pick<Light, "type" | "iesProfile">): boolean {
  if (l.type !== "point" && l.type !== "spot" && l.type !== "area") return false;
  return !(l.type === "spot" && l.iesProfile);
}

/** A Babylon area light's edge vectors (private in Babylon; the rig poses them, `lighting.ts`'s `poseArea`). */
interface AreaEdges {
  readonly _width: Vector3;
  readonly _height: Vector3;
}

/** One scene's fed lights this frame: the first `count` of `lights`. */
export class ManyLightsFeed {
  private readonly slots: FedLight[] = [];
  /** The descriptions (`ManyLightsLights.setLights` reads the first `count`). */
  readonly lights: readonly ManyLightDescription[] = this.slots;
  count = 0;
  /** Bumped by every `begin`: the task skips a frame the rig didn't feed. */
  frame = 0;
  /** Area lights among this frame's (the task fetches the LTC tables for the first). */
  areas = 0;
  /** Each fed light's Babylon light `uniqueId` (the virtual shadow maps' light id, ADR 0783 T22). */
  readonly ids: number[] = [];

  /**
   * ADR 0783 T22: fed light `i`'s first row in the virtual shadow maps' map table this frame (−1: none); true when it
   * changed (the task then hands the table the lights again).
   */
  setVirtualMap(i: number, row: number): boolean {
    const s = this.slots[i]!;
    if (s.virtualMap === row) return false;
    s.virtualMap = row;
    return true;
  }

  /**
   * ADR 0785 T20: fed light `i`'s cookie this frame, its rectangle in the scene's cookie atlas and its node's unit X, Y
   * and Z axes (the forward row's pose, `writeCookieRow`). A point light's Z becomes its direction (a spot's is its own).
   */
  setCookie(i: number, rect: CookieRect, right: ArrayLike<number>, up: ArrayLike<number>, forward: ArrayLike<number>): void {
    const s = this.slots[i]!;
    s.cookie = rect;
    if (s.type === "area") return; // its axes are its edges'
    for (let k = 0; k < 3; k++) {
      s.axisX[k] = right[k]!;
      s.axisY[k] = up[k]!;
      if (s.type === "point") s.direction[k] = forward[k]!;
    }
  }

  /** Start this frame's list. */
  begin(): void {
    this.count = 0;
    this.areas = 0;
    this.frame++;
  }

  /**
   * ADR 0786 §2.4 (T14): feed a streamed cell's static light (`render/staticContent.ts`), which has no Light or Babylon
   * light: placed at `(x, y, z)` in render space, its colour already linear times intensity. It casts nothing and has no
   * Babylon light id (`ids` −1). The rig feeds these after its Lights, so their slots follow every Light's.
   */
  addStatic(light: StaticLight, x: number, y: number, z: number): void {
    const s = this.slot();
    this.ids[this.count] = -1;
    this.count++;
    s.type = light.type;
    s.cookie = null;
    s.position[0] = x;
    s.position[1] = y;
    s.position[2] = z;
    for (let k = 0; k < 3; k++) {
      s.direction[k] = light.direction[k]!;
      s.color[k] = light.color[k]!;
    }
    s.range = light.range;
    s.spotAngle = light.spotAngle;
    s.spotSoftness = light.spotSoftness;
    s.castShadows = false;
    s.sourceRadius = light.sourceRadius;
    s.shadowSoftness = 0;
  }

  /** The next slot's description, made the first time the feed holds that many. */
  private slot(): FedLight {
    let s = this.slots[this.count];
    if (!s) {
      s = { type: "point", position: [0, 0, 0], direction: [0, 0, 1], axisX: [1, 0, 0], axisY: [0, 1, 0], areaShape: "rectangle", width: 0, height: 0, range: 0, color: [0, 0, 0], spotAngle: 60, spotSoftness: 0, iesRow: -1, castShadows: false, sourceRadius: 0, shadowSoftness: 0, virtualMap: -1, cookie: null };
      this.slots.push(s);
    }
    return s;
  }

  /**
   * Feed `l`, lit by the Babylon `light` the rig posed (its position, direction, linear colour and intensity this frame).
   * `castShadows`: whether its samples trace (the Light casts and the tier has shadows).
   */
  add(l: Light, light: PointLight | SpotLight | RectAreaLight, castShadows: boolean): void {
    const s = this.slot();
    this.ids[this.count] = light.uniqueId;
    this.count++;
    s.type = l.type === "spot" ? "spot" : l.type === "area" ? "area" : "point";
    s.cookie = null; // until the rig's cookie selection sets it (`setCookie`)
    const p = light.position;
    s.position[0] = p.x;
    s.position[1] = p.y;
    s.position[2] = p.z;
    if (s.type === "area") {
      this.areas++;
      // The rig's pose (`poseArea`): the width edge runs along the node's −X, the height edge along +Y, and Babylon lights
      // the side −(edgeW × edgeH), the node's +Z. The table's axes are the node's +X and +Y, emitting along X × Y = +Z.
      const e = light as unknown as AreaEdges;
      const w = e._width, h = e._height;
      s.width = Math.sqrt(w.x * w.x + w.y * w.y + w.z * w.z);
      s.height = Math.sqrt(h.x * h.x + h.y * h.y + h.z * h.z);
      const iw = s.width > 0 ? 1 / s.width : 0, ih = s.height > 0 ? 1 / s.height : 0;
      s.axisX[0] = -w.x * iw;
      s.axisX[1] = -w.y * iw;
      s.axisX[2] = -w.z * iw;
      s.axisY[0] = h.x * ih;
      s.axisY[1] = h.y * ih;
      s.axisY[2] = h.z * ih;
      s.direction[0] = s.axisX[1]! * s.axisY[2]! - s.axisX[2]! * s.axisY[1]!;
      s.direction[1] = s.axisX[2]! * s.axisY[0]! - s.axisX[0]! * s.axisY[2]!;
      s.direction[2] = s.axisX[0]! * s.axisY[1]! - s.axisX[1]! * s.axisY[0]!;
      s.areaShape = l.areaShape ?? "rectangle";
    }
    if (s.type === "spot") {
      const d = (light as SpotLight).direction;
      const len = Math.hypot(d.x, d.y, d.z) || 1;
      s.direction[0] = d.x / len;
      s.direction[1] = d.y / len;
      s.direction[2] = d.z / len;
    }
    // Babylon's area lights reach as far as their LTC integral does (no range falloff): no limit in the grid either.
    s.range = s.type !== "area" && l.range > 0 ? l.range : 0;
    const c = light.diffuse;
    const k = light.getScaledIntensity(); // the photometric scale too, as Babylon uploads `vLightDiffuse`
    s.color[0] = c.r * k;
    s.color[1] = c.g * k;
    s.color[2] = c.b * k;
    s.spotAngle = l.spotAngle;
    s.spotSoftness = l.spotSoftness;
    s.castShadows = castShadows;
    s.sourceRadius = Math.max(0, l.sourceRadius);
    s.shadowSoftness = Math.max(0, l.shadowSoftness);
  }
}

const feeds = new WeakMap<Scene, ManyLightsFeed>();

/** `scene`'s feed (made on first use). */
export function manyLightsFeed(scene: Scene): ManyLightsFeed {
  let f = feeds.get(scene);
  if (!f) feeds.set(scene, (f = new ManyLightsFeed()));
  return f;
}
