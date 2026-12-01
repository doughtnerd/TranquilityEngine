// What a source file imports, read from TypeScript's syntax tree. The dependency graph (graph.mjs) and the e2e build's
// input guard (scripts/e2eBuildInputs.test.mjs) read imports through it.
//
// A regex is not enough: it matched `import("./x")` in comments, prose and code templates, adding edges that don't
// exist, and a quote in a comment could swallow the real import after it. `ts.preProcessFile` is no better: it misses
// `export * as ns from`.
import ts from "typescript";

/**
 * The module specifiers `text` imports (`import`, `export … from`, `import()`, `require()`, `import("./x").T` types,
 * `declare module "./x"` augmentations), the patterns its `import.meta.glob(…)` calls name, and the files its
 * `new URL("./x", import.meta.url)` expressions name (`urls`). `path` picks the parser:
 * `.tsx` as TSX, `.js`/`.mjs` as JavaScript, `.svelte` by its `<script>` blocks, anything else as TypeScript.
 */
export function moduleReferences(path, text) {
  const isSvelte = path.endsWith(".svelte");
  const src = isSvelte ? [...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n") : text;
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.(m?js)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile(isSvelte ? `${path}.ts` : path, src, ts.ScriptTarget.Latest, false, kind);
  const specifiers = [];
  const globs = [];
  const urls = [];
  const literal = (node, out = specifiers) => (node && ts.isStringLiteralLike(node) ? out.push(node.text) : undefined);
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) literal(node.moduleReference.expression);
    else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) literal(node.name);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literal(node.argument.literal);
    else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = node.expression;
      const [first] = node.arguments;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) literal(first);
      else if (ts.isPropertyAccessExpression(callee) && callee.name.text === "glob" && ts.isMetaProperty(callee.expression)) {
        for (const pattern of ts.isArrayLiteralExpression(first) ? first.elements : [first]) literal(pattern, globs);
      }
    }
    else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.length === 2) {
      const [first, base] = node.arguments;
      if (ts.isPropertyAccessExpression(base) && base.name.text === "url" && ts.isMetaProperty(base.expression)) literal(first, urls);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { specifiers, globs, urls };
}
