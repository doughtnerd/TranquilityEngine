#!/usr/bin/env node
/**
 * The material plugin move (ADR 0827 §2.4, §6.3; render core stages, task A11, seam T6): rewrites a material plugin
 * file from the `MycoMaterialPlugin` subclass form, where `getCustomCode` hands Babylon its injection entries, to the
 * contribution form, where `slotContribution()` returns the same code as a `SlotContribution` (slots, per-language
 * text, layers, reads) and `MycoMaterialPlugin` composes Babylon's entries from it (`slotInjections`). The text a plugin
 * gives each point does not change, nor does its order, so Babylon composes the same shader.
 *
 * The rule (what converts, and how):
 * - `getCustomCode(shaderType, shaderLanguage)` of a class that extends `MycoMaterialPlugin` is read once per language,
 *   `shaderLanguage` taken as `ShaderLanguage.WGSL`, then `ShaderLanguage.GLSL`, and its language tests folded
 *   (`const wgsl = shaderLanguage === ShaderLanguage.WGSL`, `wgsl ? a : b`, `lang`): what is left must be stage tests
 *   on `shaderType` (`if (shaderType !== "fragment") return null;`) and returns of object literals whose members are
 *   Babylon `CUSTOM_*` points (a slot each, `SLOT_OF_CUSTOM_POINT`) and spreads of `pbrInjections(lang, stage,
 *   {point: code}, {layer})` (a slot a point, same name). A const that doesn't depend on the language stays a statement
 *   of `slotContribution()`; one that does is inlined, folded for each language.
 * - Each slot's WGSL and GLSL code is its folded expression: written once (`wgsl` alone) when both are the same text,
 *   null for a language that has none. The two languages' slot lists are merged keeping each one's order.
 * - A lighting slot (`SLOTS[slot].half`) gets `reads`: the G-buffer and context fields whose Babylon spellings
 *   (`BABYLON_READS`) appear in the code, when the code is text the file spells (literals, its own string constants);
 *   otherwise the slot is written without `reads` and a `TODO(T6)` line, which the composer's lint refuses until a
 *   person declares them.
 * - Anything else (a helper that returns the entries, code changed after it is built, a "!" regular-expression key, a
 *   spread or member the rule doesn't know, a read the slot does not provide) leaves the file as it is: it needs a hand.
 *
 * Usage: `node tools/render-core-stages/movePlugin.mjs [--write] <file>...` (one file's result each; `--write` rewrites
 * a file that converts), or `node tools/render-core-stages/movePlugin.mjs --dry-run` (every file of the three lists in
 * `materialPluginLists.json`, nothing written: the counts). Plain Node (it reads `slots.ts` with Node's type stripping).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { GBUFFER_READS, SLOTS } from "../../src/engine/render/feature/slots.ts";
import { isMainModule } from "../isMainModule.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, "..", "..");
const SLOTS_MODULE = join(ROOT, "src", "engine", "render", "feature", "slots");

/** Babylon's `CUSTOM_*` points and the slot each is (`render/babylon/slotInjection.ts`, which the test checks this against). */
export const SLOT_OF_CUSTOM_POINT = {
  CUSTOM_VERTEX_DEFINITIONS: "vertex.definitions",
  CUSTOM_VERTEX_UPDATE_POSITION: "vertex.position",
  CUSTOM_VERTEX_UPDATE_WORLDPOS: "vertex.world",
  CUSTOM_VERTEX_MAIN_END: "vertex.end",
  CUSTOM_FRAGMENT_BEGIN: "fragment.top",
  CUSTOM_FRAGMENT_DEFINITIONS: "fragment.definitions",
  CUSTOM_FRAGMENT_MAIN_BEGIN: "fragment.begin",
  CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: "fragment.metallicRoughness",
  CUSTOM_FRAGMENT_BEFORE_LIGHTS: "fragment.beforeLights",
  CUSTOM_FRAGMENT_UPDATE_ALPHA: "fragment.alpha",
  CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: "fragment.beforeFinalColor",
  CUSTOM_FRAGMENT_BEFORE_FOG: "fragment.beforeFog",
  CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: "fragment.beforeOutput",
  CUSTOM_FRAGMENT_MAIN_END: "fragment.end",
};

