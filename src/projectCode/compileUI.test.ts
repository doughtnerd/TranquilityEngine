// Compiling Svelte UI code in the project code linker (ADR 0423): what a compile error says, at which line of the file.
import { describe, expect, it } from "vitest";
import { compileUI } from "./compileUI";

describe("Svelte UI compile errors", () => {
  it("give a rune module's error at its line in the TypeScript, not in the JavaScript it was transpiled to", async () => {
    // The interface and the type alias vanish from the JavaScript, which moves every later line up.
    const source = [
      "interface Score {", // 1
      "  value: number;", // 2
      "  best: number;", // 3
      "}", // 4
      "type Id = string;", // 5
      "", // 6
      "export const score: Score = { value: 0, best: 0 };", // 7
      "console.log($state(1));", // 8: a rune outside a declaration
      "",
    ].join("\n");
    const result = await compileUI("ui/score.svelte.ts", source, { dev: true });
    expect(result).toEqual({ path: "ui/score.svelte.ts", message: expect.stringMatching(/^line 8: /) });
  }, 30_000);

  it("give a JavaScript rune module's and a component's error at the line Svelte reports", async () => {
    const js = await compileUI("ui/score.svelte.js", "const a = 1;\n\nconsole.log($state(1));\n", { dev: true });
    expect(js).toEqual({ path: "ui/score.svelte.js", message: expect.stringMatching(/^line 3: /) });
    const component = await compileUI("ui/Hud.svelte", `<script lang="ts">\n  interface P { a: number }\n  let { a }: P = $props();\n  console.log($state(1));\n</script>\n<p>{a}</p>\n`, { dev: true });
    expect(component).toEqual({ path: "ui/Hud.svelte", message: expect.stringMatching(/^line 4: /) });
  }, 30_000);
});
