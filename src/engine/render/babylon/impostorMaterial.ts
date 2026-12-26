/**
 * Octahedral impostors on Babylon (ADR 0770 §5): one PBR material per baked impostor, with `MycoImpostorPlugin`.
 *
 * - **Vertex** (`CUSTOM_VERTEX_UPDATE_WORLDPOS`): the card's four corners (their UVs say which) turn to the camera
 *   drawing it about the bounding sphere's centre, grown so the sphere's silhouette fits under perspective (at most
 *   4×). The camera and the pixel go to the fragment shader in the model's space relative to the centre (through the
 *   transpose of the world matrix's linear part over the square of its scale: uniform scale assumed), with the world
 *   axes, for the normals.
 * - **Fragment** (`CUSTOM_FRAGMENT_MAIN_BEGIN`): the view direction picks the grid cell and its three frames
 *   (`IMPOSTOR_SHADING`); each frame is sampled where the pixel's ray meets its plane, moved once along the ray by the
 *   depth there (parallax); colour, coverage and normal blend by the frames' weights. The pixel is discarded where
 *   the coverage is under a dither threshold that moves each frame under TAA (Unreal's DitherTemporalAA mask; TAA blends
 *   it) and holds one pattern without a temporal resolve (`temporalDither.ts`). The normal (model space, made world) becomes `normalW` before the albedo block, the colour (stored
 *   sRGB) the surface albedo (`CUSTOM_FRAGMENT_UPDATE_ALPHA`, before the reflectivity reads it); roughness and metallic
 *   are the bake's constants.
 *
 * The atlases sample in the glue code, not in KSL, so they keep their mipmaps. Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Assets } from "../../scene/Assets";
import type { ModelImpostor } from "../../scene/lod/types";
import { IMPOSTOR_SHADING } from "../impostorShading";
import { pbr } from "./enginePbr";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { temporalDitherIndex, temporalResolveActive } from "./temporalDither";
import type { SlotCode, SlotContribution } from "../feature/slots";

const COLOR = "mycoImpostorColor";
const NORMAL = "mycoImpostorNormal";
const VARYINGS = ["vImpCam", "vImpPix", "vImpX", "vImpY", "vImpZ"];

interface Glue {
  attr: (n: string) => string;
  out: (n: string) => string;
  in: (n: string) => string;
  uni: (n: string) => string;
  eye: string;
  /** The fragment's window position (pixels). */
  fragCoord: string;
  proj33: string;
  viewBack: string;
  sample: (tex: string, uv: string) => string;
  v2: string;
  v3: string;
  v4: string;
  m3: string;
  varying: (n: string) => string;
  sampler: (n: string) => string;
  global: (type: "v3" | "v4", n: string) => string;
}

const GLUE: Record<"wgsl" | "glsl", Glue> = {
  wgsl: {
    attr: (n) => `vertexInputs.${n}`,
    out: (n) => `vertexOutputs.${n}`,
    in: (n) => `fragmentInputs.${n}`,
    uni: (n) => `uniforms.${n}`,
    eye: "scene.vEyePosition.xyz",
    fragCoord: "fragmentInputs.position.xy",
    proj33: "scene.projection[3][3]",
    viewBack: "vec3f(scene.view[0][2], scene.view[1][2], scene.view[2][2])",
    sample: (t, uv) => `textureSample(${t}, ${t}Sampler, ${uv})`,
    v2: "vec2f",
    v3: "vec3f",
    v4: "vec4f",
    m3: "mat3x3f",
    varying: (n) => `varying ${n}: vec3f;`,
    sampler: (n) => `var ${n}Sampler: sampler;\nvar ${n}: texture_2d<f32>;`,
    global: (type, n) => `var<private> ${n}: ${type === "v3" ? "vec3f" : "vec4f"};`,
  },
  glsl: {
    attr: (n) => n,
    out: (n) => n,
    in: (n) => n,
    uni: (n) => n,
    eye: "vEyePosition.xyz",
    fragCoord: "gl_FragCoord.xy",
    proj33: "projection[3][3]",
    viewBack: "vec3(view[0][2], view[1][2], view[2][2])",
    sample: (t, uv) => `texture(${t}, ${uv})`,
    v2: "vec2",
    v3: "vec3",
    v4: "vec4",
    m3: "mat3",
    varying: (n) => `varying vec3 ${n};`,
    sampler: (n) => `uniform sampler2D ${n};`,
    global: (type, n) => `${type === "v3" ? "vec3" : "vec4"} ${n};`,
  },
};