/** Babylon's spellings of what lighting code reads, and the G-buffer or context field each is (`slots.ts`). */
export const BABYLON_READS = [
  [/\b(?:normalW|N)\b/, "normal_w"],
  [/\b(?:viewDirectionW|V)\b/, "view_dir"],
  [/\bsurfaceAlbedo\b/, "albedo"],
  [/\breflectivityOut\b/, "reflectivity"],
  [/\b(?:roughness|alphaG)\b/, "roughness"],
  [/\bmetallic\b/, "metallic"],
  [/\bvPositionW\b/, "pos_w"],
  [/\b(?:aoOut|ambientOcclusionColor)\b/, "occlusion"],
  [/\bfinalEmissive\b/, "emissive"],
  [/\bgl_FragCoord\b|\bfragmentInputs\.position\b/, "frag_coord"],
  [/\{X\}/, "index"],
  [/\bpreInfo\.L\b/, "dir"],
  [/\b(?:lightColor|diffuse\{X\})\b/, "color"],
  [/\bpreInfo\.attenuation\b/, "atten"],
  [/\bshadow\b/, "shadow"],
  [/\bpreInfo\.NdotL\b/, "ndl"],
  [/\b(?:diffuseBase|finalDiffuse|info\.diffuse)\b/, "diffuse"],
  [/\b(?:specularBase|finalSpecularScaled|info\.specular)\b/, "specular"],
  [/\b(?:finalIrradiance|environmentIrradiance)\b/, "env_irradiance"],
  [/\b(?:environmentRadiance|finalRadianceScaled)\b/, "env_radiance"],
  [/\benvironmentClearCoatRadiance\b/, "coat_radiance"],
  [/\bclearCoatNormalW\b/, "coat_normal"],
  [/\bclearCoatRoughness\b/, "coat_roughness"],
  [/\bareaLightDiffuse\b/, "area_diffuse"],
  [/\bareaLightSpecular\b/, "area_specular"],
  [/\bareaLightFresnel\b/, "area_fresnel"],
  [/\btranslucencyIntensity\b/, "translucency"],
  [/\brefractionIrradiance\b/, "transmitted"],
];

const LANGUAGES = ["wgsl", "glsl"];
const STAGES = ["vertex", "fragment"];
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

/** Thrown when the rule doesn't cover a file: its message is the reason. */
class NeedsHand extends Error {}
const hand = (reason) => {
  throw new NeedsHand(reason);
};

const isPluginClass = (node) => ts.isClassDeclaration(node) && (node.heritageClauses ?? []).some((h) => h.token === ts.SyntaxKind.ExtendsKeyword && h.types.some((t) => t.expression.getText() === "MycoMaterialPlugin"));

/** `node` and everything under it. */
function* walk(node) {
  yield node;
  for (const child of node.getChildren()) yield* walk(child);
}

/** The identifiers `node` reads (not member names or keys). */
function readsOf(node) {
  const names = new Set();
  for (const n of walk(node)) {
    if (!ts.isIdentifier(n)) continue;
    const p = n.parent;
    if (p && ts.isPropertyAccessExpression(p) && p.name === n) continue;
    if (p && ts.isPropertyAssignment(p) && p.name === n) continue;
    names.add(n.text);
  }
  return names;
}

/** A comparable constant: a string literal's text or `ShaderLanguage.X`; else null. */
function constant(node) {
  if (ts.isStringLiteralLike(node)) return `"${node.text}"`;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "ShaderLanguage") return `ShaderLanguage.${node.name.text}`;
  return null;
}

const bool = (node) => (node.kind === ts.SyntaxKind.TrueKeyword ? true : node.kind === ts.SyntaxKind.FalseKeyword ? false : null);
const literal = (value) => (value ? ts.factory.createTrue() : ts.factory.createFalse());
const unparen = (node) => (ts.isParenthesizedExpression(node) ? unparen(node.expression) : node);

/** Parentheses dropped around what never needs them (a literal, a name, a member, a call, an object, a template). */
function simplified(paren) {
  const inner = unparen(paren);
  const bare = bool(inner) !== null || ts.isStringLiteralLike(inner) || ts.isIdentifier(inner) || ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner) || ts.isCallExpression(inner) || ts.isObjectLiteralExpression(inner) || ts.isTemplateExpression(inner) || ts.isNumericLiteral(inner);
  return bare ? inner : paren;
}

/** Whether a folded value is a constant: a boolean, string, number or `ShaderLanguage` member. */
const foldsToConstant = (node) => {
  const n = unparen(node);
  return bool(n) !== null || constant(n) !== null || ts.isNumericLiteral(n);
};

