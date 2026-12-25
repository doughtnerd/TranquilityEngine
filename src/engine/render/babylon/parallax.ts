/**
 * Parallax occlusion mapping on Babylon's PBR material (ADR 0691 §1): Babylon's own parallax (`useParallax`,
 * `useParallaxOcclusion`, `parallaxScaleBias`), which reads height from the bump texture's alpha, driven per tier, and
 * the library of composed maps that put a height map into a normal map's alpha.
 *
 * - **The plugin** (`MycoParallax`, on the shared base, ADR 0225) lives on lit and physical materials with a height map
 *   (`setParallax`). It owns Babylon's parallax defines on its material: parallax wherever there is a bump texture
 *   (Babylon's own rule also asks for an albedo texture, which a height-mapped wall need not have), occlusion only when
 *   the tier's `parallaxSteps` is above 0 (offset parallax at 0), and the step count: Babylon's `parallaxOcclusion`
 *   hard-codes 15 (`maxSamples`, `iMaxSamples`), which the plugin replaces with the tier's (at least 4, Babylon's
 *   `minSamples`, the count head-on) at the `parallaxMaxSamples` / `parallaxIterations` points (`pbrInjection.ts`).
 *   Its march is replaced too (ADR 0751, `MARCH`): Babylon's reads the height at every step even past the hit.
 *   `MYCO_PARALLAX_STEPS` carries the count in the defines, so each count is its own program; a tier change marks the
 *   material dirty.
 * - **Composed maps** (`ParallaxMaps`): RGB from the normal map (flat, `(0.5, 0.5, 1)`, without one) and alpha from
 *   the height map's red, drawn once on the GPU with an `EffectRenderer` in the engine's own language (WGSL on WebGPU,
 *   GLSL on WebGL2), then made an ordinary mipmapped texture from its pixels (sampled as a render target it streaked at
 *   slants on WebGPU). One per (normal, height) pair, shared by reference count; each user gets a texture
 *   of its own on the composed image, with the material's tiling, and releases it when its material goes.
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import "@babylonjs/core/Shaders/postprocess.vertex.js";
import "@babylonjs/core/ShadersWGSL/postprocess.vertex.js";
import type { MaterialParallax } from "../../scene/material";
import { Graphics } from "../Graphics";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { SlotContribution } from "../feature/slots";

/** The plugin's name on a material. */
const PARALLAX_PLUGIN = "MycoParallax";

/** Babylon's `minSamples`: the steps parallax occlusion takes head-on, and so the fewest a tier's count can mean. */
const MIN_STEPS = 4;

/**
 * Where parallax gives way to the normal map (ADR 0763). Babylon's march offset, `tan(view angle) * scale`, grows
 * without bound as the view grazes the surface, and a march that strides over many texels per step smears the texture
 * into streaks that shimmer under TAA jitter. As Unreal, HDRP and CryEngine do: the offset's tangent is capped, and the
 * whole effect fades out towards grazing and with distance.
 */
const PARALLAX_LIMITS = {
  /** Largest `length(view.xy) / view.z` the offset takes (3, about 72 degrees from the normal); beyond it the offset stops growing. */
  maxTangent: "3.0",
  /** `dot(view, normal)` at and above which the parallax is whole (about 75 degrees from the normal). */
  fadeInFacing: "0.25",
  /** `dot(view, normal)` at and below which there is none (about 85 degrees): the surface reads as its normal map. */
  fadeOutFacing: "0.08",
  /** The mip of the composed map (a pixel's footprint, in texels) where the parallax starts to fade: HDRP's PPD LOD threshold idea. */
  fadeStartLod: "2.0",
  /** The mip at and above which there is none: a pixel covers more texels than the height can show a shift in. */
  fadeEndLod: "4.0",
} as const;

/**
 * The fade and the capped offset, as statements (the same in both languages but for the types): `mycoFade` is 0 to 1,
 * `mycoMax` Babylon's `vMaxOffset` capped and faded. They go after the derivatives (a return before them would leave
 * WGSL's uniform control flow).
 */
function marchLimits(language: "wgsl" | "glsl"): string {
  const L = PARALLAX_LIMITS;
  const f = language === "wgsl";
  return `${f ? "let" : "float"} mycoFade=smoothstep(${L.fadeOutFacing},${L.fadeInFacing},abs(dot(vViewDirCoT,vNormalCoT)))*(1.0-smoothstep(${L.fadeStartLod},${L.fadeEndLod},mycoLod));
if (mycoFade<=0.0) {return ${f ? "vec2f" : "vec2"}(0.0);}
${f ? "let" : "float"} mycoTan=length(vViewDirCoT.xy)/max(abs(vViewDirCoT.z),1e-4);
${f ? "let mycoMax=" : "vec2 mycoMax="}vMaxOffset*(mycoFade*min(1.0,${L.maxTangent}/max(mycoTan,1e-4)));`;
}

