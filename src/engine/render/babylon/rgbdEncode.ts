import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { RGBDTextureTools } from "@babylonjs/core/Misc/rgbdTextureTools.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * Writing a `.env` file encodes each face as RGBD with a post-process Babylon 9.32 always builds as GLSL
 * (`ApplyPostProcess` passes no shader language). On WebGPU that shader never compiles: the GLSL transpiler isn't
 * shipped, and only the WGSL source is loaded. The encode then waits for ever, with "Unable to compile effect …
 * rgbdEncode" in the log after two minutes. This one is built in the engine's own language, and rejects when it can't
 * compile. Imported for its effect by what writes `.env` files; check it on each Babylon upgrade.
 */
RGBDTextureTools.EncodeTextureToRGBD = async (source: InternalTexture, _scene: Scene, outputTextureType = 0): Promise<InternalTexture> => {
  const engine = source.getEngine();
  const wgsl = engine.isWebGPU;
  if (wgsl) await Promise.all([import("@babylonjs/core/ShadersWGSL/postprocess.vertex.js"), import("@babylonjs/core/ShadersWGSL/rgbdEncode.fragment.js")]);
  else await Promise.all([import("@babylonjs/core/Shaders/postprocess.vertex.js"), import("@babylonjs/core/Shaders/rgbdEncode.fragment.js")]);
  const renderer = new EffectRenderer(engine);
  const wrapper = new EffectWrapper({
    engine,
    name: "rgbdEncode",
    vertexShader: "postprocess",
    fragmentShader: "rgbdEncode",
    useShaderStore: true,
    uniformNames: ["scale"],
    samplerNames: ["textureSampler"],
    shaderLanguage: wgsl ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
  });
  try {
    const effect = wrapper.effect;
    await new Promise<void>((resolve, reject) => {
      effect.onErrorObservable.addOnce(() => reject(new Error(`the RGBD encoding shader didn't compile: ${effect.getCompilationError()}`)));
      effect.executeWhenCompiled(() => resolve());
    });
    const target = engine.createRenderTargetTexture(
      { width: source.width, height: source.height },
      { generateDepthBuffer: false, generateMipMaps: false, generateStencilBuffer: false, samplingMode: source.samplingMode, type: outputTextureType, format: source.format },
    );
    renderer.saveStates();
    renderer.setViewport();
    engine.bindFramebuffer(target, 0, undefined, undefined, true);
    renderer.applyEffectWrapper(wrapper);
    effect._bindTexture("textureSampler", source);
    effect.setFloat2("scale", 1, 1);
    renderer.draw();
    renderer.restoreStates();
    engine.unBindFramebuffer(target, true);
    engine.restoreDefaultFramebuffer(true); // unbind only: this runs between frames, with no canvas to draw on
    engine._releaseTexture(source);
    target._swapAndDie(source);
    source.type = outputTextureType;
    source.isReady = true;
    return source;
  } finally {
    wrapper.dispose();
    renderer.dispose();
  }
};