/** The language-dependent const `name`'s initializer folded for `lang` (once). */
function folded(name, ctx, lang) {
  const key = `${name}@${lang}`;
  if (!ctx.folded.has(key)) ctx.folded.set(key, fold(ctx.langConsts.get(name), ctx, lang));
  return ctx.folded.get(key);
}

/** The name the language-dependent const `name` has in `slotContribution()` for `lang`: `codeWgsl`, `codeGlsl`. */
function hoistedName(name, ctx, lang) {
  let out = `${name}${lang === "wgsl" ? "Wgsl" : "Glsl"}`;
  while (new RegExp(`\\b${out}\\b`).test(ctx.fileText)) out += "_";
  return out;
}

/**
 * `node` with the language fixed: `language` (the method's parameter) becomes `ShaderLanguage.WGSL` or `.GLSL`, each
 * language-dependent const its initializer (folded likewise), and comparisons of constants, `!`, `&&`, `||` and `?:`
 * over the results are folded.
 */
function fold(node, ctx, lang) {
  const visit = (n) => {
    if (ts.isIdentifier(n)) {
      const original = ts.getOriginalNode(n);
      const p = original.parent;
      const isName = p && ((ts.isPropertyAccessExpression(p) && p.name === original) || (ts.isPropertyAssignment(p) && p.name === original));
      if (!isName && p && ts.isShorthandPropertyAssignment(p) && (n.text === ctx.language || ctx.langConsts.has(n.text))) hand(`a shorthand member reads "${n.text}", which depends on the language`);
      if (!isName && n.text === ctx.language) return ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier("ShaderLanguage"), lang === "wgsl" ? "WGSL" : "GLSL");
      if (!isName && ctx.langConsts.has(n.text)) {
        const value = folded(n.text, ctx, lang);
        // A const whose value in the language is a constant is inlined; any other gets a const of its own a language.
        return foldsToConstant(value) ? simplified(ts.factory.createParenthesizedExpression(value)) : ts.factory.createIdentifier(hoistedName(n.text, ctx, lang));
      }
      return n;
    }
    const v = ts.visitEachChild(n, visit, undefined);
    if (ts.isParenthesizedExpression(v)) return simplified(v);
    if (ts.isPrefixUnaryExpression(v) && v.operator === ts.SyntaxKind.ExclamationToken) {
      const b = bool(unparen(v.operand));
      if (b !== null) return literal(!b);
    }
    if (ts.isBinaryExpression(v)) {
      const op = v.operatorToken.kind;
      const l = unparen(v.left), r = unparen(v.right);
      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
        const a = constant(l), b = constant(r);
        if (a !== null && b !== null) return literal((a === b) === (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken));
      }
      if (op === ts.SyntaxKind.QuestionQuestionToken && constant(l) !== null) return l;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
        const a = bool(l), b = bool(r);
        const and = op === ts.SyntaxKind.AmpersandAmpersandToken;
        if (a !== null) return a === and ? r : literal(a);
        if (b !== null && b === and) return l;
      }
    }
    if (ts.isConditionalExpression(v)) {
      const b = bool(unparen(v.condition));
      if (b !== null) return b ? v.whenTrue : v.whenFalse;
    }
    return v;
  };
  const result = ts.transform(node, [() => visit]);
  const out = result.transformed[0];
  return out;
}

/** The printed text of `node`. */
const print = (node, sf) => printer.printNode(ts.EmitHint.Expression, node, sf);

/** A stage test `shaderType === "x"` / `!==`: the stages its true branch covers, or null if it is no stage test. */
function stageTest(cond, ctx) {
  const c = unparen(cond);
  if (!ts.isBinaryExpression(c)) return null;
  const op = c.operatorToken.kind;
  const eq = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
  const ne = op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!eq && !ne) return null;
  const [id, lit] = ts.isIdentifier(c.left) ? [c.left, c.right] : [c.right, c.left];
  if (!ts.isIdentifier(id) || id.text !== ctx.stage || !ts.isStringLiteralLike(lit)) return null;
  return new Set(STAGES.filter((s) => (s === lit.text) === eq));
}

/** The return statement a branch is, or null. */
function returnOf(stmt) {
  if (ts.isReturnStatement(stmt)) return stmt;
  if (ts.isBlock(stmt) && stmt.statements.length === 1 && ts.isReturnStatement(stmt.statements[0])) return stmt.statements[0];
  return null;
}