/**
 * Parallax occlusion's march in place of Babylon's (ADR 0751). It ends at the hit, where Babylon's reads every step for
 * every pixel (WGSL allows its implicit-mip read nowhere else). As HDRP's, it reads the height at one mip worked out
 * before it starts, without anisotropic filtering: the mean of the two the pixel's footprint asks for. It never takes
 * more than two steps per texel of that mip that the ray crosses, so a surface far off or seen head-on takes few. It
 * marches `mycoMax`, Babylon's offset capped and faded to nothing at grazing angles and far off (ADR 0763).
 */
const MARCH = {
  wgsl: `let mycoSize=vec2f(textureDimensions(bumpSampler,0));
let mycoDx=dpdx(texCoord)*mycoSize;let mycoDy=dpdy(texCoord)*mycoSize;
let mycoLod=max(0.25*log2(max(dot(mycoDx,mycoDx)*dot(mycoDy,mycoDy),1e-12)),0.0);
${marchLimits("wgsl")}
let numSamples=clamp(2.0*length(mycoMax*mycoSize)*exp2(-mycoLod),minSamples,mix(maxSamples,minSamples,dot(vViewDirCoT,vNormalCoT)));
let stepSize=1.0/numSamples;
#ifdef PARALLAX_RHS
let mycoStep=-stepSize*mycoMax;
#else
let mycoStep=stepSize*mycoMax;
#endif
var mycoRay=1.0;var mycoLast=1.0;var mycoAt=vec2f(0.0);
for (var i: i32=0; i<iMaxSamples; i++) {
let height=textureSampleLevel(bumpSampler,bumpSamplerSampler,texCoord+mycoAt,mycoLod).w;
if (height>mycoRay) {
let below=height-mycoRay;
return mycoAt-mycoStep*below/(below+mycoRay+stepSize-mycoLast);
}
mycoRay-=stepSize;mycoAt+=mycoStep;mycoLast=height;
}
return mycoAt;}`,
  glsl: `vec2 mycoSize=vec2(textureSize(bumpSampler,0));
vec2 mycoDx=dFdx(texCoord)*mycoSize;vec2 mycoDy=dFdy(texCoord)*mycoSize;
float mycoLod=max(0.25*log2(max(dot(mycoDx,mycoDx)*dot(mycoDy,mycoDy),1e-12)),0.0);
${marchLimits("glsl")}
float numSamples=clamp(2.0*length(mycoMax*mycoSize)*exp2(-mycoLod),minSamples,mix(maxSamples,minSamples,dot(vViewDirCoT,vNormalCoT)));
float stepSize=1.0/numSamples;
#ifdef PARALLAX_RHS
vec2 mycoStep=-stepSize*mycoMax;
#else
vec2 mycoStep=stepSize*mycoMax;
#endif
float mycoRay=1.0;float mycoLast=1.0;vec2 mycoAt=vec2(0.0);
for (int i=0; i<iMaxSamples; i++) {
float height=textureLod(bumpSampler,texCoord+mycoAt,mycoLod).w;
if (height>mycoRay) {
float below=height-mycoRay;
return mycoAt-mycoStep*below/(below+mycoRay+stepSize-mycoLast);
}
mycoRay-=stepSize;mycoAt+=mycoStep;mycoLast=height;
}
return mycoAt;}`,
} as const;
/** Babylon 9.32's march, in both languages. */
const BABYLON_MARCH = "!(?:var numSamples: f32|float numSamples)=maxSamples[\\s\\S]*?return vCurrOffset;\\s*\\}";

/**
 * Babylon's offset parallax (`parallaxOffset`, the tier's march of 0 steps): its shift, `scale * view.xy * height`, with
 * the same fade towards grazing as the march (ADR 0763; the shift is bounded, but at a grazing view it smears the same).
 * The match takes the statement's `;` and the replacement ends with one: Babylon's processing drops a line holding only `;`.
 */
const OFFSET_SHIFT = "!(var texCoordOffset: vec2f|vec2 texCoordOffset)\\s*=\\s*heightScale\\s*\\*\\s*viewDir\\.xy\\s*\\*\\s*height\\s*;";
const OFFSET_FADE = `$1=heightScale*viewDir.xy*height*smoothstep(${PARALLAX_LIMITS.fadeOutFacing},${PARALLAX_LIMITS.fadeInFacing},abs(viewDir.z));`;

