/**
 * @internal The names of the old renderer's shaders in a project's own WGSL (a shader asset, a Custom Function), for the
 * core's dialect (CM3 task D22; `docs/design/0827-render-core/api-and-models.md` section 6.7): which of them the core
 * has under another name, and which it has not. A pass over the text's tokens by WGSL's scopes (`wgslNames.ts`), so a
 * comment, a name of the project's own and a struct's member are left alone. Pure.
 */
import { wgslNames, type WgslName } from "./wgslNames";

/**
 * What the core's code reads in place of each name it has. A call is of a function of the frame's values
 * (`coreWgsl.ts`, `FRAME_FUNCTIONS`); a plain name is a variable a slot fills ({@link OLD_VALUES}).
 */
const REWRITES: Readonly<Record<string, string>> = {
  "uniforms.uMycoTime": "mycoTime()",
  "uniforms.uMycoResolution": "mycoResolution()",
  "scene.view": "mycoViewMatrix()",
  // (w: what the old renderer's has for a left-handed view that is no mirror)
  "scene.vEyePosition": "vec4f(mycoEye(), -1.0)",
  "fragmentInputs.vPositionW": "mycoOldPosW",
  "fragmentInputs.vNormalW": "mycoOldNormalW",
  "uniforms.uMycoMainLightDir": "mycoOldMainLightDir",
  "uniforms.uMycoMainLightColor": "mycoOldMainLightColor",
  finalWorld: "mycoOldWorld",
};

/**
 * The variables the rewritten code reads: each one's type, the old name it stands for, the stage that fills it and what
 * with. **The main light** is the surface's alone, as the light is: the lights are bound to the colour pass's fragment
 * stage, so vertex code that reads it is refused by name (`graphPlacement.ts`).
 */
export const OLD_VALUES: readonly { readonly name: string; readonly old: string; readonly type: string; readonly stage: "vertex" | "surface"; readonly from: string }[] = [
  { name: "mycoOldPosW", old: "fragmentInputs.vPositionW", type: "vec3f", stage: "surface", from: "surface.pos_w" },
  { name: "mycoOldNormalW", old: "fragmentInputs.vNormalW", type: "vec3f", stage: "surface", from: "surface.normal_w" },
  { name: "mycoOldMainLightDir", old: "uniforms.uMycoMainLightDir", type: "vec3f", stage: "surface", from: "mycoMainLightToward()" },
  { name: "mycoOldMainLightColor", old: "uniforms.uMycoMainLightColor", type: "vec3f", stage: "surface", from: "mycoMainLightRadiance()" },
  { name: "mycoOldWorld", old: "finalWorld", type: "mat4x4f", stage: "vertex", from: "mycoWorldMatrix(vertex.instance)" },
];

/** What a project's own names may not be, where the rewritten code would meet them. */
export const OLD_NAME_PLACED: readonly string[] = ["mycoViewMatrix", "mycoEye", "mycoMainLightToward", "mycoMainLightRadiance", ...OLD_VALUES.map((v) => v.name)];

/** The old renderer's objects, whose members are its names (of `uniforms`, the `uMyco…` ones alone). */
const OBJECTS = new Set(["fragmentInputs", "fragmentOutputs", "vertexInputs", "vertexOutputs", "scene", "mesh", "uniforms"]);

/** A name of the old renderer's in a text. */
export interface OldName {
  /** As `object.member`, or the one word it is. */
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** What stands for it in the core's code; null: the core has nothing for it. */
  readonly to: string | null;
}

/** The member `of` reads, when the next name is its member. */
function member(code: string, of: WgslName, next: WgslName | undefined): WgslName | null {
  return next && next.use === "member" && /^\s*\.\s*$/.test(code.slice(of.end, next.start)) ? next : null;
}

/** The old renderer's names that `code` reads and does not declare, in text order. */
export function oldNames(code: string): OldName[] {
  const names = wgslNames(code), out: OldName[] = [];
  names.forEach((n, i) => {
    // (`uniforms` declared at module scope under a keyword alone: what reads it reads the properties)
    if (n.use !== "free" && !(n.name === "uniforms" && n.use === "global")) return;
    let name = n.name, end = n.end;
    if (OBJECTS.has(n.name)) {
      const read = member(code, n, names[i + 1]);
      if (!read || (n.name === "uniforms" && !read.name.startsWith("uMyco"))) return;
      name = `${n.name}.${read.name}`;
      end = read.end;
    } else if (n.name !== "finalWorld" && !n.name.startsWith("mycoL2D")) return;
    out.push({ name, start: n.start, end, to: REWRITES[name] ?? null });
  });
  return out;
}

/** `code` with each old name the core has replaced; the others, and the rest of the text, as they were. */
export function rewriteOldNames(code: string): string {
  let out = "", at = 0;
  for (const n of oldNames(code)) {
    if (n.to === null) continue;
    out += code.slice(at, n.start) + n.to;
    at = n.end;
  }
  return out + code.slice(at);
}