/** What `getCustomCode` returns in `lang`: each return's folded expression and the stages it serves. */
function returnsIn(statements, ctx, lang) {
  let domain = new Set(STAGES);
  const out = [];
  const add = (stages, expr) => {
    // `shaderType === "x" ? a : b`: a for the stages the test covers, b for the rest.
    const e = unparen(expr);
    const split = ts.isConditionalExpression(e) ? stageTest(e.condition, ctx) : null;
    if (split) {
      add(new Set([...stages].filter((s) => split.has(s))), e.whenTrue);
      add(new Set([...stages].filter((s) => !split.has(s))), e.whenFalse);
    } else if (stages.size > 0) out.push({ stages, expr });
  };
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) continue; // read before (ctx)
    if (ts.isIfStatement(stmt)) {
      if (stmt.elseStatement) hand("an if with an else in getCustomCode");
      const ret = returnOf(stmt.thenStatement);
      if (!ret) hand("an if in getCustomCode that does more than return");
      const stages = stageTest(stmt.expression, ctx);
      if (stages) {
        if (ret.expression) add(new Set([...domain].filter((s) => stages.has(s))), fold(ret.expression, ctx, lang));
        domain = new Set([...domain].filter((s) => !stages.has(s)));
        continue;
      }
      if (readsOf(stmt.expression).has(ctx.stage)) hand("a condition on the shader stage the rule doesn't read");
      const b = bool(unparen(fold(stmt.expression, ctx, lang)));
      if (b === null) hand(`a condition that isn't on the stage or the language: ${stmt.expression.getText()}`);
      if (b) {
        if (ret.expression) add(domain, fold(ret.expression, ctx, lang));
        return out;
      }
      continue;
    }
    const ret = returnOf(stmt);
    if (ret) {
      if (ret.expression) add(domain, fold(ret.expression, ctx, lang));
      return out;
    }
    hand(`a statement the rule doesn't read in getCustomCode: ${stmt.getText().split("\n")[0]}`);
  }
  return out;
}

/** The initializer of the module-level const `name` in `sf`, or null. */
function moduleConst(name, sf) {
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of stmt.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return d.initializer;
  }
  return null;
}

/**
 * A return value or spread read through the file's own constants: `CODE.wgsl`, `CODE["wgsl"]`, `FIXES`, when the
 * constant is an object literal or a `pbrInjections` call (the module built the entries once; the contribution builds
 * the same text when asked). Anything else as it is.
 */