class ParallaxDefines extends MaterialDefines {
  MYCO_PARALLAX = false;
  MYCO_PARALLAX_STEPS = 0;
}

/** The steps parallax occlusion takes at a grazing view on the current tier, or 0 for offset parallax. */
function parallaxOcclusionSteps(): number {
  const steps = Graphics.tier.parallaxSteps;
  return steps > 0 ? Math.max(MIN_STEPS, Math.min(64, Math.round(steps))) : 0;
}

/** @internal The parallax plugin on one PBR material. */
export class MycoParallaxPlugin extends MycoMaterialPlugin {
  private drawn: MaterialParallax = "off";
  /** The occlusion steps the program compiled with (0: offset or off), or null before it did. */
  private compiledSteps: number | null = null;

  constructor(material: Material) {
    super(material, PARALLAX_PLUGIN, 150, new ParallaxDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoParallaxPlugin";
  }

  /** ADR 0735: its bind watches for another step count. */
  override keptValues(put: (value: unknown) => void): void {
    put(this.steps());
  }

  /** How the material draws its height (the bump texture's alpha): `off` leaves Babylon's own parallax settings. */
  get mode(): MaterialParallax {
    return this.drawn;
  }

  set mode(mode: MaterialParallax) {
    if (mode === this.drawn) return;
    this.drawn = mode;
    this.markAllDefinesAsDirty();
  }

  /** The occlusion steps this material draws with now: the tier's, when it draws occlusion. */
  private steps(): number {
    return this.drawn === "occlusion" ? parallaxOcclusionSteps() : 0;
  }

  override prepareDefines(defines: ParallaxDefines, scene: Scene): void {
    const on = this.drawn !== "off";
    defines.MYCO_PARALLAX = on;
    const steps = on ? this.steps() : 0;
    defines.MYCO_PARALLAX_STEPS = this.compiledSteps = steps;
    if (!on) return;
    const bump = !!defines["BUMP"];
    defines["PARALLAX"] = bump;
    defines["PARALLAX_RHS"] = bump && scene.useRightHandedSystem;
    defines["PARALLAXOCCLUSION"] = bump && steps > 0;
  }

  override bindForSubMesh(): void {
    // A tier change that moves the step count (or turns occlusion into offset) compiles that variant next.
    if (this.compiledSteps !== null && this.compiledSteps !== (this.drawn === "off" ? 0 : this.steps())) this.markAllDefinesAsDirty();
  }

  override slotContribution(): SlotContribution {
    // The same points always (Babylon collects their names once); the count is the one the defines carry.
    const steps = Math.max(MIN_STEPS, this.compiledSteps ?? 0);
    return {
      owner: this.name,
      slots: [
        { slot: "parallaxMaxSamples", wgsl: `${steps}.0` },
        { slot: "parallaxIterations", wgsl: `${steps}` },
      ],
    };
  }

  /** The contribution's entries, then the two patches that replace Babylon's march and offset shift: they rewrite its own text, where no slot is. */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const language = shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl";
    return { ...super.getCustomCode(shaderType, shaderLanguage), [BABYLON_MARCH]: MARCH[language], [OFFSET_SHIFT]: OFFSET_FADE };
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) draws the same way. */
  override copyTo(plugin: MycoParallaxPlugin): void {
    plugin.mode = this.drawn;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), parallax: this.drawn };
  }

  override parse(source: { parallax?: MaterialParallax }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.parallax) this.mode = source.parallax;
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoParallaxPlugin", MycoParallaxPlugin);

/** @internal The parallax plugin on `m`, or null when it has none. */
export function parallaxPlugin(m: Material): MycoParallaxPlugin | null {
  const p = m.pluginManager?.getPlugin<MycoParallaxPlugin>(PARALLAX_PLUGIN);
  return p instanceof MycoParallaxPlugin ? p : null;
}

/**
 * @internal How `m` draws the height in its bump texture's alpha (ADR 0691 §1): Babylon's flags and scale (UV units),
 * and the plugin that drives them per tier, added the first time a material draws parallax. `off` takes it off again
 * (Babylon can't remove a plugin: it stays, inert).
 */
