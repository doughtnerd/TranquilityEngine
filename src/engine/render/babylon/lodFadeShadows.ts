/**
 * The LOD crossfade in shadow maps (ADR 0542 §4; M1 wave 3): during a fade the casters pass draws both levels' fade
 * drawables (`meshes.ts`), and a shadow map discards each one's share of texels with the same 4×4 Bayer rank and value
 * as the main pass (`lodFade.ts`), so the two cover each shadow texel once and the shadow fades instead of switching
 * at the fade's midpoint. Filtering (PCF, PCSS) blurs the dither into a blend, as TAA does on screen.
 *
 * - **The plain path** (Babylon's `shadowMap` effect, most materials): `fadeShadows` gives a generator a variant of that
 *   effect, `mycoShadowMap`, made once per language from Babylon's own text with the fade's code added under
 *   `#ifdef MYCO_LOD_FADE`, through the generator's `customShaderOptions`. Per submesh, the generator's
 *   `_isReadyCustomDefines` hook sets the define, and the `mycoLodFade` attribute it reads, only for instanced draws of
 *   fade-batch sources, so every other caster compiles what it did before (the variant is Babylon's text where the
 *   define is off).
 * - **Materials that draw their own shadow depth** (`shadowDepthWrapper`: shader graphs, terrain) compile their base
 *   material's effect, which carries the fade plugin itself (`addLodFade`); this hook leaves them alone.
 * - **Cached cascades** (ADR 0741) draw fading casters as movers (`meshBatches.ts` `settle`, `cascadeCache.ts`), since
 *   their values change every frame.
 *
 * Unreal's dithered LOD transition runs in its shadow depth passes the same way (docs, ideas only). Godot doesn't dither
 * there: its depth and shadow passes drop a fading instance below `opaque_prepass_threshold`
 * (`servers/rendering/renderer_rd/shaders/forward_clustered/scene_forward_clustered.glsl:1430-1436`, master 2026-12-16).
 *
 * Relies on Babylon internals (the generator's `_isReadyCustomDefines`, the `shadowMap` shader text): re-check on each
 * Babylon upgrade; the text's markers are checked and a change throws. Not public API (ADR 0010).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import type { ICustomShaderOptions } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { fadesIn, LOD_FADE_ATTRIBUTE, LOD_FADE_DEFINE, lodFadeCode } from "./lodFade";

/** The shadow map variant's shader name (`<name>VertexShader`, `<name>PixelShader` in each language's store). */
export const FADE_SHADOW_SHADER = "mycoShadowMap";
/** Babylon's shadow map effect. */
const BABYLON_SHADOW_SHADER = "shadowMap";

const VERTEX_DEFINITIONS = "#define CUSTOM_VERTEX_DEFINITIONS\n";
const FRAGMENT_DEFINITIONS = "#define CUSTOM_FRAGMENT_DEFINITIONS\n";
/** The first line of the fragment's `main` in both languages (the clip planes' discard). */
const FRAGMENT_MAIN_FIRST = "\n#include<clipPlaneFragment>\n";

/** `text` with `insert` put before (or after) its one `marker`; throws when Babylon's text no longer has it once. */
function around(text: string, marker: string, insert: string, after: boolean, what: string): string {
  const at = text.indexOf(marker);
  if (at < 0 || text.indexOf(marker, at + 1) >= 0) throw new Error(`[myco] LOD fade shadows: Babylon's ${what} changed (${JSON.stringify(marker.trim())}); see lodFadeShadows.ts`);
  const cut = after ? at + marker.length : at;
  return text.slice(0, cut) + insert + text.slice(cut);
}

/** The languages whose variant is in the store. */
const derived = new Set<ShaderLanguage>();

/**
 * Put the variant of `language` in its store from Babylon's `shadowMap` text, once that text has loaded (a generator
 * loads it before its first `isReady`). Each insertion is whole lines ending in a newline. False until it can.
 */
function derive(language: ShaderLanguage): boolean {
  if (derived.has(language)) return true;
  const store = ShaderStore.GetShadersStore(language);
  const vertex = store[`${BABYLON_SHADOW_SHADER}VertexShader`], pixel = store[`${BABYLON_SHADOW_SHADER}PixelShader`];
  if (!vertex || !pixel) return false;
  const code = lodFadeCode(language);
  // The vertex: the attribute and varying with the definitions; the value passed on as `main`'s last statement.
  let v = around(vertex, VERTEX_DEFINITIONS, `${code.vertexDefinitions.trim()}\n`, false, "shadow map vertex shader");
  const end = v.lastIndexOf("}");
  if (end < 0 || v.slice(end + 1).trim() !== "") throw new Error("[myco] LOD fade shadows: Babylon's shadow map vertex shader no longer ends its main last; see lodFadeShadows.ts");
  v = `${v.slice(0, end)}${code.vertexEnd.trim()}\n}`;
  // The fragment: the varying and the Bayer rank with the definitions; the discard first in `main`.
  let f = around(pixel, FRAGMENT_DEFINITIONS, `${code.fragmentDefinitions.trim()}\n`, false, "shadow map fragment shader");
  f = around(f, FRAGMENT_MAIN_FIRST, `${code.fragmentBegin.trim()}\n`, true, "shadow map fragment shader");
  store[`${FADE_SHADOW_SHADER}VertexShader`] = v;
  store[`${FADE_SHADOW_SHADER}PixelShader`] = f;
  derived.add(language);
  return true;
}

/** Babylon 9.32's per-submesh define hook (the cascaded generator adds its depth clamp there). */
interface DefinesHook {
  _isReadyCustomDefines(defines: string[], subMesh: SubMesh, useInstances: boolean): void;
}

const FADING: string[] = [LOD_FADE_ATTRIBUTE];
const STEADY: string[] = [];
const hooked = new WeakSet<ShadowGenerator>();

/**
 * Let `generator` draw fading casters dithered (once; any generator: cascades, a directional or spot map, a point light's
 * cube). Its effects come from `mycoShadowMap`, which is Babylon's `shadowMap` for every caster that isn't fading.
 */
export function fadeShadows(generator: ShadowGenerator): void {
  if (hooked.has(generator)) return;
  hooked.add(generator);
  const options: ICustomShaderOptions = { shaderName: BABYLON_SHADOW_SHADER, attributes: STEADY, uniforms: [], samplers: [], defines: [] };
  const g = generator as unknown as DefinesHook;
  const own = g._isReadyCustomDefines;
  g._isReadyCustomDefines = (defines, subMesh, useInstances) => {
    own.call(generator, defines, subMesh, useInstances);
    const variant = derive(generator.shaderLanguage);
    options.shaderName = variant ? FADE_SHADOW_SHADER : BABYLON_SHADOW_SHADER;
    // Instanced draws of fade-batch sources read a value per instance; a material with its own depth effect fades there.
    const fading = variant && useInstances && fadesIn(subMesh.getMesh()) && !subMesh.getMaterial()?.shadowDepthWrapper;
    if (fading) defines.push(LOD_FADE_DEFINE);
    options.attributes = fading ? FADING : STEADY;
  };
  generator.customShaderOptions = options;
}
