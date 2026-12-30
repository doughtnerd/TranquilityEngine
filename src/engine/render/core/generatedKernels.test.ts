/**
 * The render core's generated kernels are what the engine's GPU modules are now (CM4, seam S4): the texts, bindings,
 * sizes, first contents and record tables of `render/vsm`, `render/distanceField`, `render/manyLights` and `render/gi`,
 * written by `native/render/testdata/kernels/generate.ts` into `native/render/crates/render-core/src/kernels/`. The
 * hybrid frame runs the TypeScript, the core runs the generated files, so a change to one alone is a difference between
 * two renderers: this test fails for it, with the file, the line and the command that writes the files again.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateKernels, WRITE_COMMAND } from "../../../../native/render/testdata/kernels/generate";
import { lines } from "../../../../native/render/testdata/harness";

const FOLDER = "native/render/crates/render-core/src/kernels/";
const committed = (name: string): string => fileURLToPath(new URL(`../../../../${FOLDER}${name}`, import.meta.url));

/** The first line two texts differ at (LF and CRLF alike), each cut to what is around the difference. */
function difference(committedText: string, now: string): string | null {
  const [a, b] = [lines(committedText), lines(now)];
  const at = a.findIndex((line, i) => line !== b[i]);
  if (at < 0) return a.length === b.length ? null : `line ${a.length + 1}: committed nothing, now "${b[a.length]}"`;
  const [was, is] = [a[at]!, b[at] ?? ""];
  let column = 0;
  while (column < was.length && was[column] === is[column]) column++;
  const from = Math.max(0, column - 30);
  return `line ${at + 1}: committed "${was.slice(from, column + 50).trim()}", now "${is.slice(from, column + 50).trim()}"`;
}

describe("the render core's generated kernels", () => {
  it("are what the engine's GPU modules make now, line for line", async () => {
    const files = await generateKernels();
    expect([...files.keys()]).toEqual(["vsm.rs", "vsm.wgsl", "field.rs", "field.wgsl", "lights.rs", "lights.wgsl", "gi.rs", "gi.wgsl"]);
    if (process.env.MYCO_WRITE_VECTORS === "1") {
      for (const [name, text] of files) writeFileSync(committed(name), text);
      return;
    }
    const wrong: string[] = [];
    for (const [name, text] of files) {
      const found = difference(readFileSync(committed(name), "utf8"), text);
      if (found) wrong.push(`${FOLDER}${name}, ${found}`);
    }
    expect(wrong, `the TypeScript changed: write the core's kernels again with\n  ${WRITE_COMMAND}\nand build and test the render core`).toEqual([]);
  }, 60_000);
});
