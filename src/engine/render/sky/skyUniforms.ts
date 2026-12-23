/**
 * Packs a sky's settings, time and the World's fog into the sky shader's vec4 uniforms (ADR 0112;
 * `SKY_UNIFORMS` in `skySource.ts` lists each one). No Babylon types, so it's tested headless.
 */
import type { ShaderLevel, VolumetricCloudQuality } from "../../core/graphics";
import { hexToLinear, skyUnitScale, type SkySettings } from "../../sky/skyFormat";
import { atmosphereMedium, bodyDirections, cloudLight, moonPhase, skyLight, smoothstep, starRotation, sunElevation, sunRadiance, sunTint } from "../../sky/skyMath";
import { SKY_UNIFORMS, type SkyUniform } from "./skySource";

/**
 * Per shader level (the quality tier's `shaderLevel`, ADR 0050): steps along each view ray and each
 * light ray of the atmosphere, cloud noise octaves, and the largest bake face. Bakes always use the
 * full step counts (they're small and rare); only their size follows the tier.
 */
export const SKY_QUALITY: Record<ShaderLevel, { viewSteps: number; lightSteps: number; cloudOctaves: number; maxBakeSize: number }> = {
  low: { viewSteps: 6, lightSteps: 3, cloudOctaves: 3, maxBakeSize: 64 },
  medium: { viewSteps: 8, lightSteps: 4, cloudOctaves: 4, maxBakeSize: 128 },
  high: { viewSteps: 12, lightSteps: 6, cloudOctaves: 5, maxBakeSize: 512 },
};


export interface SkyFrame {
  settings: SkySettings;
  /** Time of day in hours. */
  time: number;
  /** Seconds of animation (clouds drift, stars twinkle). */
  seconds: number;
  /** Degrees added to the sky's north offset (the Environment's `rotation`). */
  rotation: number;
  /** Multiplies the drawn sky (the Environment's `skyboxIntensity`); 1 when baking. */
  intensity: number;
  /**
   * The World's fog: its linear colour and how much it covers the whole sky (ADR 0071); null without one. `lit`: the
   * colour is already lit, in nits (a lit Fog, ADR 0701), so a physical sky doesn't scale it again.
   */
  fog: {
    color: readonly number[];
    amount: number;
    lit?: boolean;
    /**
     * ADR 0729: the Fog's height fog seen from the eye, when on: its density at the eye's height (per metre) and its
     * falloff. The sky is then fogged by the height fog's optical depth along each direction (thick at the horizon,
     * thin overhead, as Unreal's height fog fogs the sky), `amount` at most; without it `amount` covers the whole sky.
     */
    height?: { density: number; falloff: number } | null;
  } | null;
  /** Baking a cube face: no discs or stars. */
  baking: boolean;
  moonTexture: boolean;
  milkyWayTexture: boolean;
  /** The quality tier's shader level (default high). */
  level?: ShaderLevel;
  /** The tier's volumetric cloud quality (ADR 0689; default off): off draws volumetric layers flat. */
  cloudQuality?: VolumetricCloudQuality;
  /**
   * Volumetric clouds this frame (ADR 0689), or null when none draw: `rows`, the rotation-only view-projection the
   * march target was drawn with (four row vec4s; unused by the bake, which marches inline).
   */
  clouds?: { rows: ArrayLike<number> | null } | null;
  /** ADR 0725: the radiance of the sky's upper hemisphere from its last bake, in the sky's units; null before one. */
  skyAmbient?: readonly number[] | null;
}