/** A declaration `name = value` of `type` ("v2" | "v3" | "v4" | "f" | "m3") in either language. */
function decl(g: Glue, wgsl: boolean, type: "f" | "v2" | "v3" | "v4" | "m3", name: string, value: string): string {
  if (wgsl) return `var ${name}: ${type === "f" ? "f32" : type === "m3" ? "mat3x3f" : g[type]} = ${value};`;
  return `${type === "f" ? "float" : type === "m3" ? "mat3" : g[type]} ${name} = ${value};`;
}

/** The vertex code: the card turned to the camera, and the model-space camera, pixel and axes. */
function vertexCode(language: "wgsl" | "glsl"): string {
  const g = GLUE[language];
  const w = language === "wgsl";
  const d = (t: "f" | "v2" | "v3" | "v4" | "m3", n: string, v: string) => decl(g, w, t, n, v);
  const A = g.uni("mycoImpostorA");
  return [
    "#ifdef MYCO_IMPOSTOR",
    d("v3", "mycoImpC", `(finalWorld * ${g.v4}(${A}.xyz, 1.0)).xyz`),
    d("f", "mycoImpS", "length(finalWorld[0].xyz)"),
    d("f", "mycoImpR", `${A}.w * mycoImpS`),
    d("v3", "mycoImpToEye", `${g.eye} - mycoImpC`),
    d("f", "mycoImpD", "max(length(mycoImpToEye), 1e-4)"),
    "mycoImpToEye = mycoImpToEye / mycoImpD;",
    // The sphere's silhouette under perspective, on the plane through its centre: r·D/√(D² − r²), at most 4r.
    d("f", "mycoImpGrow", "mycoImpD / sqrt(max(mycoImpD * mycoImpD - mycoImpR * mycoImpR, mycoImpD * mycoImpD * 0.0625))"),
    d("v3", "mycoImpCamW", "mycoImpToEye * mycoImpD"),
    `if (${g.proj33} > 0.5) {`,
    `  mycoImpToEye = -normalize(${g.viewBack});`,
    "  mycoImpGrow = 1.0;",
    "  mycoImpCamW = mycoImpToEye * (mycoImpR * 1000.0);",
    "}",
    d("v3", "mycoImpRight", `cross(${g.v3}(0.0, 1.0, 0.0), mycoImpToEye)`),
    `if (length(mycoImpRight) < 1e-4) { mycoImpRight = ${g.v3}(1.0, 0.0, 0.0); }`,
    "mycoImpRight = normalize(mycoImpRight);",
    d("v3", "mycoImpUp", "cross(mycoImpToEye, mycoImpRight)"),
    d("v2", "mycoImpCorner", `${g.attr("uv")} * 2.0 - 1.0`),
    `worldPos = ${g.v4}(mycoImpC + (mycoImpRight * mycoImpCorner.x + mycoImpUp * mycoImpCorner.y) * (mycoImpR * mycoImpGrow), 1.0);`,
    `${g.out("vPositionW")} = worldPos.xyz;`,
    "#ifdef NORMAL",
    `${g.out("vNormalW")} = mycoImpToEye;`,
    "#endif",
    d("m3", "mycoImpM", `${g.m3}(finalWorld[0].xyz, finalWorld[1].xyz, finalWorld[2].xyz)`),
    d("f", "mycoImpInvS2", "1.0 / max(mycoImpS * mycoImpS, 1e-12)"),
    `${g.out("vImpPix")} = (transpose(mycoImpM) * (worldPos.xyz - mycoImpC)) * mycoImpInvS2;`,
    `${g.out("vImpCam")} = (transpose(mycoImpM) * mycoImpCamW) * mycoImpInvS2;`,
    `${g.out("vImpX")} = normalize(finalWorld[0].xyz);`,
    `${g.out("vImpY")} = normalize(finalWorld[1].xyz);`,
    `${g.out("vImpZ")} = normalize(finalWorld[2].xyz);`,
    "#endif",
  ].join("\n");
}

