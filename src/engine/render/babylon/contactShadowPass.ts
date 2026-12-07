/**
 * The contact-shadow pass on the Babylon backend (ADR 0688): one full-screen pass per camera whose pass plan has
 * `contactShadows`, after the geometry pass and before the render pass. It marches the geometry pass's view depth
 * toward each of the frame's contact-shadow lights (`render/lights/contactShadowMarch.ts`, KSL compiled to WGSL and
 * GLSL) and writes a full-resolution RGBA8 mask, one channel per light, 1 lit … 0 shadowed. Lit materials read it in
 * the render pass (`contactShadowMaterial.ts`, through `contactShadowMask` in `sceneDepthRegistry.ts`).
 *
 * Its uniforms (the camera's projection and view, the lights in forward view space) are packed each time the pass runs,
 * from the camera and the lights the lighting rig chose this frame; nothing of them is in the graph's layout but the
 * channel count.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphCustomPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/customPostProcessTask.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { CONTACT_SHADOW_FLOATS, CONTACT_SHADOW_SHADER, CONTACT_SHADOW_UNIFORMS, packContactShadowView, type ContactShadowLights } from "../lights/contactShadowMarch";

/** The post-process name `FrameGraphCustomPostProcessTask` looks up ("<name>PixelShader"). */
export const CONTACT_SHADOW_PASS = "mycoContactShadows";

ShaderStore.ShadersStore[`${CONTACT_SHADOW_PASS}PixelShader`] = `varying vec2 vUV;\n${CONTACT_SHADOW_SHADER.text("glsl")}\nvoid main(void) {\n  gl_FragColor = contactShadows(vUV);\n}\n`;
ShaderStore.ShadersStoreWGSL[`${CONTACT_SHADOW_PASS}PixelShader`] =
  `varying vUV: vec2f;\n${CONTACT_SHADOW_SHADER.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = contactShadows(input.vUV);\n}\n`;

/** @internal What one camera's contact-shadow pass reads. */
export interface ContactShadowPassInputs {
  /** The camera's index in the frame (task and texture names). */
  index: number;
  camera: TargetCamera;
  /** The camera's drawing size: the mask's and the depth's. */
  size: { width: number; height: number };
  /** The geometry pass's linear view depth (ADR 0109). */
  depth: FrameGraphTextureHandle;
  /** The frame's contact-shadow lights, read each time the pass runs (null: none). */
  lights: () => ContactShadowLights | null;
}

/** @internal One camera's contact-shadow pass in a frame graph: its task and the mask it writes. */
export interface ContactShadowPass {
  readonly task: FrameGraphCustomPostProcessTask;
  readonly mask: FrameGraphTextureHandle;
}

/** No lights: every channel lit. */
const NO_LIGHTS: ContactShadowLights = { count: 0, data: new Float32Array(0) };

/** @internal Adds one camera's contact-shadow pass to `graph` (ADR 0688); the caller orders it before the render pass. */
export function addContactShadowPass(graph: FrameGraph, scene: Scene, inputs: ContactShadowPassInputs): ContactShadowPass {
  const { index, camera, size } = inputs;
  const task = new FrameGraphCustomPostProcessTask(`contactShadows${index}`, graph, {
    name: CONTACT_SHADOW_PASS,
    fragmentShader: CONTACT_SHADOW_PASS,
    useShaderStore: true,
    shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    uniforms: [...CONTACT_SHADOW_UNIFORMS], // a copy: Babylon adds the vertex stage's "scale" to the list it's given
    samplers: [],
  });
  const values = new Float32Array(CONTACT_SHADOW_FLOATS);
  const view: { view: ArrayLike<number>; projection: ArrayLike<number>; rightHanded: boolean; near: number; far: number; width: number; height: number } = { view: values, projection: values, rightHanded: false, near: 0.1, far: 1000, width: size.width, height: size.height };
  task.onApplyObservable.add((effect: Effect) => {
    view.view = camera.getViewMatrix().m;
    view.projection = camera.getProjectionMatrix().m;
    view.rightHanded = scene.useRightHandedSystem;
    view.near = camera.minZ;
    view.far = camera.maxZ;
    packContactShadowView(view, inputs.lights() ?? NO_LIGHTS, values);
    for (let u = 0; u < CONTACT_SHADOW_UNIFORMS.length; u++) {
      const o = u * 4;
      effect.setFloat4(CONTACT_SHADOW_UNIFORMS[u], values[o], values[o + 1], values[o + 2], values[o + 3]);
    }
  });
  task.sourceTexture = inputs.depth;
  task.targetTexture = graph.textureManager.createRenderTargetTexture(`contactShadowMask${index}`, {
    size,
    sizeIsPercentage: false,
    options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`contactShadowMask${index}`] },
  });
  graph.addTask(task);
  return { task, mask: task.outputTexture };
}
