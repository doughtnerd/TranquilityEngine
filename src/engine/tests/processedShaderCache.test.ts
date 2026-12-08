// ADR 0698: our patch to Babylon's effect processing (patches/@babylonjs+core+9.32.0.patch) remembers each effect's
// processed code for every engine, so a World entering play doesn't prepare again what the editor's World just did.
// Driven through `createEffect` on NullEngines given a stand-in shader processor (NullEngine has none), which counts
// its work and writes bindings into the processing context, as Babylon's WebGPU processors do.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
// @ts-expect-error `_ClearIncludeCache` is our patch's, not in Babylon's types
import { _ClearIncludeCache } from "@babylonjs/core/Engines/Processors/shaderProcessor.js";
// @ts-expect-error `_ClearProcessedCache` is our patch's, not in Babylon's types
import { _ClearProcessedCache } from "@babylonjs/core/Materials/effect.functions.js";
import { afterEach, describe, expect, it, vi } from "vitest";

interface Context {
  bindings: string[];
}

/** A NullEngine with a processor that counts its conversions and records bindings in each effect's context. */
function engineWithProcessor() {
  const engine = new NullEngine();
  const work = { conversions: 0 };
  const processor = {
    shaderLanguage: 0,
    postProcessor: (code: string, _defines: string[], isFragment: boolean, context: Context) => {
      work.conversions++;
      context.bindings.push(`${isFragment ? "fragment" : "vertex"}:${code.includes("FAST") ? "fast" : "slow"}`);
      return code;
    },
  };
  const contexts: Context[] = [];
  const e = engine as unknown as Record<string, unknown>;
  e._getShaderProcessor = () => processor;
  e._getShaderProcessingContext = () => ({ bindings: [] }) satisfies Context;
  const create = engine.createPipelineContext.bind(engine);
  e.createPipelineContext = (context: Context) => (contexts.push(context), create(context as never));
  const effect = (defines: string, processFinalCode?: (type: string, code: string) => string) =>
    engine.createEffect({ vertexSource: "#include<mycoTestPart>\nvoid main() {}", fragmentSource: "void main() {\n#ifdef FAST\nFAST\n#endif\n}" }, { attributes: [], uniformsNames: [], uniformBuffersNames: [], samplers: [], defines, fallbacks: null, onCompiled: null, onError: null, indexParameters: null, ...(processFinalCode ? { processFinalCode } : {}) }, engine);
  return { engine, work, contexts, effect };
}

describe("processed effects shared by every engine (ADR 0698)", () => {
  afterEach(() => {
    _ClearProcessedCache();
    _ClearIncludeCache();
    delete ShaderStore.IncludesShadersStore.mycoTestPart;
  });

  it("processes an effect once for every engine, giving each its own copy of the processing context", () => {
    ShaderStore.IncludesShadersStore.mycoTestPart = "float part;";
    const a = engineWithProcessor();
    const b = engineWithProcessor();
    try {
      const first = a.effect("#define FAST");
      expect(a.work.conversions).toBe(2); // the vertex and fragment stages
      const second = b.effect("#define FAST");
      expect(b.work.conversions).toBe(0); // the other engine's result
      expect(second.fragmentSourceCode).toBe(first.fragmentSourceCode);
      expect(second.vertexSourceCode).toBe(first.vertexSourceCode);
      expect(b.contexts.at(-1)).toEqual(a.contexts.at(-1));
      expect(b.contexts.at(-1)!.bindings).not.toBe(a.contexts.at(-1)!.bindings); // a copy: each effect may change its own
      expect(b.contexts.at(-1)!.bindings).toEqual(["vertex:slow", "fragment:fast"]);
    } finally {
      a.engine.dispose();
      b.engine.dispose();
    }
  });

  it("processes again for other defines, a changed include, or a final-code step it can't compare", () => {
    ShaderStore.IncludesShadersStore.mycoTestPart = "float part;";
    const a = engineWithProcessor();
    const b = engineWithProcessor();
    try {
      expect(a.effect("#define FAST").fragmentSourceCode).toContain("FAST");
      // The same source's parsed #if structure, evaluated for other defines (remembered too, by the text alone).
      expect(b.effect("#define SLOW").fragmentSourceCode).not.toContain("FAST");
      expect(b.work.conversions).toBe(2);
      ShaderStore.IncludesShadersStore.mycoTestPart = "float otherPart;"; // registered again with new content
      const c = engineWithProcessor();
      try {
        c.effect("#define FAST");
        expect(c.work.conversions).toBe(2);
        expect(c.effect("#define FAST\n#define X", (_type, code) => code).vertexSourceCode).toContain("otherPart");
        expect(c.work.conversions).toBe(4); // a `processFinalCode` function is never matched
      } finally {
        c.engine.dispose();
      }
    } finally {
      a.engine.dispose();
      b.engine.dispose();
    }
  });
});