function moduleValue(node, sf) {
  const n = unparen(node);
  const usable = (v) => v && (ts.isObjectLiteralExpression(unparen(v)) || (ts.isCallExpression(unparen(v)) && unparen(v).expression.getText?.() === "pbrInjections"));
  if (ts.isIdentifier(n)) {
    const v = moduleConst(n.text, sf);
    return usable(v) ? moduleValue(v, sf) : n;
  }
  const member = ts.isPropertyAccessExpression(n) ? n.name.text : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(unparen(n.argumentExpression)) ? unparen(n.argumentExpression).text : null;
  if (member !== null && ts.isIdentifier(unparen(n.expression))) {
    const v = moduleConst(unparen(n.expression).text, sf);
    const obj = v && unparen(v);
    if (obj && ts.isObjectLiteralExpression(obj)) {
      const p = obj.properties.find((q) => ts.isPropertyAssignment(q) && q.name.getText().replace(/^["']|["']$/g, "") === member);
      if (p && usable(p.initializer)) return moduleValue(p.initializer, sf);
    }
  }
  return n;
}

/** The slots a folded return value gives, in order: `{ slot, layer, value }`. */
function entriesOf(expr, stages, lang, sf) {
  let e = moduleValue(unparen(expr), sf);
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "pbrInjections") e = ts.factory.createObjectLiteralExpression([ts.factory.createSpreadAssignment(e)]);
  if (e.kind === ts.SyntaxKind.NullKeyword) return [];
  if (ts.isConditionalExpression(e)) hand(`a return that depends on something besides the language: ${print(e.condition, sf)}`);
  if (!ts.isObjectLiteralExpression(e)) hand(`getCustomCode returns what a helper builds (${print(e, sf).slice(0, 60)}): the entries are not in the file`);
  const out = [];
  for (const m of e.properties) {
    if (ts.isPropertyAssignment(m)) {
      const name = ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : null;
      if (name === null) hand("a computed key in getCustomCode's entries");
      const slot = SLOT_OF_CUSTOM_POINT[name];
      if (!slot) hand(name.startsWith("!") ? `a regular-expression key of its own ("${name.slice(0, 40)}"): no slot` : `the point "${name}", which no slot is`);
      if (!stages.has(SLOTS[slot].stage)) continue; // Babylon finds no such point in this stage either
      out.push({ slot, layer: 0, value: m.initializer });
      continue;
    }
    if (ts.isSpreadAssignment(m)) {
      const s = moduleValue(unparen(m.expression), sf);
      if (ts.isObjectLiteralExpression(s)) {
        out.push(...entriesOf(s, stages, lang, sf));
        continue;
      }
      if (ts.isCallExpression(s) && ts.isIdentifier(s.expression) && s.expression.text === "pbrInjections") {
        const [langArg, stageArg, points, options] = s.arguments;
        const l = langArg && unparen(langArg);
        if (!l || !ts.isStringLiteralLike(l) || l.text !== lang) hand(`pbrInjections' language isn't the plugin's (${langArg ? print(langArg, sf) : "none"})`);
        if (!stageArg || !ts.isStringLiteralLike(stageArg)) hand("pbrInjections' stage isn't a literal");
        if (!points || !ts.isObjectLiteralExpression(unparen(points))) hand("pbrInjections' points aren't an object literal");
        let layer = 0;
        if (options) {
          const o = unparen(options);
          if (!ts.isObjectLiteralExpression(o) || o.properties.length !== 1 || !ts.isPropertyAssignment(o.properties[0]) || o.properties[0].name.getText() !== "layer" || !ts.isNumericLiteral(o.properties[0].initializer)) hand("pbrInjections' options aren't a literal layer");
          layer = Number(o.properties[0].initializer.text);
        }
        if (!stages.has(stageArg.text)) continue;
        for (const p of unparen(points).properties) {
          if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) out.push({ slot: p.name.text, layer, value: p.initializer });
          else if (ts.isShorthandPropertyAssignment(p)) out.push({ slot: p.name.text, layer, value: p.name });
          else hand("a pbrInjections point the rule doesn't read");
          if (!(out.at(-1).slot in SLOTS)) hand(`pbrInjections' point "${out.at(-1).slot}", which no slot is`);
        }
        continue;
      }
      hand(`a spread the rule doesn't know: ...${print(s, sf).slice(0, 60)}`);
    }
    hand("a member of getCustomCode's entries the rule doesn't read");
  }
  // `undefined` code: pbrInjections skips it, so the slot has none in this language.
  return out.filter((x) => !(ts.isIdentifier(unparen(x.value)) && unparen(x.value).text === "undefined"));
}

/** Merge each language's slot list, keeping both orders; a slot in one language only gets null in the other. */
function merge(wgsl, glsl) {
  const key = (x) => `${x.slot}@${x.layer}`;
  for (const list of [wgsl, glsl]) if (new Set(list.map(key)).size !== list.length) hand("the same slot twice at one layer");
  const out = [];
  let i = 0, j = 0;
  while (i < wgsl.length || j < glsl.length) {
    const w = wgsl[i], g = glsl[j];
    if (w && g && key(w) === key(g)) {
      out.push({ slot: w.slot, layer: w.layer, wgsl: w.value, glsl: g.value });
      i++, j++;
    } else if (w && !glsl.slice(j).some((x) => key(x) === key(w))) {
      out.push({ slot: w.slot, layer: w.layer, wgsl: w.value, glsl: null });
      i++;
    } else if (g && !wgsl.slice(i).some((x) => key(x) === key(g))) {
      out.push({ slot: g.slot, layer: g.layer, wgsl: null, glsl: g.value });
      j++;
    } else hand("the two languages give their slots in different orders");
  }
  return out;
}

/** The text a code expression spells, if the file spells it all (literals and its own string constants); else null. */
function spelled(node, sf, seen = new Set()) {
  const n = unparen(node);
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isTemplateExpression(n)) {
    let text = n.head.text;
    for (const span of n.templateSpans) {
      const inner = spelled(span.expression, sf, seen);
      if (inner === null) return null;
      text += inner + span.literal.text;
    }
    return text;
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = spelled(n.left, sf, seen), b = spelled(n.right, sf, seen);
    return a === null || b === null ? null : a + b;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const parts = n.properties.map((p) => (ts.isPropertyAssignment(p) ? spelled(p.initializer, sf, seen) : null));
    return parts.includes(null) ? null : parts.join("\n");
  }
  if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "join" && ts.isArrayLiteralExpression(unparen(n.expression.expression))) {
    const parts = unparen(n.expression.expression).elements.map((e) => spelled(e, sf, seen));
    return parts.includes(null) ? null : parts.join("\n");
  }
  if (ts.isIdentifier(n) && !seen.has(n.text)) {
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === n.text && d.initializer && stmt.declarationList.flags & ts.NodeFlags.Const) return spelled(d.initializer, sf, new Set([...seen, n.text]));
      }
    }
  }
  return null;
}