/** The fragment code at the start of `main`: three frames sampled, blended, the pixel discarded by dithered coverage. */
function fragmentBegin(language: "wgsl" | "glsl"): string {
  const g = GLUE[language];
  const w = language === "wgsl";
  const d = (t: "f" | "v2" | "v3" | "v4" | "m3", n: string, v: string) => decl(g, w, t, n, v);
  const A = g.uni("mycoImpostorA");
  const B = g.uni("mycoImpostorB");
  const lines = [
    "#ifdef MYCO_IMPOSTOR",
    "{",
    d("v3", "mycoCam", g.in("vImpCam")),
    d("v3", "mycoRay", `normalize(${g.in("vImpPix")} - mycoCam)`),
    d("v4", "mycoGrid", `mycoImpostorGrid(normalize(mycoCam), ${B}.x, ${B}.z)`),
    d("v4", "mycoCol", `${g.v4}(0.0)`),
    d("v3", "mycoNrm", `${g.v3}(0.0)`),
  ];
  // Unrolled, so every sample stays in uniform control flow (WGSL's rule for implicit derivatives).
  for (let k = 0; k < 3; k++) {
    lines.push(
      d("v3", `mycoF${k}`, `mycoImpostorFrame(mycoGrid, ${k})`),
      d("v3", `mycoD${k}`, `mycoImpostorFrameDir(mycoF${k}.xy, ${B}.x, ${B}.z)`),
      d("v3", `mycoQ${k}`, `mycoImpostorRayPlane(mycoCam, mycoRay, mycoD${k})`),
      d("v4", `mycoH${k}`, g.sample(NORMAL, `mycoImpostorAtlasUv(mycoF${k}.xy, mycoImpostorLocal(mycoD${k}, mycoQ${k}, ${A}.w), ${B}.x, ${B}.y)`)),
      d("v2", `mycoL${k}`, `mycoImpostorLocal(mycoD${k}, mycoImpostorParallax(mycoQ${k}, mycoRay, mycoD${k}, mycoH${k}.a, ${A}.w), ${A}.w)`),
      d("v2", `mycoUv${k}`, `mycoImpostorAtlasUv(mycoF${k}.xy, mycoL${k}, ${B}.x, ${B}.y)`),
      d("v4", `mycoC${k}`, g.sample(COLOR, `mycoUv${k}`)),
      d("v4", `mycoN${k}`, g.sample(NORMAL, `mycoUv${k}`)),
      // Off its frame's square a frame sees nothing.
      d("f", `mycoIn${k}`, `step(0.0, mycoL${k}.x) * step(mycoL${k}.x, 1.0) * step(0.0, mycoL${k}.y) * step(mycoL${k}.y, 1.0)`),
      d("f", `mycoW${k}`, `mycoF${k}.z * mycoC${k}.a * mycoIn${k}`),
      `mycoCol = mycoCol + ${g.v4}(mycoC${k}.rgb * mycoW${k}, mycoW${k});`,
      `mycoNrm = mycoNrm + (mycoN${k}.rgb * 2.0 - 1.0) * mycoW${k};`,
    );
  }
  lines.push(
    // Coverage dithered against interleaved gradient noise that moves each frame under TAA (still without), as Unreal's impostors mask with
    // DitherTemporalAA: a canopy covering 60 % of a texel draws 60 % of its pixels, which TAA blends, where a fixed
    // half cutoff would draw all or none and a far canopy would close up.
    `if (mycoCol.a <= fract(52.9829189 * fract(dot(${g.fragCoord} + 5.588238 * ${g.uni("mycoImpostorTick")}.x, ${g.v2}(0.06711056, 0.00583715))))) { discard; }`,
    // The colour atlas holds sRGB: linear for lighting.
    `mycoImpAlbedo = pow(max(mycoCol.rgb / mycoCol.a, ${g.v3}(0.0)), ${g.v3}(2.2));`,
    `mycoImpNormalW = normalize(${g.in("vImpX")} * mycoNrm.x + ${g.in("vImpY")} * mycoNrm.y + ${g.in("vImpZ")} * mycoNrm.z + ${g.v3}(1e-6));`,
    "}",
    "#endif",
  );
  return lines.join("\n");
}

/** The vertex shader's varyings. */
const vertexDefinitions = (language: "wgsl" | "glsl"): string => VARYINGS.map(GLUE[language].varying).join("\n");

/** The fragment shader's varyings, atlases, globals and the impostor's maths. */
function fragmentDefinitions(language: "wgsl" | "glsl"): string {
  const g = GLUE[language];
  return [...VARYINGS.map(g.varying), g.sampler(COLOR), g.sampler(NORMAL), g.global("v3", "mycoImpAlbedo"), g.global("v3", "mycoImpNormalW"), IMPOSTOR_SHADING.text(language)].join("\n");
}