export function setParallax(m: PBRMaterial, mode: MaterialParallax, scale: number): void {
  m.useParallax = mode !== "off";
  m.useParallaxOcclusion = mode === "occlusion";
  m.parallaxScaleBias = scale;
  const plugin = parallaxPlugin(m);
  if (plugin) plugin.mode = mode;
  else if (mode !== "off") new MycoParallaxPlugin(m).mode = mode;
}

// --- composed maps --------------------------------------------------------------------------------------------------

const COMPOSE = "mycoParallaxCompose";

/** The compose shader in both languages, in Babylon's shader store (once). */
function registerComposeShader(): void {
  const name = `${COMPOSE}FragmentShader`;
  if (ShaderStore.ShadersStoreWGSL[name]) return;
  ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;
#ifdef MYCO_NORMAL
var normalSamplerSampler: sampler;
var normalSampler: texture_2d<f32>;
#endif
var heightSamplerSampler: sampler;
var heightSampler: texture_2d<f32>;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
#ifdef MYCO_NORMAL
  let n: vec3f = textureSampleLevel(normalSampler, normalSamplerSampler, fragmentInputs.vUV, 0.0).rgb;
#else
  let n: vec3f = vec3f(0.5, 0.5, 1.0);
#endif
  let h: f32 = textureSampleLevel(heightSampler, heightSamplerSampler, fragmentInputs.vUV, 0.0).r;
  fragmentOutputs.color = vec4f(n, h);
}
`;
  ShaderStore.ShadersStore[name] = `precision highp float;
