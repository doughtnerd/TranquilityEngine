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
import { AsyncPipelines } from "./asyncPipelines";
import { sortByQueues } from "./queues";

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

/**
 * The cube a scene's captures of one resolution draw into, shared. Each render pass (a Babylon render target has one per
 * cube face) gives every material and mesh drawn in it a draw context of its own, and on WebGPU each draw context holds
 * a uniform buffer per effect (Babylon 9's owner-keyed slots). A drawing cube per probe made the harbour's ~10 probes
 * 60 passes: thousands of GPU buffers made again after every tier switch (37 s of `createBuffer` on Cinematic, the
 * editor frozen). Captures run one after another, so one drawing cube serves them all, each moving it to its probe.
 */
interface Drawer {
  probe: BabylonReflectionProbe;
  users: number;
}
const drawers = new WeakMap<Scene, Map<number, Drawer>>();

function acquireDrawer(scene: Scene, resolution: number): Drawer {
  let byResolution = drawers.get(scene);
  if (!byResolution) drawers.set(scene, (byResolution = new Map()));
  let d = byResolution.get(resolution);
  if (!d) {
    // Float, linear: the scene renders in linear HDR (the frame graph's finish pass tone maps). Babylon's linear probe
    // turns image processing off around each face through `applyByPostProcess`'s setter, which marks every material in
    // the scene dirty twice a face: every capture then recomputed every mesh's defines in every pass (seconds of a
    // Cinematic scene's load). It's turned off here as Babylon's object renderer does it, without marking anything.
    const probe = new BabylonReflectionProbe(`myco.probeCapture${resolution}`, resolution, scene, false, true, false);
    const drawn = probe.cubeTexture;
    drawn.gammaSpace = false;
    const config = () => scene.imageProcessingConfiguration;
    let applied = false;
    drawn.onBeforeBindObservable.add(() => {
      applied = config()._applyByPostProcess;
      config()._applyByPostProcess = true;
    });
    // First, before Babylon's own observer sets it back through the setter (a no-op once it's back).
    drawn.onAfterUnbindObservable.add(
      () => {
        config()._applyByPostProcess = applied;
      },
      undefined,
      true,
    );
    drawn.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE; // rendered by hand in `capture`
    sortByQueues(drawn); // ADR 0779 §5: a capture's faces draw the queues in the camera's order (the sky last, decals…)
    byResolution.set(resolution, (d = { probe, users: 0 }));
  }
  d.users++;
  return d;
}

function releaseDrawer(scene: Scene, resolution: number, d: Drawer): void {
  if (--d.users > 0) return;
  d.probe.dispose();
  drawers.get(scene)?.delete(resolution);
}

/**
 * ADR 0697 §2: the fewest pixels across a mesh's bounding sphere must cover on a capture's face to be drawn. A probe's
 * map is prefiltered and sampled blurred by roughness, so smaller detail is lost anyway, and each mesh drawn costs a
 * draw context (and on WebGPU a uniform buffer per effect) in each of the six faces: a quarter of the harbour's 1,514
 * meshes are under 4 px from its probes.
 */
const MIN_CAPTURE_PX = 4;

/**
 * The meshes a capture at `at` draws: a 90° face of `resolution` pixels shows a sphere of radius r at distance d about
 * `resolution · r / d` pixels across. A mesh whose sphere holds the probe is always drawn.
 */
function visibleFrom(at: Vector3, resolution: number, meshes: readonly AbstractMesh[]): AbstractMesh[] {
  return meshes.filter((m) => {
    const sphere = m.getBoundingInfo().boundingSphere;
    const d = Vector3.Distance(at, sphere.centerWorld);
    return d <= sphere.radiusWorld || (resolution * sphere.radiusWorld) / d >= MIN_CAPTURE_PX;
  });
}

/** @internal One probe's capture. */
export class ProbeCapture {
  /** What materials sample: the last finished capture. */
  readonly texture: RenderTargetTexture;
  private readonly drawer: Drawer;
  private readonly scene: Scene;
  private readonly at = new Vector3();
  private meshes: () => readonly AbstractMesh[] = () => [];

  constructor(
    name: string,
    readonly resolution: number,
    scene: Scene,
  ) {
    this.scene = scene;
    this.drawer = acquireDrawer(scene, resolution);
    const drawn = this.drawer.probe.cubeTexture;
    this.texture = new RenderTargetTexture(name, resolution, scene, true, true, drawn.textureType, true, undefined, false);
    this.texture.gammaSpace = false;
    this.texture.invertZ = drawn.invertZ;
    // Babylon renders a material's render targets itself when it draws a scene: nothing to draw, and nothing to clear.
    this.texture.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    this.texture.renderList = [];
    this.texture.onClearObservable.add(() => undefined);
  }

  set position(p: Vector3) {
    this.at.copyFrom(p);
  }

  /** What it may draw: asked for when it captures. */
  set renderList(meshes: () => readonly AbstractMesh[]) {
    this.meshes = meshes;
  }

  /** The shared drawing cube, moved to this probe and drawing those of its meshes a face can show. */
  private drawing(): BabylonReflectionProbe {
    const probe = this.drawer.probe;
    probe.position.copyFrom(this.at);
    probe.renderList = visibleFrom(this.at, this.resolution, this.meshes());
    return probe;
  }

  /** Whether every mesh it draws can be drawn into its faces now; asking starts compiling those that can't. */
  ready(): boolean {
    return this.drawing().cubeTexture.isReadyForRendering();
  }

  /** Draw the six faces from the probe's position, and make them what materials sample. */
  capture(copier: CubeCopier): void {
    const drawn = this.drawing().cubeTexture;
    // Every face complete: a draw isn't left out while its pipeline compiles (ADR 0698 §5).
    AsyncPipelines.blocking(drawn.getScene()!.getEngine(), () => drawn.render());
    copier.copy(drawn, this.texture.renderTarget);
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
    releaseDrawer(this.scene, this.resolution, this.drawer);
    this.texture.dispose();
  }
}
