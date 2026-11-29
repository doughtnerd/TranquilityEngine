// Kind sections of the import settings sidecar (ADR 0504): the format reads and writes a section through the codec its
// kind registered, at the section's place in the file. (The test setup starts as the player does, so every built-in
// kind has registered; this file registers its own codec for one key.)
import { describe, expect, it } from "vitest";
import { formatImportSettings, parseImportSettings, registerImportSection } from "./importSettings";

describe("import settings kind sections", () => {
  it("reads and writes a registered section through its codec, in its place in the file", () => {
    registerImportSection("generated", {
      parse: (raw, where, problems) => {
        if (typeof raw !== "string") {
          problems.push(`${where}: should be a string; dropped.`);
          return null;
        }
        return raw.toUpperCase() as never;
      },
      toJson: (value) => String(value).toLowerCase(),
    });
    const { settings, problems } = parseImportSettings({ format: "myco.import@1", generated: "bake", volume: 0.5, scale: 2 }, "a.wav.meta.json");
    expect(problems).toEqual([]);
    expect(settings.generated).toBe("BAKE");
    expect(Object.keys(JSON.parse(formatImportSettings(settings)))).toEqual(["format", "volume", "generated", "scale"]);
    expect(parseImportSettings({ format: "myco.import@1", generated: 3 }, "b.wav.meta.json")).toMatchObject({ settings: { generated: null }, problems: ["b.wav.meta.json: generated: should be a string; dropped."] });
  });
});
