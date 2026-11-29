// Saved JSON text has one writer, `formatJson` (ADR 0498, 0500). This keeps new copies of its layout from appearing:
// no source outside `jsonText.ts` writes `JSON.stringify(x, null, 2)` followed by a newline (`` `${…}\n` `` or `+ "\n"`).
// Tests, stories and the navigation code (frozen until its upstream merge) aren't scanned.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const SRC = join(__dirname, "../..");
const SKIPPED = [/^engine\/core\/jsonText\.ts$/, /^engine\/nav\//, /^plugins\/navigation\//, /^nav-cli\//];

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec|stories)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

/** The index of the parenthesis closing the one at `open`, skipping string and template contents, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Each `JSON.stringify(…, null, 2)` in `text` that a newline follows, as its line number. */
function copies(text: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf("JSON.stringify("); at >= 0; at = text.indexOf("JSON.stringify(", at + 1)) {
    const open = at + "JSON.stringify".length;
    const close = closing(text, open);
    if (close < 0) continue;
    if (!/,\s*null,\s*2,?\s*$/.test(text.slice(open + 1, close))) continue;
    if (/^(\}\\n`|\s*\+\s*["'`]\\n)/.test(text.slice(close + 1, close + 12))) out.push(text.slice(0, at).split("\n").length);
  }
  return out;
}

it("writes saved JSON text only through formatJson", () => {
  const found = sources(SRC).flatMap((file) => {
    const path = relative(SRC, file).replaceAll("\\", "/");
    if (SKIPPED.some((p) => p.test(path))) return [];
    return copies(readFileSync(file, "utf8")).map((line) => `${path}:${line}`);
  });
  expect(found).toEqual([]);
});
