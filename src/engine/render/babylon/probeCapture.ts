/**
 * A reflection probe's two cube maps (ADR 0054): the one its faces are drawn into, and the one materials sample.
 * Meshes inside the probe's box reflect it while they are drawn into it, so one cube can't be both: WebGPU refuses the
 * frame's whole submit ("includes writable usage and another usage in the same synchronization scope"), WebGL2 the
 * draws. Each capture is drawn into a cube of its own, then copied, mipmapped, into the sampled one.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CubeMapToSphericalPolynomialTools } from "@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial.js";
import { ReflectionProbe as BabylonReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe.js";
import type { Scene } from "@babylonjs/core/scene.js";
import "./prefilterGuard";

/** Samples per texel when a bake is prefiltered (the sky bakes with as many, at lower resolutions and more often). */
const PREFILTER_QUALITY = 1024;

const COPY = "mycoProbeCopy";

ShaderStore.ShadersStore[`${COPY}VertexShader`] = /* glsl */ `
attribute vec2 position;
uniform vec3 up;
uniform vec3 right;
uniform vec3 front;
uniform float flip;
varying vec3 vDir;
void main(void) {
  vDir = mat3(up, right, front) * vec3(position, 1.0) * vec3(1.0, flip, 1.0);
  gl_Position = vec4(position, 0.0, 1.0);
}
`;
ShaderStore.ShadersStore[`${COPY}FragmentShader`] = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform samplerCube source;
void main(void) {
  gl_FragColor = textureLod(source, normalize(vDir), 0.0);
}
`;
ShaderStore.ShadersStoreWGSL[`${COPY}VertexShader`] = /* wgsl */ `
attribute position: vec2f;
uniform up: vec3f;
uniform right: vec3f;
uniform front: vec3f;
uniform flip: f32;
varying vDir: vec3f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.vDir = mat3x3f(uniforms.up, uniforms.right, uniforms.front) * vec3f(vertexInputs.position, 1.0) * vec3f(1.0, uniforms.flip, 1.0);
  vertexOutputs.position = vec4f(vertexInputs.position, 0.0, 1.0);
}
`;
ShaderStore.ShadersStoreWGSL[`${COPY}FragmentShader`] = /* wgsl */ `
varying vDir: vec3f;
var sourceSampler: sampler;
var source: texture_cube<f32>;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  fragmentOutputs.color = textureSampleLevel(source, sourceSampler, normalize(fragmentInputs.vDir), 0.0);
}
`;

/** Cube face directions (up, right, front), as Babylon's `HDRFiltering` maps a quad to each face. */
const FACES: readonly (readonly [Vector3, Vector3, Vector3])[] = [
  [new Vector3(0, 0, -1), new Vector3(0, -1, 0), new Vector3(1, 0, 0)],
  [new Vector3(0, 0, 1), new Vector3(0, -1, 0), new Vector3(-1, 0, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, 0, 1), new Vector3(0, 1, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, 0, -1), new Vector3(0, -1, 0)],
  [new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Vector3(0, 0, 1)],
  [new Vector3(-1, 0, 0), new Vector3(0, -1, 0), new Vector3(0, 0, -1)],
];

/** @internal Copies one cube map into another, face by face. One per scene. */
export class CubeCopier {
  private renderer: EffectRenderer | null = null;
  private wrapper: EffectWrapper | null = null;

  constructor(private readonly engine: AbstractEngine) {}

  /** True once its shader has compiled (the first call starts it). */
  ready(): boolean {
    if (!this.wrapper) {
      this.renderer = new EffectRenderer(this.engine);
      this.wrapper = new EffectWrapper({
        engine: this.engine,
        name: COPY,
        vertexShader: COPY,
        fragmentShader: COPY,
        useShaderStore: true,
        attributeNames: ["position"],
        uniformNames: ["up", "right", "front", "flip"],
        samplerNames: ["source"],
        shaderLanguage: this.engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      });
    }
    return this.wrapper.effect.isReady();
  }

  /** Draw `from` into the cube `target`, with its mipmaps; `flip` turns it upside down. */
  copy(from: BaseTexture, target: RenderTargetWrapper | null, flip = false): void {
    const cube = target?.texture;
    if (!target || !cube || !this.ready()) return;
    const engine = this.engine, renderer = this.renderer!, wrapper = this.wrapper!;
    renderer.saveStates();
    renderer.setViewport();
    for (let face = 0; face < 6; face++) {
      engine.bindFramebuffer(target, face, undefined, undefined, true);
      renderer.applyEffectWrapper(wrapper);
      wrapper.effect.setTexture("source", from);
      wrapper.effect.setVector3("up", FACES[face][0]);
      wrapper.effect.setVector3("right", FACES[face][1]);
      wrapper.effect.setVector3("front", FACES[face][2]);
      wrapper.effect.setFloat("flip", flip ? -1 : 1);
      renderer.draw();
    }
    renderer.restoreStates();
    engine.unBindFramebuffer(target, true);
    engine.generateMipMapsForCubemap(cube, true);
    engine.restoreDefaultFramebuffer(true);
  }

  dispose(): void {
    this.wrapper?.dispose();
    this.renderer?.dispose();
    this.wrapper = this.renderer = null;
  }
}

/** @internal One probe's capture. */
export class ProbeCapture {
  /** What materials sample: the last finished capture. */
  readonly texture: RenderTargetTexture;
  private readonly probe: BabylonReflectionProbe;

  constructor(
    name: string,
    readonly resolution: number,
    scene: Scene,
  ) {
    // Float, linear: the scene renders in linear HDR (the frame graph's finish pass tone maps).
    this.probe = new BabylonReflectionProbe(name, resolution, scene, false, true, true);
    const drawn = this.probe.cubeTexture;
    drawn.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE; // rendered by hand in `capture`
    this.texture = new RenderTargetTexture(name, resolution, scene, true, true, drawn.textureType, true, undefined, false);
    this.texture.gammaSpace = false;
    this.texture.invertZ = drawn.invertZ;
    // Babylon renders a material's render targets itself when it draws a scene: nothing to draw, and nothing to clear.
    this.texture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    this.texture.renderList = [];
    this.texture.onClearObservable.add(() => undefined);
  }

  set position(p: Vector3) {
    this.probe.position = p;
  }

  set renderList(meshes: AbstractMesh[]) {
    this.probe.renderList = meshes;
  }

  /** Whether every mesh it draws can be drawn into its faces now; asking starts compiling those that can't. */
  ready(): boolean {
    return this.probe.cubeTexture.isReadyForRendering();
  }

  /** Draw the six faces from the probe's position, and make them what materials sample. */
  capture(copier: CubeCopier): void {
    this.probe.cubeTexture.render();
    copier.copy(this.probe.cubeTexture, this.texture.renderTarget);
  }

  /**
   * Work out the diffuse light again from what was captured; the last one lights the scene until it's read back.
   * Returns the readback (asynchronous on WebGPU), or null when there's none to wait for.
   */
  refreshDiffuse(): Promise<void> | null {
    const internal = this.texture.getInternalTexture();
    if (!internal?._sphericalPolynomial) return null; // never asked for: worked out on first use
    const read = CubeMapToSphericalPolynomialTools.ConvertCubeMapTextureToSphericalPolynomial(this.texture);
    return read
      ? read.then(
          (p) => {
            if (this.texture.getInternalTexture() === internal) internal._sphericalPolynomial = p;
          },
          () => undefined, // a cube disposed meanwhile (prefilterGuard.ts): nothing to wait for
        )
      : null;
  }

  /**
   * The capture as an environment map of its own, which the caller disposes: the right way up (a Babylon probe's cube is
   * stored mirrored in Y, which its materials undo, and a `.env` file's isn't), and prefiltered by roughness.
   */
  async environment(copier: CubeCopier): Promise<BaseTexture> {
    const scene = this.texture.getScene()!, engine = scene.getEngine();
    const target = engine.createRenderTargetCubeTexture(this.resolution, {
      type: this.texture.textureType,
      format: Constants.TEXTUREFORMAT_RGBA,
      generateMipMaps: true,
      generateDepthBuffer: false,
      generateStencilBuffer: false,
      samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
      label: "myco.probeBake",
    });
    copier.copy(this.texture, target, true);
    const map = new BaseTexture(scene, target.texture);
    map.gammaSpace = false;
    try {
      await new HDRFiltering(engine, { quality: PREFILTER_QUALITY }).prefilter(map);
      return map;
    } catch (err) {
      map.dispose();
      throw err;
    } finally {
      target.dispose(true); // the framebuffers; its texture belongs to `map`
    }
  }

  dispose(): void {
    this.probe.dispose();
    this.texture.dispose();
  }
}
