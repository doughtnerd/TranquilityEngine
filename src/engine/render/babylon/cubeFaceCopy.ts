/**
 * Copies one face of a cube render target into the matching face of another (ADR 0711's cached point shadows): a
 * full-screen draw into the face that is bound, which reads the source cube along each pixel's direction.
 *
 * A pixel's direction comes from the face's own view-projection, the one its contents were drawn with (`invViewProj`,
 * inverted): the line through the pixel's clip position at two depths. A cube face drawn with a view-projection holds,
 * at each pixel, what the cube returns along that pixel's direction (shadow maps are read that way), so the copy needs
 * no table of face orientations and no backend's Y convention: both cubes are written and read the same way. The
 * position the default full-screen vertex stage passes (`vUV`, from its quad before any backend flip) is the pixel's
 * clip position.
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";

const NAME = "mycoCubeFaceCopy";

ShaderStore.ShadersStore[`${NAME}PixelShader`] = `precision highp float;
varying vec2 vUV;
uniform mat4 invViewProj;
uniform samplerCube cubeSource;
void main(void) {
  vec2 clip = vUV * 2.0 - 1.0;
  vec4 a = invViewProj * vec4(clip, 0.0, 1.0);
  vec4 b = invViewProj * vec4(clip, 1.0, 1.0);
  gl_FragColor = textureCube(cubeSource, b.xyz / b.w - a.xyz / a.w);
}
`;

ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`] = `varying vUV: vec2f;
uniform invViewProj: mat4x4f;
var cubeSourceSampler: sampler;
var cubeSource: texture_cube<f32>;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let clip = input.vUV * 2.0 - 1.0;
  let a = uniforms.invViewProj * vec4f(clip, 0.0, 1.0);
  let b = uniforms.invViewProj * vec4f(clip, 1.0, 1.0);
  fragmentOutputs.color = textureSampleLevel(cubeSource, cubeSourceSampler, b.xyz / b.w - a.xyz / a.w, 0.0);
}
`;

/** A cube face copier for one engine. */
export class CubeFaceCopy {
  private readonly renderer: EffectRenderer;
  private readonly wrapper: EffectWrapper;
  private source: BaseTexture | null = null;
  private invViewProj: Matrix | null = null;

  constructor(private readonly engine: AbstractEngine) {
    this.renderer = new EffectRenderer(engine);
    this.wrapper = new EffectWrapper({
      engine,
      name: NAME,
      fragmentShader: NAME,
      useShaderStore: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: ["invViewProj"],
      samplers: ["cubeSource"],
    });
    this.wrapper.onApplyObservable.add(() => {
      const effect = this.wrapper.drawWrapper.effect!;
      effect.setMatrix("invViewProj", this.invViewProj!);
      effect.setTexture("cubeSource", this.source);
    });
  }

  isReady(): boolean {
    return this.wrapper.isReady();
  }

  /**
   * Draws `source` into the face that is bound, as seen through the face whose inverted view-projection is
   * `invViewProj`. Leaves depth testing and writing off and blending off; the caller restores what it needs.
   */
  draw(source: BaseTexture, invViewProj: Matrix): void {
    this.source = source;
    this.invViewProj = invViewProj;
    this.renderer.applyEffectWrapper(this.wrapper);
    this.renderer.draw();
    this.source = null;
  }

  dispose(): void {
    this.wrapper.dispose();
    this.renderer.dispose();
  }
}