/** The fields a lighting slot's code reads, by Babylon's spellings; null when the file doesn't spell the code. */
function inferReads(entry, sf) {
  const texts = [entry.wgsl, entry.glsl].filter((v) => v !== null).map((v) => spelled(v, sf));
  if (texts.includes(null)) return null;
  const reads = [];
  for (const [re, field] of BABYLON_READS) if (texts.some((t) => re.test(t))) reads.push(field);
  return reads;
}

/** The text of one converted `getCustomCode`: `slotContribution()`. */
function contributionMethod(method, sf, notes) {
  const [stageParam, languageParam] = method.parameters.map((p) => p.name.getText());
  if (!method.body) hand("getCustomCode has no body");
  const ctx = { stage: stageParam ?? "\0", language: languageParam ?? "\0", langConsts: new Map(), folded: new Map(), fileText: sf.text };
  const kept = [];
  for (const stmt of method.body.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    if (!(stmt.declarationList.flags & ts.NodeFlags.Const)) hand("a let or var in getCustomCode");
    for (const d of stmt.declarationList.declarations) {
      const reads = d.initializer ? readsOf(d.initializer) : new Set();
      if (reads.has(ctx.stage)) hand("a const in getCustomCode that depends on the shader stage");
      const lang = reads.has(ctx.language) || [...ctx.langConsts.keys()].some((k) => reads.has(k));
      if (lang) {
        if (!ts.isIdentifier(d.name)) hand("a destructured const that depends on the language");
        ctx.langConsts.set(d.name.text, d.initializer);
      } else kept.push(stmt);
    }
  }
  // Statements after the const reads that touch a const (code[point] = ...) are refused by returnsIn.
  const perLanguage = {};
  for (const lang of LANGUAGES) {
    const returns = returnsIn(method.body.statements, ctx, lang);
    perLanguage[lang] = returns.flatMap((r) => entriesOf(r.expr, r.stages, lang, sf));
  }
  const slots = merge(perLanguage.wgsl, perLanguage.glsl);
  if (slots.length === 0) hand("getCustomCode gives no code the rule can read");
  const lines = [];
  for (const s of slots) {
    const w = s.wgsl === null ? "null" : print(s.wgsl, sf);
    const g = s.glsl === null ? "null" : print(s.glsl, sf);
    const parts = [`slot: "${s.slot}"`, `wgsl: ${w}`];
    if (g !== w) parts.push(`glsl: ${g}`);
    if (s.layer) parts.push(`layer: ${s.layer}`);
    if (SLOTS[s.slot].half === "lighting") {
      const reads = inferReads(s, sf);
      if (reads === null) {
        notes.readsToDeclare.push(s.slot);
        lines.push(`        // TODO(T6): declare reads (lighting slot "${s.slot}": the G-buffer's and the slot's own fields)`);
      } else {
        const provided = new Set([...GBUFFER_READS, ...(SLOTS[s.slot].context ?? [])]);
        const outside = reads.filter((r) => !provided.has(r));
        if (outside.length) hand(`lighting slot "${s.slot}" reads ${outside.join(", ")}, which it does not provide`);
        parts.push(`reads: [${reads.map((r) => `"${r}"`).join(", ")}]`);
        notes.readsInferred.push(s.slot);
      }
    }
    lines.push(`        { ${parts.join(", ")} },`);
  }
  const indent = "    ";
  // The language-dependent consts the slots name (`codeWgsl`), and those they name in turn, in declaration order.
  const hoisted = [...ctx.langConsts.keys()].flatMap((name) => LANGUAGES.map((lang) => ({ name, lang, as: hoistedName(name, ctx, lang) })));
  const needed = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    const text = [lines.join("\n"), ...hoisted.filter((h) => needed.has(h.as)).map((h) => print(folded(h.name, ctx, h.lang), sf))].join("\n");
    for (const h of hoisted) if (!needed.has(h.as) && new RegExp(`\\b${h.as}\\b`).test(text)) needed.add(h.as), (grew = true);
  }
  const hoistedText = hoisted.filter((h) => needed.has(h.as)).map((h) => `${indent}const ${h.as} = ${print(folded(h.name, ctx, h.lang), sf)};\n`).join("");
  const keptText = kept.map((k) => `${indent}${k.getText()}\n`).join("") + hoistedText;
  return `override slotContribution(): SlotContribution {\n${keptText}${indent}return {\n${indent}  owner: this.name,\n${indent}  slots: [\n${lines.join("\n")}\n${indent}  ],\n${indent}};\n  }`;
}

