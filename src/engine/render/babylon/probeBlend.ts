/**
 * Blending between reflection probes (ADR 0110). Babylon's PBR material reflects one cube map; a
 * mesh near the face of its probe's box also samples its neighbour's and mixes the two radiances by
 * the primary's share. The second sample reuses Babylon's own helpers (`computeCubicCoords` and
 * `computeCubicLocalCoords` for box projection, `sampleReflectionTexture` for the roughness LOD), so it
 * matches the first. Diffuse ambient (the spherical harmonics) stays the primary probe's.
 *
 * The plugin goes on the renderer's probe copies of built-in materials only (`probeMaterial` in
 * `BabylonRenderer.ts`); each copy has fixed textures and weight (rounded to `BLEND_STEPS`), so it is a
 * uniform per material, not per mesh.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { BlendBox } from "../probeBoxes";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { SlotContribution } from "../feature/slots";

/** What a probe copy blends towards. */
export interface ProbeBlendState {
  texture: BaseTexture | null;
  /** The primary's share, 0–1. */
  weight: number;
  /** The neighbour's intensity over the primary's (both scale the same sample). */
  intensityRatio: number;
  /** The neighbour's box when it box-projects, else null. */
  box: BlendBox | null;
}

/** The blend, after Babylon computes the primary probe's reflection (the `probeReflection` point, ADR 0222). */
const WGSL = /* wgsl */ `
#if defined(MYCO_PROBE_BLEND) && defined(REFLECTION) && defined(REFLECTIONMAP_3D) && !defined(MYCO_GI)
{
  var mycoCoords: vec3f;
  if (uniforms.mycoBlendBoxSize.w > 0.5) {
    mycoCoords = computeCubicLocalCoords(vec4f(fragmentInputs.vPositionW, 1.0), normalW, scene.vEyePosition.xyz, uniforms.reflectionMatrix, uniforms.mycoBlendBoxSize.xyz, uniforms.mycoBlendBoxPos.xyz);
  } else {
    mycoCoords = computeCubicCoords(vec4f(fragmentInputs.vPositionW, 1.0), normalW, scene.vEyePosition.xyz, uniforms.reflectionMatrix);
  }
#ifdef REFLECTIONMAP_OPPOSITEZ
  mycoCoords.z *= -1.0;
#endif
  let mycoRadiance = sampleReflectionTexture(alphaG, uniforms.vReflectionMicrosurfaceInfos, uniforms.vReflectionInfos, uniforms.vReflectionColor
#if defined(LODINREFLECTIONALPHA) && !defined(REFLECTIONMAP_SKYBOX)
    , NdotVUnclamped
#endif
#ifdef LINEARSPECULARREFLECTION
    , roughness
#endif
    , mycoBlendSampler, mycoBlendSamplerSampler, mycoCoords
#ifndef LODBASEDMICROSFURACE
    , reflectionLowSampler, reflectionLowSamplerSampler, reflectionHighSampler, reflectionHighSamplerSampler
#endif
#ifdef REALTIME_FILTERING
    , uniforms.vReflectionFilteringInfo
#endif
  );
  reflectionOut.environmentRadiance = mix(mycoRadiance * uniforms.mycoBlend.y, reflectionOut.environmentRadiance, uniforms.mycoBlend.x);
}
#endif
`;

const GLSL = /* glsl */ `
#if defined(MYCO_PROBE_BLEND) && defined(REFLECTION) && defined(REFLECTIONMAP_3D) && !defined(MYCO_GI)
{
  vec3 mycoCoords;
  if (mycoBlendBoxSize.w > 0.5) {
    mycoCoords = computeCubicLocalCoords(vec4(vPositionW, 1.0), normalW, vEyePosition.xyz, reflectionMatrix, mycoBlendBoxSize.xyz, mycoBlendBoxPos.xyz);
  } else {
    mycoCoords = computeCubicCoords(vec4(vPositionW, 1.0), normalW, vEyePosition.xyz, reflectionMatrix);
  }
#ifdef REFLECTIONMAP_OPPOSITEZ
  mycoCoords.z *= -1.0;
#endif
  vec4 mycoRadiance = vec4(0.0);
  sampleReflectionTexture(alphaG, vReflectionMicrosurfaceInfos, vReflectionInfos, vReflectionColor
#if defined(LODINREFLECTIONALPHA) && !defined(REFLECTIONMAP_SKYBOX)
    , NdotVUnclamped
#endif
#ifdef LINEARSPECULARREFLECTION
    , roughness
#endif
    , mycoBlendSampler, mycoCoords
#ifndef LODBASEDMICROSFURACE
    , reflectionSamplerLow, reflectionSamplerHigh
#endif
#ifdef REALTIME_FILTERING
    , vReflectionFilteringInfo
#endif
    , mycoRadiance
  );
  reflectionOut.environmentRadiance = mix(mycoRadiance * mycoBlend.y, reflectionOut.environmentRadiance, mycoBlend.x);
}
#endif
`;

class ProbeBlendDefines extends MaterialDefines {
  MYCO_PROBE_BLEND = false;
}

/** @internal The plugin on a probe copy that blends towards a neighbour's cube map. */
export class MycoProbeBlendPlugin extends MycoMaterialPlugin {
  constructor(
    material: PBRMaterial,
    readonly state: ProbeBlendState,
  ) {
    super(material, "MycoProbeBlend", 210, new ProbeBlendDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoProbeBlendPlugin";
  }

  override isReadyForSubMesh(): boolean {
    return !this.state.texture || this.state.texture.isReady();
  }

  override prepareDefines(defines: ProbeBlendDefines): void {
    defines.MYCO_PROBE_BLEND = !!this.state.texture && this.state.weight < 1;
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_PROBE_BLEND ? 1 : 0;
  }

  /** ADR 0735: what `bindForSubMesh` binds, so a draw whose blend hasn't changed keeps its values. */
  override keptValues(put: (value: unknown) => void): void {
    const s = this.state, b = s.box;
    put(s.weight);
    put(s.intensityRatio);
    put(s.texture);
    put(b);
    if (b) {
      put(b.size.x), put(b.size.y), put(b.size.z);
      put(b.center.x), put(b.center.y), put(b.center.z);
    }
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.state;
    ubo.updateFloat4("mycoBlend", s.weight, s.intensityRatio, 0, 0);
    const b = s.box;
    ubo.updateFloat4("mycoBlendBoxSize", b?.size.x ?? 0, b?.size.y ?? 0, b?.size.z ?? 0, b ? 1 : 0);
    ubo.updateFloat4("mycoBlendBoxPos", b?.center.x ?? 0, b?.center.y ?? 0, b?.center.z ?? 0, 0);
    if (s.texture) ubo.setTexture("mycoBlendSampler", s.texture);
  }

  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      uniforms: [
        { name: "mycoBlend", type: "vec4f" },
        { name: "mycoBlendBoxSize", type: "vec4f" },
        { name: "mycoBlendBoxPos", type: "vec4f" },
      ],
      textures: [{ name: "mycoBlendSampler", dim: "cube" }],
      slots: [
        { slot: "fragment.definitions", wgsl: "#ifdef MYCO_PROBE_BLEND\nvar mycoBlendSamplerSampler: sampler;\nvar mycoBlendSampler: texture_cube<f32>;\n#endif\n", glsl: "#ifdef MYCO_PROBE_BLEND\nuniform samplerCube mycoBlendSampler;\n#endif\n" },
        { slot: "probeReflection", wgsl: WGSL, glsl: GLSL, reads: ["normal_w", "roughness", "pos_w", "env_radiance"] },
      ],
    };
  }
}