/** The plugin's code as slots (ADR 0827 §6.2). */
const IMPOSTOR_SLOTS: readonly SlotCode[] = [
  { slot: "vertex.definitions", wgsl: vertexDefinitions("wgsl"), glsl: vertexDefinitions("glsl") },
  { slot: "vertex.world", wgsl: vertexCode("wgsl"), glsl: vertexCode("glsl") },
  { slot: "fragment.definitions", wgsl: fragmentDefinitions("wgsl"), glsl: fragmentDefinitions("glsl") },
  { slot: "fragment.begin", wgsl: fragmentBegin("wgsl"), glsl: fragmentBegin("glsl") },
  { slot: "fragment.alpha", wgsl: "#ifdef MYCO_IMPOSTOR\nsurfaceAlbedo = mycoImpAlbedo;\n#endif" },
  { slot: "albedoBlock", wgsl: "#ifdef MYCO_IMPOSTOR\nnormalW = mycoImpNormalW;\n#endif" },
];

/** @internal The impostor's plugin on its material (see the file comment). */
export class MycoImpostorPlugin extends MycoMaterialPlugin {
  constructor(
    material: Material,
    private readonly impostor: ModelImpostor,
    private readonly color: BaseTexture,
    private readonly normal: BaseTexture,
  ) {
    super(material, "MycoImpostor", 206, { MYCO_IMPOSTOR: true });
    this.register();
  }
  override getClassName(): string {
    return "MycoImpostorPlugin";
  }
  override isReadyForSubMesh(): boolean {
    return this.color.isReady() && this.normal.isReady();
  }
  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    defines._needUVs = true;
    defines["MAINUV1"] = true;
  }
  override prepareDefines(defines: MaterialDefines): void {
    defines.MYCO_IMPOSTOR = true;
  }
  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine): void {
    const i = this.impostor;
    ubo.updateFloat4("mycoImpostorA", i.center[0], i.center[1], i.center[2], i.radius);
    ubo.updateFloat4("mycoImpostorB", i.frames, Math.floor(i.resolution / i.frames), i.layout === "hemisphere" ? 1 : 0, 0);
    // The dither moves each frame only under a temporal resolve; without one its pattern holds (`temporalDither.ts`).
    ubo.updateFloat4("mycoImpostorTick", temporalDitherIndex(scene.getFrameId(), temporalResolveActive(), 64), 0, 0, 0);
    ubo.setTexture(COLOR, this.color);
    ubo.setTexture(NORMAL, this.normal);
  }
  /** ADR 0735: what a bind reads of the impostor. The dither's index isn't here: it is the view's, new each frame. */
  override keptValues(put: (value: unknown) => void): void {
    const i = this.impostor;
    put(i.center[0]);
    put(i.center[1]);
    put(i.center[2]);
    put(i.radius);
    put(i.frames);
    put(i.resolution);
    put(i.layout);
    put(this.color._texture);
    put(this.normal._texture);
  }
  override getActiveTextures(active: BaseTexture[]): void {
    active.push(this.color, this.normal);
  }
  override hasTexture(texture: BaseTexture): boolean {
    return texture === this.color || texture === this.normal;
  }
  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      uniforms: [
        { name: "mycoImpostorA", type: "vec4f" },
        { name: "mycoImpostorB", type: "vec4f" },
        // The dither's index, new each frame: a value of the view, not of the material (`viewValues.ts`).
        { name: "mycoImpostorTick", type: "vec4f" },
      ],
      textures: [
        { name: COLOR, dim: "2d" },
        { name: NORMAL, dim: "2d" },
      ],
      slots: IMPOSTOR_SLOTS,
    };
  }
}

function atlas(scene: Scene, path: string): Texture {
  // Filtered mips: their averaged coverage is the share the dither draws (dilated colour, so nothing bleeds in).
  const t = new Texture(Assets.url(path), scene, { invertY: true, noMipmap: false, samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE });
  t.name = `impostor:${path}`;
  t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  t.gammaSpace = false; // the shader makes the colour linear itself
  return t;
}

const made = new WeakMap<Scene, Map<ModelImpostor, PBRMaterial>>();

/** The material that draws `impostor`'s card in `scene`, made once. */
export function impostorMaterial(scene: Scene, impostor: ModelImpostor): PBRMaterial {
  let perScene = made.get(scene);
  if (!perScene) made.set(scene, (perScene = new Map()));
  let m = perScene.get(impostor);
  if (m) return m;
  m = pbr(`impostor:${impostor.color}`, scene);
  m.albedoColor = Color3.White();
  m.metallic = impostor.metallic;
  m.roughness = impostor.roughness;
  m.backFaceCulling = false;
  new MycoImpostorPlugin(m, impostor, atlas(scene, impostor.color), atlas(scene, impostor.normal));
  perScene.set(impostor, m);
  return m;
}