/** `text` with now-unused names dropped from its imports and the `SlotContribution` import added. */
function fixImports(text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const body = text.slice(sf.statements.filter((s) => ts.isImportDeclaration(s)).at(-1)?.end ?? 0);
  const used = (name) => new RegExp(`\\b${name}\\b`).test(body);
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || stmt.importClause.name) continue;
    const from = stmt.moduleSpecifier.text;
    if (!/pbrInjection$|shaderLanguage\.js$/.test(from)) continue;
    const keep = named.elements.filter((e) => used(e.name.text));
    if (keep.length === named.elements.length) continue;
    const replacement = keep.length === 0 ? "" : `import ${stmt.importClause.isTypeOnly ? "type " : ""}{ ${keep.map((e) => e.getText()).join(", ")} } from "${from}";`;
    const lineEnd = keep.length === 0 ? (/^\r?\n/.exec(text.slice(stmt.end))?.[0].length ?? 0) : 0; // a removed import takes its line
    edits.push({ start: stmt.getStart(), end: stmt.end + lineEnd, text: replacement });
  }
  const pruned = apply(text, edits);
  const after = ts.createSourceFile(file, pruned, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const end = after.statements.filter((s) => ts.isImportDeclaration(s)).at(-1)?.end ?? 0;
  let rel = relative(dirname(file), SLOTS_MODULE).split(sep).join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return apply(pruned, [{ start: end, end, text: `\nimport type { SlotContribution } from "${rel}";` }]);
}

const apply = (text, edits) => edits.sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), text);

/**
 * One file through the rule. `status`: "clean" (converted, nothing left to do), "reads" (converted; a lighting slot's
 * reads to declare by hand), "hand" (the rule doesn't cover it: unchanged), "none" (no `getCustomCode` to move: a
 * plugin without shader code, or a file that only names the class). `output` is the new text when it converted.
 */
export function convert(text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const methods = [];
  for (const node of walk(sf)) {
    if (!isPluginClass(node)) continue;
    for (const m of node.members) if (ts.isMethodDeclaration(m) && m.name.getText() === "getCustomCode") methods.push(m);
  }
  if (methods.length === 0) return { status: "none", reasons: [], readsToDeclare: [], readsInferred: [] };
  const notes = { readsToDeclare: [], readsInferred: [] };
  const edits = [];
  try {
    for (const m of methods) edits.push({ start: m.getStart(), end: m.end, text: contributionMethod(m, sf, notes) });
  } catch (e) {
    if (e instanceof NeedsHand) return { status: "hand", reasons: [e.message], ...notes };
    throw e;
  }
  const lf = fixImports(apply(text, edits), file).replace(/\r\n/g, "\n");
  const output = text.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf; // the file's own line ends
  return { status: notes.readsToDeclare.length ? "reads" : "clean", reasons: [], output, ...notes };
}

/** The three lists of seam T6 (`materialPluginLists.json`). */
export function readLists() {
  return JSON.parse(readFileSync(join(here, "materialPluginLists.json"), "utf8"));
}

/** The tasks the lists are for. */
export const TASKS = ["A12", "A13", "A14"];

/** The adapter itself: on A14's list (its row ends the class's use outside the adapter), never dealt. */
export const ADAPTER = "src/engine/render/babylon/mycoMaterialPlugin.ts";

/**
 * Files that go on one list together: one changes code the other reads at the same point (hair turns the cut-out's
 * alpha test off), or one is the other's half (a decal's surface, terrain's details, an impostor's baker, the two
 * vertex pulls, the 2D lights' quads).
 */
export const FAMILIES = [
  ["hairMaterial.ts", "cutout.ts"],
  ["decals.ts", "decalSurface.ts"],
  ["terrain/terrainMaterial.ts", "terrain/detailMaterial.ts"],
  ["impostorMaterial.ts", "previews/impostorBaker.ts"],
  ["clusterVertexPull.ts", "crowdVertexPull.ts"],
  ["lights2DMaterial.ts", "layeredQuads.ts"],
].map((f) => f.map((name) => `src/engine/render/babylon/${name}`));