varying vec2 vUV;
#ifdef MYCO_NORMAL
uniform sampler2D normalSampler;
#endif
uniform sampler2D heightSampler;
void main(void) {
#ifdef MYCO_NORMAL
  vec3 n = texture2D(normalSampler, vUV).rgb;
#else
  vec3 n = vec3(0.5, 0.5, 1.0);
#endif
  gl_FragColor = vec4(n, texture2D(heightSampler, vUV).r);
}
`;
}

/** What a composed map is made from: the normal map (null: flat) and the height map, loaded (their images on the GPU). */
export interface ParallaxSources {
  normal: BaseTexture | null;
  height: BaseTexture;
}

/** One user's hold on a composed map. */
export interface ParallaxLease {
  /** A texture of the user's own on the composed map, with its tiling; null when it couldn't be made, or the lease was released first. */
  readonly texture: Promise<Texture | null>;
  /** Give the map back: the user's texture is disposed, and the map with the last user. */
  release(): void;
}

interface ComposedEntry {
  refs: number;
  target: Promise<InternalTexture | null>;
  /** Set once released by every user: a target that arrives afterwards is disposed. */
  dead: boolean;
}

/** @internal The composed (normal + height) maps of one scene, by pair, shared by reference count. */
export class ParallaxMaps {
  private readonly maps = new Map<string, ComposedEntry>();
  private renderer: EffectRenderer | null = null;
  private readonly wrappers = new Map<boolean, EffectWrapper>();

  constructor(private readonly scene: Scene) {}

  /**
   * The composed map of the pair (`normal`: the normal map's path, "" for none; `height`: the height map's), made from
   * `sources()` the first time the pair is asked for, as a texture repeating `tiling` times.
   */
  acquire(normal: string, height: string, sources: () => Promise<ParallaxSources>, tiling: readonly [number, number]): ParallaxLease {
    const key = `${normal}\n${height}`;
    let entry = this.maps.get(key);
    if (!entry) {
      const made: ComposedEntry = { refs: 0, dead: false, target: sources().then((s) => this.compose(s)).catch((err) => (console.error(`[myco] couldn't compose the parallax map of "${height}":`, err), null)) };
      made.target.then((t) => {
        if (made.dead) t?.dispose();
      });
      this.maps.set(key, (entry = made));
    }
    const held = entry;
    held.refs++;
    let released = false;
    let own: Texture | null = null;
    const texture = held.target.then((target) => {
      if (released || !target) return null;
      own = this.texture(target, tiling);
      return own;
    });
    return {
      texture,
      release: () => {
        if (released) return;
        released = true;
        own?.dispose();
        own = null;
        if (--held.refs > 0) return;
        held.dead = true;
        if (this.maps.get(key) === held) this.maps.delete(key);
        held.target.then((t) => t?.dispose());
      },
    };
  }

  /** Every map dropped, whoever holds it (the scene is going). */
  dispose(): void {
    for (const e of this.maps.values()) {
      e.dead = true;
      e.target.then((t) => t?.dispose());
    }
    this.maps.clear();
    for (const w of this.wrappers.values()) w.dispose();
    this.wrappers.clear();
    this.renderer?.dispose();
    this.renderer = null;
  }

  /** A texture of its own on `target`'s image (holding a reference to it), repeating `tiling` times. */
  private texture(internal: InternalTexture, tiling: readonly [number, number]): Texture {
    internal.incrementReferences();
    const tex = new Texture(null, this.scene, { internalTexture: internal, noMipmap: false });
    tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
    tex.uScale = tiling[0];
    tex.vScale = tiling[1];
    return tex;
  }

  /** The compose program with or without a normal map, compiled. */
  private async program(engine: AbstractEngine, withNormal: boolean): Promise<EffectWrapper> {
    let wrapper = this.wrappers.get(withNormal);
    if (!wrapper) {
      registerComposeShader();
      wrapper = new EffectWrapper({
        engine,
        name: COMPOSE,
        fragmentShader: COMPOSE,
        useShaderStore: true,
        uniformNames: ["scale"],
        samplerNames: withNormal ? ["normalSampler", "heightSampler"] : ["heightSampler"],
        defines: withNormal ? ["#define MYCO_NORMAL"] : [],
        shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      });
      this.wrappers.set(withNormal, wrapper);
    }
    const effect = wrapper.effect;
    if (!effect.isReady()) {
      await new Promise<void>((resolve, reject) => {
        effect.onErrorObservable.addOnce(() => reject(new Error(`the parallax compose shader didn't compile: ${effect.getCompilationError()}`)));
        effect.executeWhenCompiled(() => resolve());
      });
    }
    return wrapper;
  }

  /**
   * Draws the composed map of `s` (as large as the larger input), then makes it an ordinary mipmapped texture from its
   * pixels. Runs between frames, from a load.
   *
   * Sampled as a render target, the map streaked wherever a surface took a lower mip at a slant (walls, roofs, paving;
   * WebGPU), though its mips read back right; the same pixels in an ordinary texture draw clean. The read-back costs a
   * copy of each map once, at load.
   */
  private async compose(s: ParallaxSources): Promise<InternalTexture> {
    const engine = this.scene.getEngine();
    const target = await this.draw(s);
    const { width, height } = target;
    const image = target.texture!;
    let pixels: ArrayBufferView;
    try {
      pixels = await engine._readTexturePixels(image, width, height, -1, 0);
    } catch {
      // An engine that can't read a texture back (Babylon's NullEngine) keeps the render target's image, mipmapped.
      image.incrementReferences();
      target.dispose();
      return image;
    }
    target.dispose();
    const data = new Uint8Array(pixels.buffer, pixels.byteOffset, width * height * 4);
    return engine.createRawTexture(data, width, height, Constants.TEXTUREFORMAT_RGBA, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE, null, Constants.TEXTURETYPE_UNSIGNED_BYTE);
  }

  /** Draws the composed map of `s` into a render target of its own. */
  private async draw(s: ParallaxSources): Promise<ReturnType<AbstractEngine["createRenderTargetTexture"]>> {
    const engine = this.scene.getEngine();
    const wrapper = await this.program(engine, !!s.normal);
    const sizes = [s.height.getSize(), ...(s.normal ? [s.normal.getSize()] : [])];
    const size = { width: Math.max(1, ...sizes.map((z) => z.width)), height: Math.max(1, ...sizes.map((z) => z.height)) };
    const target = engine.createRenderTargetTexture(size, {
      generateMipMaps: true,
      generateDepthBuffer: false,
      generateStencilBuffer: false,
      type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
      format: Constants.TEXTUREFORMAT_RGBA,
      samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
      label: "myco-parallax",
    });
    const renderer = (this.renderer ??= new EffectRenderer(engine));
    renderer.saveStates();
    try {
      engine.bindFramebuffer(target, 0, undefined, undefined, true);
      renderer.setViewport();
      renderer.applyEffectWrapper(wrapper);
      const effect = wrapper.effect;
      effect.setFloat2("scale", 1, 1);
      if (s.normal) effect.setTexture("normalSampler", s.normal);
      effect.setTexture("heightSampler", s.height);
      renderer.draw();
      engine.unBindFramebuffer(target, false); // and its mipmaps, for an engine that keeps the target
    } finally {
      renderer.restoreStates();
      // Unbind only (ADR 0697 §7): between frames, a full restore opened a render pass on the canvas's current texture,
      // which the browser presented and destroyed before the next frame submitted it (WebGPU: "Destroyed texture …
      // SwapBufferProvider used in a submit").
      engine.restoreDefaultFramebuffer(true);
    }
    return target;
  }
}
