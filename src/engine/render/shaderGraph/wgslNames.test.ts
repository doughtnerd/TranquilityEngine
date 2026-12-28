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
      expect(uses(`fn f() { g(u); }\n${declared}`), declared).toEqual(["bound", "module"]);
    }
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
