/**
 * The procedural sky's shaders (ADR 0112), in WGSL for WebGPU and GLSL for the WebGL2 fallback.
 * One sky function (`skyColor`, written once in KSL, ADR 0250) serves two programs:
 *
 * - `mycoSky`: the sky drawn behind each camera, a box around it whose local vertex positions are
 *   the view directions (a ShaderMaterial). In the scene view's overdraw view it shows grey, as opaque
 *   geometry does (ADR 0674, `overdrawView.ts`: uniform `mycoOverdraw`, define `MYCO_OVERDRAW`).
 * - `mycoSkyBake`: one cube face of the bake per draw (an EffectWrapper over Babylon's full-screen
 *   quad), mapping the quad to a face's directions as Babylon's HDR filtering does.
 *
 * The sky itself (`SKY`: its uniforms, textures and `skyColor`) is renderer-neutral KSL in `render/sky/skySource.ts`
 * (ADR 0727), which the lightmap bake also runs as JavaScript; this module only wraps it in Babylon's programs.
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { OVERDRAW_OUTPUT } from "../../overdraw";
import { SKY } from "../../sky/skySource";

export const SKY_SHADER = "mycoSky";
export const SKY_BAKE_SHADER = "mycoSkyBake";


// --- GLSL --------------------------------------------------------------------------------------------

const GLSL_VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDir;
void main(void) {
  vDir = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const GLSL_FRAGMENT = /* glsl */ `
precision highp float;
varying vec3 vDir;
${SKY.text("glsl")}
${OVERDRAW_OUTPUT.text("glsl")}
void main(void) {
  vec4 c = vec4(skyColor(normalize(vDir)), 1.0);
#ifdef MYCO_OVERDRAW
  c = mycoOverdrawOut(c);
#endif
  gl_FragColor = c;
}
`;

const GLSL_BAKE_VERTEX = /* glsl */ `
attribute vec2 position;
uniform vec3 up;
uniform vec3 right;
uniform vec3 front;
varying vec3 vDir;
void main(void) {
  vDir = mat3(up, right, front) * vec3(position, 1.0);
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const GLSL_BAKE_FRAGMENT = /* glsl */ `
precision highp float;
varying vec3 vDir;
${SKY.text("glsl")}
void main(void) {
  vec3 d = normalize(vDir);
  gl_FragColor = vec4(skyColor(d), 1.0);
}
`;

// --- WGSL --------------------------------------------------------------------------------------------

const WGSL_VERTEX = /* wgsl */ `
attribute position: vec3f;
uniform worldViewProjection: mat4x4f;
varying vDir: vec3f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.vDir = vertexInputs.position;
  vertexOutputs.position = uniforms.worldViewProjection * vec4f(vertexInputs.position, 1.0);
}
`;

const WGSL_FRAGMENT = /* wgsl */ `
varying vDir: vec3f;
${SKY.text("wgsl")}
${OVERDRAW_OUTPUT.text("wgsl")}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  var c = vec4f(skyColor(normalize(fragmentInputs.vDir)), 1.0);
#ifdef MYCO_OVERDRAW
  c = mycoOverdrawOut(c);
#endif
  fragmentOutputs.color = c;
}
`;

const WGSL_BAKE_VERTEX = /* wgsl */ `
attribute position: vec2f;
uniform up: vec3f;
uniform right: vec3f;
uniform front: vec3f;
varying vDir: vec3f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.vDir = mat3x3f(uniforms.up, uniforms.right, uniforms.front) * vec3f(vertexInputs.position, 1.0);
  vertexOutputs.position = vec4f(vertexInputs.position, 0.0, 1.0);
}
`;

const WGSL_BAKE_FRAGMENT = /* wgsl */ `
varying vDir: vec3f;
${SKY.text("wgsl")}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let d = normalize(fragmentInputs.vDir);
  fragmentOutputs.color = vec4f(skyColor(d), 1.0);
}
`;

ShaderStore.ShadersStore[`${SKY_SHADER}VertexShader`] = GLSL_VERTEX;
ShaderStore.ShadersStore[`${SKY_SHADER}FragmentShader`] = GLSL_FRAGMENT;
ShaderStore.ShadersStore[`${SKY_BAKE_SHADER}VertexShader`] = GLSL_BAKE_VERTEX;
ShaderStore.ShadersStore[`${SKY_BAKE_SHADER}FragmentShader`] = GLSL_BAKE_FRAGMENT;
ShaderStore.ShadersStoreWGSL[`${SKY_SHADER}VertexShader`] = WGSL_VERTEX;
ShaderStore.ShadersStoreWGSL[`${SKY_SHADER}FragmentShader`] = WGSL_FRAGMENT;
ShaderStore.ShadersStoreWGSL[`${SKY_BAKE_SHADER}VertexShader`] = WGSL_BAKE_VERTEX;
ShaderStore.ShadersStoreWGSL[`${SKY_BAKE_SHADER}FragmentShader`] = WGSL_BAKE_FRAGMENT;
