import { describe, expect, it } from "vitest";
import { replaceNames, wgslNames } from "./wgslNames";

/** What each use of `name` in `code` is, in text order. */
const uses = (code: string, name = "u"): string[] => wgslNames(code).filter((n) => n.name === name).map((n) => n.use);

describe("the names of a WGSL text", () => {
  it("binds a parameter and a local to what follows them in their scope, and nothing before or after it", () => {
    expect(uses("fn f(u: P) -> f32 { return u.a; } fn g() -> f32 { return u.a; }")).toEqual(["declared", "bound", "free"]);
    // its own initialiser still reads the one outside
    expect(uses("fn f() { let u = u.a; g(u); }")).toEqual(["declared", "free", "bound"]);
    expect(uses("fn f() { if (x) { var u: f32 = 1.0; u += 1.0; } g(u); }")).toEqual(["declared", "bound", "free"]);
    expect(uses("fn f() { for (var u = 0u; u < 3u; u++) { g(u); } g(u); }")).toEqual(["declared", "bound", "bound", "bound", "free"]);
    expect(uses("fn f(@builtin(position) u: vec4f, v: vec2<f32>) { g(u); }")).toEqual(["declared", "bound"]);
  });

  it("sees a module's own declaration from anywhere in it", () => {
    for (const declared of ["const u = 1.0;", "fn u() {}", "struct u { a: f32 }", "alias u = f32;", "var<private> u: f32;", "@group(1) @binding(10) var u: sampler;"]) {
      expect(uses(`fn f() { g(u); }\n${declared}`), declared).toEqual(["global", "module"]);
    }
  });

  it("says which names stand in a conditional's branch, and keeps a local some branches declare apart from a module's own", () => {
    const code = "#ifdef A\nconst u = 1.0;\n#endif\nfn f() { g(u); }";
    expect(wgslNames(code).filter((n) => n.name === "u").map((n) => [n.use, n.branch])).toEqual([["module", true], ["global", false]]);
    expect(uses("const u = 1.0;\nfn f() {\n#ifdef A\n let u = 2.0;\n#endif\n g(u);\n}")).toEqual(["module", "declared", "conditional"]);
  });

  // Each: a place, the name in it, what it is there with a module-scope declaration of the same spelling beside it.
  const language: [string, string, string][] = [
    ["a built-in value", "fn f(@builtin(position) p: vec4f) {}", "position"],
    ["a built-in value with a trailing comma", "fn f(@builtin( position , ) p: vec4f) {}", "position"],
    ["an interpolation", "struct V { @location(0) @interpolate(flat, either) a: u32 }", "flat"],
    ["an interpolation's sampling", "struct V { @location(0) @interpolate(perspective, sample) a: f32 }", "sample"],
    ["a diagnostic's severity", "@diagnostic(off, derivative_uniformity) fn f() {}", "off"],
    ["a diagnostic's rule", "fn f() { if (x) @diagnostic(off, derivative_uniformity) { } }", "derivative_uniformity"],
    ["a diagnostic directive's rule", "diagnostic(off, derivative_uniformity);", "derivative_uniformity"],
    ["an extension", "enable f16;", "f16"],
    ["a language feature", "requires readonly_and_readwrite_storage_textures;", "readonly_and_readwrite_storage_textures"],
    ["an address space of a pointer", "fn f(p: ptr<function, f32>) {}", "function"],
    ["an access mode of a pointer", "fn f(p: ptr<storage, array<vec2<f32>, 4>, read_write>) {}", "read_write"],
    ["a texel format", "@group(1) @binding(9) var t: texture_storage_2d<rgba8unorm, write>;", "rgba8unorm"],
    ["a storage texture's access", "@group(1) @binding(9) var t: texture_storage_2d<rgba8unorm, write>;", "write"],
    ["an attribute", "@must_use fn f() {}", "must_use"],
  ];
  for (const [what, code, name] of language) {
    it(`knows the language's own name of ${what} from a declaration of the same spelling`, () => {
      expect(uses(`${code}\nconst ${name} = 1;\nfn g() { h(${name}); }`, name)).toEqual(["language", "module", "global"]);
    });
  }

  it("reads an attribute with a declaring keyword's name as an attribute", () => {
    expect(uses("@const fn u() {}\nfn g() { h(u()); }")).toEqual(["module", "global"]);
  });

  it("reads the numbers of the attributes that take one, and the type and the length in a template, as names of the text's", () => {
    for (const code of ["@workgroup_size(u, 1) fn f() {}", "struct S { @size(u) a: f32 }", "@group(u) @binding(u) var<uniform> s: S;", "@id(u) override o = 1.0;", "fn f(@location(u) a: f32) {}"]) {
      const found = uses(`${code}\nconst u = 1;`);
      expect(found.pop(), code).toBe("module");
      expect(new Set(found), code).toEqual(new Set(["global"]));
    }
    expect(uses("struct u { a: f32 }\nfn f(p: ptr<function, u>, q: ptr<storage, array<u, 2>, read>) { let a = array<u, 3>(); }")).toEqual(["module", "global", "global", "global"]);
    expect(uses("struct u { a: f32 }\nstruct T { u: u, b: vec2<u>, }")).toEqual(["module", "member", "global", "global"]);
  });

  it("reads a swizzle and a member as members, whatever the module declares", () => {
    expect(uses("const xy = 1.0;\nfn f(v: vec4f) { g(v.xy, v.zw . xy, (v).xy, a[0].xy, xy); }", "xy")).toEqual(["module", "member", "member", "member", "member", "global"]);
  });

  it("sees a type or a function of the language's that the text shadows", () => {
    expect(uses("struct f32 { a: i32 }\nfn g(a: f32) { let b = f32(1); }", "f32")).toEqual(["module", "global", "global"]);
    expect(uses("fn saturate(x: f32) -> f32 { return x; }\nfn g() { h(saturate(1.0)); }", "saturate")).toEqual(["module", "global"]);
  });

  it("reads a name whole, whatever letters it is written in", () => {
    expect(wgslNames("fn f() { let uniformsΔ = Δu + été.x; g(u\u200E, 变量, _u); }").map((n) => n.name)).toEqual(["f", "uniformsΔ", "Δu", "été", "x", "g", "u", "变量", "_u"]);
    expect(uses("// a comment ends at any line break of the language's\u2028 fn f() { g(u); }")).toEqual(["free"]);
  });

  it("knows a member from a name", () => {
    expect(uses("struct S { a: f32, @size(16) u: f32 } fn f(s: S) { g(s . u, S(u)); }")).toEqual(["member", "member", "free"]);
    expect(uses("struct S { a: f32 } fn f() { var u: S; u.a = 1.0; }")).toEqual(["declared", "bound"]);
  });

  it("reads no comment, and no number", () => {
    expect(uses("// u\n/* u /* u */ u */ fn f() { g(1u, 0x1u, 2.u); }")).toEqual([]);
  });

  it("follows each branch of a conditional, and says where a name is bound in one of them alone", () => {
    expect(uses("fn f() {\n#ifdef A\n let u = 1.0; g(u);\n#else\n g(u);\n#endif\n g(u);\n}")).toEqual(["declared", "bound", "free", "conditional"]);
    expect(uses("fn f() {\n#ifdef A\n let u = 1.0;\n#else\n let u = 2.0;\n#endif\n g(u);\n}")).toEqual(["declared", "declared", "bound"]);
    // declared either way, by the block's or by what is around it
    expect(uses("fn f(u: f32) {\n#ifdef A\n if (x) {\n let u = 1.0;\n#endif\n g(u);\n}")).toEqual(["declared", "declared", "bound"]);
    expect(uses("fn f(u: f32) { if (x) {\n#ifdef A\n let u = 1.0;\n#endif\n g(u); } }")).toEqual(["declared", "declared", "bound"]);
    expect(uses("fn f() {\n let u =\n#ifdef A\n 1.0;\n#else\n 2.0;\n#endif\n g(u);\n}")).toEqual(["declared", "bound"]);
    expect(uses("fn f() {\n#if defined(A)\n if (x) {\n#elif defined(B)\n if (y) {\n#else\n {\n#endif\n let u = 1.0;\n }\n g(u);\n}")).toEqual(["declared", "free"]);
  });

  it("replaces the names it is told to and leaves the rest of the text as it is", () => {
    const code = "fn f(a: f32) -> f32 { // a\n  return a + s.a + a2;\n}";
    expect(replaceNames(code, (n) => (n.name === "a" && n.use !== "member" ? "b" : null))).toBe("fn f(b: f32) -> f32 { // a\n  return b + s.a + a2;\n}");
  });
});
