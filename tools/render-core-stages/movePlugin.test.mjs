// Tests for tools/render-core-stages/movePlugin.mjs (seam T6). Run: node --test tools/render-core-stages/movePlugin.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTER, convert, readLists, ROOT, SLOT_OF_CUSTOM_POINT, TASKS } from "./movePlugin.mjs";

const FILE = join(ROOT, "src", "engine", "render", "babylon", "fixturePlugin.ts");

/** A plugin file around `method`, its imports as the engine's plugins spell them. */
const plugin = (method) => `import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";

const WGSL_SHADOW = \`shadow *= mycoFactor;\`;
const GLSL_SHADOW = \`shadow *= mycoFactor;\`;
const CODE = { wgsl: pbrInjections("wgsl", "fragment", { geometryNormalAlpha: "writeGeometryInfo*0.5" }) };

export class MycoFixturePlugin extends MycoMaterialPlugin {
  override getClassName(): string {
    return "MycoFixturePlugin";
  }

${method}
}
`;

test("the whole-stage map is the adapter's", () => {
  const adapter = readFileSync(join(ROOT, "src", "engine", "render", "babylon", "slotInjection.ts"), "utf8");
  const pairs = Object.fromEntries([...adapter.matchAll(/"([\w.]+)": \{ stage: "\w+", point: "(CUSTOM_\w+)" \}/g)].map((m) => [m[2], m[1]]));
  assert.deepEqual(pairs, SLOT_OF_CUSTOM_POINT);
});

test("a plugin with stage and language tests, layers and one text for both languages converts", () => {
  const r = convert(
    plugin(`  /** Its code. */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType === "vertex") return { CUSTOM_VERTEX_DEFINITIONS: "attribute float mycoA;" };
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const lang = wgsl ? "wgsl" : "glsl";
    const factor = this.factor;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? "var<private> mycoFactor: f32;" : "float mycoFactor;",
      ...pbrInjections(lang, "fragment", { lightShadow: wgsl ? WGSL_SHADOW : GLSL_SHADOW }, { layer: 1 }),
      ...(wgsl ? pbrInjections("wgsl", "fragment", { sheenColor: \`vec4f(\${factor})\` }) : {}),
    };
  }`),
    FILE,
  );
  assert.equal(r.status, "clean");
  assert.equal(
    r.output,
    plugin(`  /** Its code. */
  override slotContribution(): SlotContribution {
    const factor = this.factor;
    return {
      owner: this.name,
      slots: [
        { slot: "vertex.definitions", wgsl: "attribute float mycoA;" },
        { slot: "fragment.definitions", wgsl: "var<private> mycoFactor: f32;", glsl: "float mycoFactor;" },
        { slot: "lightShadow", wgsl: WGSL_SHADOW, glsl: GLSL_SHADOW, layer: 1, reads: ["shadow"] },
        { slot: "sheenColor", wgsl: \`vec4f(\${factor})\`, glsl: null },
      ],
    };
  }`)
      .replace(`import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";\n`, "")
      .replace(`import { pbrInjections } from "./pbrInjection";\n`, `import { pbrInjections } from "./pbrInjection";\nimport type { SlotContribution } from "../feature/slots";\n`),
  );
});

test("a const that depends on the language gets one of its own a language; entries the module built are read through", () => {
  const r = convert(
    plugin(`  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const code = codeFor(shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl");
    return shaderLanguage === ShaderLanguage.WGSL ? { ...CODE.wgsl, CUSTOM_FRAGMENT_MAIN_BEGIN: code.begin } : { CUSTOM_FRAGMENT_MAIN_BEGIN: code.begin };
  }`),
    FILE,
  );
  assert.equal(r.status, "clean");
  assert.match(r.output, /const codeWgsl = codeFor\("wgsl"\);\n    const codeGlsl = codeFor\("glsl"\);\n/);
  assert.match(r.output, /\{ slot: "geometryNormalAlpha", wgsl: "writeGeometryInfo\*0\.5", glsl: null \},\n        \{ slot: "fragment\.begin", wgsl: codeWgsl\.begin, glsl: codeGlsl\.begin \},/);
});

test("a lighting slot whose code the file doesn't spell converts with its reads left to declare", () => {
  const r = convert(
    plugin(`  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return pbrInjections(shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl", "fragment", { irradiance: irradianceCode(this.mode) });
  }`),
    FILE,
  );
  assert.equal(r.status, "reads");
  assert.deepEqual(r.readsToDeclare, ["irradiance"]);
  assert.match(r.output, /\/\/ TODO\(T6\): declare reads \(lighting slot "irradiance"[^\n]*\n {8}\{ slot: "irradiance", wgsl: irradianceCode\(this\.mode\) \},/);
});

test("what the rule doesn't cover needs a hand, and the file is left as it is", () => {
  const cases = [
    [`return helperCode(shaderType, shaderLanguage);`, /a helper builds/],
    [`return { ["!foo\\\\(\\\\)"]: "bar()" };`, /computed key/],
    [`return { "!foo": "bar()" };`, /regular-expression key/],
    [`const code = { CUSTOM_FRAGMENT_MAIN_BEGIN: "x" };\n    code.CUSTOM_FRAGMENT_MAIN_BEGIN = "";\n    return code;`, /statement the rule doesn't read/],
    [`if (this.on) return { CUSTOM_FRAGMENT_MAIN_BEGIN: "x" };\n    return null;`, /isn't on the stage or the language/],
    [`return pbrInjections("glsl", "fragment", { lightShadow: "uv *= 2.0;" });`, /language isn't the plugin's/],
    [`return pbrInjections(shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl", "fragment", { irradiance: "finalIrradiance = vec3(shadow);" });`, /reads shadow, which it does not provide/],
  ];
  for (const [body, reason] of cases) {
    const r = convert(plugin(`  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {\n    ${body}\n  }`), FILE);
    assert.equal(r.status, "hand", body);
    assert.match(r.reasons[0], reason, body);
    assert.equal(r.output, undefined);
  }
});

test("a file with no getCustomCode in a plugin class has nothing to move", () => {
  assert.equal(convert(plugin(""), FILE).status, "none");
  assert.equal(convert(`import type { MycoMaterialPlugin } from "./mycoMaterialPlugin";\nexport type P = Pick<MycoMaterialPlugin, "name">;\n`, FILE).status, "none");
});

test("the three lists hold the 43 files once each, the adapter on A14's", () => {
  const { lists } = readLists();
  assert.deepEqual(Object.keys(lists), TASKS);
  const files = TASKS.flatMap((t) => lists[t].map((e) => e.file));
  assert.equal(files.length, 43);
  assert.equal(new Set(files).size, 43);
  for (const f of files) assert.ok(existsSync(join(ROOT, f)), f);
  assert.ok(lists.A14.some((e) => e.file === ADAPTER));
  // Every source file that names the class is on a list, but the adapter's own files (task A11).
  const own = new Set(["src/engine/render/babylon/babylonSlots.ts"]);
  const naming = execFileSync("git", ["grep", "-l", "MycoMaterialPlugin", "--", "src/*.ts"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !/\.test\.ts$/.test(f) && !own.has(f));
  for (const f of naming) assert.ok(files.includes(f), `${f} names MycoMaterialPlugin and is on no list`);
});

test("the dry run reads every listed file", () => {
  const { lists } = readLists();
  for (const t of TASKS) {
    for (const e of lists[t]) {
      const r = convert(readFileSync(join(ROOT, e.file), "utf8"), join(ROOT, e.file));
      assert.ok(["clean", "reads", "hand", "none"].includes(r.status), e.file);
    }
  }
});