/** How much harder a file is than its lines, by its dry-run status. */
export const DIFFICULTY = { none: 0.25, clean: 1, reads: 1.5, hand: 2.5 };

/**
 * The rule that puts a file on a list: each file's weight is its lines times its difficulty (`DIFFICULTY`, from the
 * move script's dry run); families (`FAMILIES`) are dealt as one; heaviest first, each family goes to the list with the
 * least weight so far (ties to the earlier task). The adapter goes on A14's list beforehand.
 */
export function makeLists(files) {
  const entries = new Map();
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const status = file === ADAPTER ? "adapter" : convert(text, join(ROOT, file)).status;
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    entries.set(file, { file, lines, status, weight: file === ADAPTER ? 0 : Math.round(lines * DIFFICULTY[status]) });
  }
  const groups = [];
  const grouped = new Set();
  for (const family of FAMILIES) {
    const members = family.filter((f) => entries.has(f));
    if (members.length) groups.push(members), members.forEach((m) => grouped.add(m));
  }
  for (const file of entries.keys()) if (!grouped.has(file) && file !== ADAPTER) groups.push([file]);
  const weightOf = (g) => g.reduce((s, f) => s + entries.get(f).weight, 0);
  groups.sort((a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0]));
  const lists = Object.fromEntries(TASKS.map((t) => [t, []]));
  const totals = Object.fromEntries(TASKS.map((t) => [t, 0]));
  if (entries.has(ADAPTER)) lists.A14.push(entries.get(ADAPTER));
  for (const g of groups) {
    const task = TASKS.reduce((best, t) => (totals[t] < totals[best] ? t : best), TASKS[0]);
    lists[task].push(...g.map((f) => entries.get(f)));
    totals[task] += weightOf(g);
  }
  for (const t of TASKS) lists[t].sort((a, b) => a.file.localeCompare(b.file));
  return { lists, totals };
}

function main(argv) {
  const write = argv.includes("--write");
  if (argv.includes("--make-lists")) {
    // The files at the wave's base: every source file naming the class, but the adapter's own new files.
    const files = argv.filter((a) => !a.startsWith("--"));
    const { lists, totals } = makeLists(files);
    const data = {
      about: "Seam T6 (render core stages, plan section 8): the 43 files that name MycoMaterialPlugin, in three disjoint lists for tasks A12, A13 and A14. Written by `node tools/render-core-stages/movePlugin.mjs --make-lists <files>`; the rule is makeLists' in that script.",
      rule: "A file's weight is its lines times its difficulty by the move script's dry run (none 0.25, clean 1, reads 1.5, hand 2.5). Families (a file and the one whose code it changes at the same point, or its other half) are dealt as one. Heaviest first, each goes to the list with the least weight so far, ties to the earlier task. mycoMaterialPlugin.ts, the adapter, is on A14's list: its row ends the class's use outside the adapter.",
      totals,
      lists,
    };
    writeFileSync(join(here, "materialPluginLists.json"), `${JSON.stringify(data, null, 2)}\n`);
    console.log(TASKS.map((t) => `${t}: ${lists[t].length} files, weight ${totals[t]}`).join("\n"));
    return;
  }
  if (argv.includes("--dry-run")) {
    const lists = readLists();
    const totals = {};
    for (const [task, files] of Object.entries(lists.lists)) {
      for (const entry of files) {
        const r = convert(readFileSync(join(ROOT, entry.file), "utf8"), join(ROOT, entry.file));
        totals[r.status] = (totals[r.status] ?? 0) + 1;
        console.log(`${task}\t${r.status}\t${entry.file}${r.reasons.length ? `\t${r.reasons.join("; ")}` : ""}${r.readsToDeclare.length ? `\treads to declare: ${r.readsToDeclare.join(", ")}` : ""}`);
      }
    }
    console.log(Object.entries(totals).map(([k, v]) => `${k} ${v}`).join(", "));
    return;
  }
  for (const file of argv.filter((a) => !a.startsWith("--"))) {
    const r = convert(readFileSync(file, "utf8"), file);
    console.log(`${r.status}\t${file}${r.reasons.length ? `\t${r.reasons.join("; ")}` : ""}`);
    if (write && r.output) writeFileSync(file, r.output);
  }
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2));
