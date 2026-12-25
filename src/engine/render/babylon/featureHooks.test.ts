// ADR 0827 stage (a), task A2's acceptance: no Babylon type in a hook signature. The hooks that carry drawables or
// views (`casters`, `fit`, `fitView`, `prepareViews`, `afterPlan`, `drawn`) take on the Babylon backend exactly the
// types they take in the render interface (`render/feature/host.ts`), and nothing reachable from their signatures is
// declared by Babylon: the backend resolves ids to meshes and views to cameras itself (`drawableIds.ts`,
// `featureViews.ts`, `featureSet.ts`).
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { RenderFeature } from "../feature/host";
import type { BabylonFeature } from "./feature";

const HOOKS = ["casters", "fit", "fitView", "prepareViews", "afterPlan", "drawn"] as const;
const here = dirname(fileURLToPath(import.meta.url));
const RENDER_DIR = resolve(here, "..").replace(/\\/g, "/");

/**
 * Every Babylon declaration reachable from `BabylonFeature[hook]`'s type, as `hook: Name` lines: the walk enters the
 * types the render folder declares (the hook's views, drawings, plans) and stops at any other (a Component, a typed
 * array), noting those Babylon declares.
 */
function babylonTypesInHooks(): string[] {
  const file = resolve(here, "feature.ts");
  const program = ts.createProgram([file], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, noEmit: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const feature = source.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "BabylonFeature");
  if (!feature) throw new Error("feature.ts declares no BabylonFeature");
  const found: string[] = [];
  const featureType = checker.getTypeAtLocation(feature.name);
  for (const hook of HOOKS) {
    const property = featureType.getProperty(hook);
    if (!property) throw new Error(`BabylonFeature has no \`${hook}\` hook`);
    const seen = new Set<ts.Type>();
    const visit = (type: ts.Type): void => {
      if (seen.has(type)) return;
      seen.add(type);
      if (type.isUnionOrIntersection()) return type.types.forEach(visit);
      const symbol = type.aliasSymbol ?? type.getSymbol();
      const declared = symbol?.declarations?.[0]?.getSourceFile().fileName.replace(/\\/g, "/") ?? "";
      if (declared.includes("/@babylonjs/")) return void found.push(`${hook}: ${symbol!.getName()}`);
      for (const argument of checker.getTypeArguments(type as ts.TypeReference) ?? []) visit(argument);
      for (const argument of type.aliasTypeArguments ?? []) visit(argument);
      if (declared && !declared.startsWith(RENDER_DIR) && !declared.includes("/typescript/lib/")) return; // another module's type: a leaf
      for (const signature of type.getCallSignatures()) {
        for (const parameter of signature.getParameters()) visit(checker.getTypeOfSymbol(parameter));
        visit(signature.getReturnType());
      }
      if (declared.startsWith(RENDER_DIR)) for (const member of type.getProperties()) visit(checker.getTypeOfSymbol(member));
    };
    visit(checker.getNonNullableType(checker.getTypeOfSymbol(property)));
  }
  return found;
}

describe("the Babylon backend's hook signatures (ADR 0827 A2)", () => {
  it("are the render interface's own", () => {
    expectTypeOf<BabylonFeature["casters"]>().toEqualTypeOf<RenderFeature["casters"]>();
    expectTypeOf<BabylonFeature["fit"]>().toEqualTypeOf<RenderFeature["fit"]>();
    expectTypeOf<BabylonFeature["fitView"]>().toEqualTypeOf<RenderFeature["fitView"]>();
    expectTypeOf<BabylonFeature["prepareViews"]>().toEqualTypeOf<RenderFeature["prepareViews"]>();
    expectTypeOf<BabylonFeature["afterPlan"]>().toEqualTypeOf<RenderFeature["afterPlan"]>();
    expectTypeOf<BabylonFeature["drawn"]>().toEqualTypeOf<RenderFeature["drawn"]>();
  });

  it("reach no Babylon type", () => {
    expect(babylonTypesInHooks()).toEqual([]);
  }, 60_000);
});