/** The uniforms in `SKY_UNIFORMS` order, four floats each. Reuses `out` when given. */
export function packSkyUniforms(f: SkyFrame, out = new Float32Array(SKY_UNIFORMS.length * 4)): Float32Array {
  const s = f.settings;
  // The Environment's rotation turns the whole sky, sun and moon included.
  const sky: SkySettings = f.rotation ? { ...s, sun: { ...s.sun, northOffset: s.sun.northOffset + f.rotation } } : s;
  const { sun, moon } = bodyDirections(sky, f.time);
  const sunEl = sunElevation(sun);
  const day = smoothstep(-6, 10, sunEl);
  const set = (name: SkyUniform, x: number, y = 0, z = 0, w = 0) => {
    const o = SKY_UNIFORMS.indexOf(name) * 4;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = w;
  };
  const set3 = (name: SkyUniform, c: readonly number[], w = 0) => set(name, c[0], c[1], c[2], w);
  const atmosphere = s.mode === "atmosphere";

  set("sunDir", sun[0], sun[1], sun[2], atmosphere ? 0 : 1);
  set("moonDir", moon[0], moon[1], moon[2], f.baking ? 1 : 0);

  const disc = hexToLinear(s.sunDisc.color);
  const through = sunTint(s, sunEl);
  const tint = disc.map((c, i) => c * through[i]!);
  const rad = (deg: number) => Math.cos((Math.max(deg, 0.01) * Math.PI) / 360);
  set("sunDisc", rad(s.sunDisc.size), s.sunDisc.glow, s.sunDisc.enabled ? s.sunDisc.intensity : 0);
  set3("sunTint", tint, sunRadiance(s));
  set("moonDisc", rad(s.moon.size), s.moon.glow, s.moon.enabled ? s.moon.intensity : 0, f.moonTexture ? 1 : 0);
  set3("moonTint", hexToLinear(s.moon.color), 0.03);
  set("atmos", s.atmosphere.rayleigh, s.atmosphere.mie, s.atmosphere.mieAnisotropy, 1000);
  // ADR 0727: multiple scattering (from the table `sky/atmosphereLut.ts` makes) and the ozone layer, physical units only.
  const air = atmosphereMedium(s);
  set("atmosPhys", atmosphere ? air.multipleScattering : 0, atmosphere ? air.ozone : 0);

  // ADR 0705: the ground below the horizon is a Lambertian surface of the ground colour (its albedo), lit like the
  // scene: the sky's driven light on a level surface (in the atmosphere's units, before `skyOut`) plus the sky's light
  // from above, which the shader adds (the atmosphere's zenith × the albedo in `groundAlb`).
  const ground = hexToLinear(s.atmosphere.groundColor);
  const light = skyLight(sky, f.time);
  const onGround = (light.intensity / skyUnitScale(s) / 2 ** s.exposure) * Math.max(light.direction[1]!, 0) / Math.PI;
  set3("groundCol", ground.map((c, i) => c * light.color[i]! * onGround));
  set3("groundAlb", ground);
  set3("zenithCol", hexToLinear(s.gradient.zenith), s.gradient.sharpness);
  set3("horizonCol", hexToLinear(s.gradient.horizon));
  set3("groundGrad", hexToLinear(s.gradient.ground));

  // Clouds: the light on them follows the sky's light; at night they take a faint blue ambient.
  const { lit, ambient } = cloudLight(sky, f.time, f.skyAmbient);
  set3("cloudLit", lit);
  set3("cloudAmb", ambient);
  const marching = (f.cloudQuality ?? "off") !== "off";
  const layers: [SkyUniform, SkyUniform, SkyUniform][] = [
    ["cloudA", "cloudADrift", "cloudACol"],
    ["cloudB", "cloudBDrift", "cloudBCol"],
  ];
  for (let i = 0; i < layers.length; i++) {
    const [shape, drift, col] = layers[i];
    const c = s.clouds[i];
    if (!c || !c.enabled) {
      set(shape, 0);
      set(drift, 0, 0, 0);
      set(col, 0);
      continue;
    }
    const wind = ((c.direction + sky.sun.northOffset) * Math.PI) / 180;
    const travel = (c.speed * f.seconds) / 60;
    set(shape, c.coverage, c.density, 1.2 / Math.max(c.scale, 0.05), 0.08 + 0.04 * c.altitude);
    // w: a volumetric layer the clouds' march draws (ADR 0689), drawn flat only where it doesn't reach.
    set(drift, -Math.sin(wind) * travel + i * 37.3, Math.cos(wind) * travel + i * 11.7, 1, marching && c.type === "volumetric" ? 1 : 0);
    set3(col, hexToLinear(c.color));
  }

  const st = s.stars;
  set("stars", 1 - 0.06 * st.density, st.enabled ? st.brightness : 0, st.twinkle, f.seconds % 10000);
  set("milky", st.milkyWayIntensity, st.enabled && f.milkyWayTexture ? 1 : 0);
  const r = starRotation(sky, f.time);
  set("starRot0", r[0], r[1], r[2]);
  set("starRot1", r[3], r[4], r[5]);
  set("starRot2", r[6], r[7], r[8]);

  // The World's Fog colour is as authored; the asset's own horizon colour dims with daylight.
  const fogColor = f.fog ? f.fog.color : hexToLinear(s.horizon.color).map((c) => c * Math.max(day, 0.03));
  // ADR 0686: with physical units the horizon blends to the fog colour at the sky's scale (a colour lit like the sky).
  const units = skyUnitScale(s);
  const fogScale = f.fog?.lit ? 1 : units;
  set("fogCol", fogColor[0]! * fogScale, fogColor[1]! * fogScale, fogColor[2]! * fogScale, s.horizon.fogBlend);
  const hf = f.fog?.height;
  set("fogShape", Math.sin((Math.max(0.5, s.horizon.height) * Math.PI) / 180), f.fog ? Math.min(1, Math.max(0, f.fog.amount)) : 0, hf ? Math.max(0, hf.density) : 0, hf ? Math.max(1e-4, hf.falloff) : 1);
  // ADR 0779 M1 wave 3: the sky's height fog starts at the eye; the drawn sky moves it to the drawing camera's volumetric grid's end.
  set("fogStart", 0);

  const moonLit = s.moon.enabled ? 0.5 * (1 - Math.cos(2 * Math.PI * moonPhase(s))) : 0;
  const night = (1 - day) * (1 + 2 * moonLit);
  set("nightCol", 0.004 * night, 0.006 * night, 0.012 * night);
  const q = SKY_QUALITY[f.baking ? "high" : (f.level ?? "high")];
  set("quality", q.viewSteps, q.lightSteps, q.cloudOctaves);
  set("skyOut", 2 ** s.exposure * units * (f.baking ? 1 : f.intensity)); // ADR 0686: nits with physical units
  const rows = f.clouds?.rows;
  for (let r = 0; r < 4; r++) {
    const name = `cloudVP${r}` as SkyUniform;
    if (rows) set(name, rows[r * 4]!, rows[r * 4 + 1]!, rows[r * 4 + 2]!, rows[r * 4 + 3]!);
    else set(name, 0);
  }
  set("cloudVol", marching && f.clouds ? 1 : 0);
  // ADR 0821 gap 38: the march covers a part of its targets (rows 16 to 19: shares, then the farthest read); the whole of them without.
  if (rows && rows.length >= 20) set("cloudView", rows[16]!, rows[17]!, rows[18]!, rows[19]!);
  else set("cloudView", 1, 1, 1, 1);
  return out;
}
