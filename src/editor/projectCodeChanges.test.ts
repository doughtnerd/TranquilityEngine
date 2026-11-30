import { describe, expect, it } from "vitest";
import { changesProjectCode, type ProjectCodeFiles } from "./projectCodeChanges";

const texts = new Map([
  ["ui/Hud.svelte", '<script>import "./theme.css";</script>'],
  ["ui/theme.css", ".a {}"],
  ["ui/other.css", ".b {}"],
  ["data/levels.json", "[]"],
  ["data/notes.json", "{}"],
  ["plugins/fx/plugin.json", "{}"],
  ["images/bird.png", ""],
]);
const project: ProjectCodeFiles = {
  files: [...texts.keys()],
  scripts: new Map([["scripts/Game.ts", 'import levels from "../data/levels.json";'], ["plugins/fx/runtime.ts", ""]]),
  textOf: (path) => texts.get(path),
};

describe("which changes reload the project's code", () => {
  it("scripts, plugin sources and manifests, Svelte sources, and the JSON and CSS they import", () => {
    for (const path of ["scripts/Game.ts", "plugins/fx/runtime.ts", "plugins/fx/plugin.json", "ui/Hud.svelte", "ui/state.svelte.ts", "data/levels.json", "ui/theme.css"]) {
      expect(changesProjectCode(project, [path]), path).toBe(true);
    }
  });

  it("not other files", () => {
    for (const path of ["images/bird.png", "data/notes.json", "ui/other.css", "scripts/types.d.ts"]) expect(changesProjectCode(project, [path]), path).toBe(false);
  });

  it("a folder by what it holds, with or without its trailing slash", () => {
    expect(changesProjectCode(project, ["ui"])).toBe(true);
    expect(changesProjectCode(project, ["data/"])).toBe(true);
    expect(changesProjectCode(project, ["images/"])).toBe(false);
  });
});
