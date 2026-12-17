/**
 * The lights GI's world lighting reads (ADR 0784 §4, T26): while a scene's GI runs (`giWorldTask.ts`), the lighting rig
 * (`lighting.ts`) hands it each Light it lights this frame, as the Babylon light it made (its colour linear, its
 * intensity in the shader's photometric scale, ADR 0686, its pose in the world), so GI lights with exactly what the
 * materials do. Point, spot and area lights (area lights as a point at their centre, to refine) become rows of GI's light
 * table; the sun its frame's sun. Internal: not public API.
 */
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GI_LIGHT_KIND, type GiLightTable } from "../gi/lights";

/** The sun GI reads: toward the light (unit, world), irradiance (linear RGB, photometric); `on` false without a sun. */
export interface GiSun {
  on: boolean;
  readonly direction: [number, number, number];
  readonly irradiance: [number, number, number];
}

interface SceneLights {
  readonly table: GiLightTable;
  readonly sun: GiSun;
}

const scenes = new WeakMap<Scene, SceneLights>();

/** Where `scene`'s lights go while its GI runs (`giWorldTask.ts`); null when it stops. */
export function setGiLights(scene: Scene, table: GiLightTable | null, sun: GiSun | null): void {
  if (table && sun) scenes.set(scene, { table, sun });
  else scenes.delete(scene);
}

/** The lighting rig's start of the frame's lights: null while no GI runs (the rig hands it nothing). */
export function beginGiLights(scene: Scene): SceneLights | null {
  const s = scenes.get(scene);
  if (!s) return null;
  s.table.begin();
  s.sun.on = false;
  return s;
}

/** The end of the frame's lights. */
export function endGiLights(s: SceneLights | null): void {
  s?.table.end();
}

// The fields of Babylon's lights read here (no imports of the light classes: only their values).
interface LightValues {
  readonly diffuse: { r: number; g: number; b: number };
  readonly intensity: number;
  readonly range?: number;
  readonly position?: { x: number; y: number; z: number };
  readonly direction?: { x: number; y: number; z: number };
  readonly angle?: number;
  readonly innerAngle?: number;
}

/**
 * One light the rig lights this frame: `type` the Light's (`directional`, `point`, `spot`, `area`; others are left
 * out), `light` the Babylon light it made, `shadows` whether it casts, `sun` whether it is the World's sun.
 */
export function addGiLight(s: SceneLights, type: string, light: BabylonLight, shadows: boolean, sun: boolean): void {
  const v = light as unknown as LightValues;
  const k = Math.max(0, v.intensity);
  const r = v.diffuse.r * k, g = v.diffuse.g * k, b = v.diffuse.b * k;
  if (type === "directional") {
    if (!sun || !v.direction) return;
    const d = v.direction, len = Math.hypot(d.x, d.y, d.z) || 1;
    s.sun.on = true;
    s.sun.direction[0] = -d.x / len;
    s.sun.direction[1] = -d.y / len;
    s.sun.direction[2] = -d.z / len;
    s.sun.irradiance[0] = r;
    s.sun.irradiance[1] = g;
    s.sun.irradiance[2] = b;
    return;
  }
  if ((type !== "point" && type !== "spot" && type !== "area") || !v.position) return;
  const range = v.range !== undefined && Number.isFinite(v.range) && v.range < 1e30 ? v.range : 0;
  const p = v.position;
  if (type === "spot" && v.direction && v.angle !== undefined) {
    const d = v.direction, len = Math.hypot(d.x, d.y, d.z) || 1;
    const cosOuter = Math.cos(v.angle / 2);
    const cosInner = v.innerAngle ? Math.cos(v.innerAngle / 2) : cosOuter;
    s.table.add(GI_LIGHT_KIND.SPOT, p.x, p.y, p.z, d.x / len, d.y / len, d.z / len, r, g, b, range, cosOuter, cosInner, shadows);
    return;
  }
  s.table.add(GI_LIGHT_KIND.POINT, p.x, p.y, p.z, 0, -1, 0, r, g, b, range, -1, -1, shadows);
}
