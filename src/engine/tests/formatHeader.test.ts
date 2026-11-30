// One check reads an asset file's format header (ADR 0474), seen through the format readers.
import { describe, expect, it } from "vitest";
import { checkFormat } from "../core/formatHeader";
import { MATERIAL_FORMAT, parseMaterial } from "../scene/material";
import { parseShaderAsset } from "../scene/shaderAsset";
import { parseImportSettings } from "../scene/importSettings";
import { parseShaderGraph } from "../scene/shaderGraph";
import { parseParticleEffect } from "../scene/particles";
import { parseBlockAsset, parseSubgraphAsset } from "../scene/particleSubgraphs";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import { parseSky } from "../sky/skyFormat";
import { parseCubemap } from "../sky/cubemapFormat";
import { parseDialogue } from "../audio/dialogue/format";
import { parsePlaylist } from "../audio/playlist/format";
import { parseAudioProject } from "../audio/project/format";
import { parseSourceVersions } from "../audio/sample/sourceVersions";
import { parseStringTable } from "../localisation/strings/format";
import { parseTimeline } from "../animation/timeline";
import { parseInputRecording } from "../input/recording";

const thrown = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("format header", () => {
  it("accepts the engine's former name for formats other than scenes", () => {
    expect(parseMaterial({ format: "tranquility.material@1", roughness: 0.25 }).settings.roughness).toBe(0.25);
    expect(parseShaderGraph({ format: "tranquility.shadersubgraph@1" }).graph.subgraph).toBeDefined();
    expect(parseParticleEffect({ format: "tranquility.particles@1", emitters: [] }).problems).toEqual([]);
    expect(parseParticleGraph({ format: "tranquility.particles@1", emitters: [] }).migrated).toBe(true);
    expect(parseSubgraphAsset({ format: "tranquility.particlesubgraph@1" })).not.toBeNull();
    expect(parseSky({ format: "tranquility.sky@1" }).problems).toEqual([]);
    expect(checkFormat({ format: "tranquility.material@1" }, MATERIAL_FORMAT, "m")).toMatchObject({ ok: true, format: MATERIAL_FORMAT });
    // Only the prefix is renamed: another format under the old name is still another format.
    expect(thrown(() => parseMaterial({ format: "tranquility.shader@1" }))).toBe('material: unknown format "tranquility.shader@1"; expected "myco.material@1".');
  });

  it("words a wrong header the same way for every format", () => {
    expect(thrown(() => parseMaterial({ format: "x" }, "a.mat"))).toBe('a.mat: unknown format "x"; expected "myco.material@1".');
    expect(thrown(() => parseParticleEffect({ format: "x" }, "a.fx"))).toBe('a.fx: unknown format "x"; expected "myco.particles@1".');
    expect(thrown(() => parseImportSettings({ format: 2 }, "a.meta"))).toBe('a.meta: unknown format 2; expected "myco.import@1".');
    expect(parseParticleGraph({ format: "x" }, "b.fx").problems[0]!.message).toBe('b.fx: unknown format "x"; expected "myco.particles@2" or "myco.particles@1".');
    // A sky reads anyway, with the same words and what it does about it.
    expect(parseSky({ format: "x" }, "s.sky").problems).toEqual([{ severity: "warning", message: 's.sky: unknown format "x"; expected "myco.sky@1". Reading it as "myco.sky@1".' }]);
    expect(parseBlockAsset({ format: "x" })).toBeNull();
  });

  it("keeps each format's missing-header policy and words a refusal one way", () => {
    expect(thrown(() => parseMaterial({}, "a.mat"))).toBe('a.mat: missing "format"; expected "myco.material@1".');
    expect(thrown(() => parseShaderAsset({}, "a.shader"))).toBe('a.shader: missing "format"; expected "myco.shader@1".');
    expect(thrown(() => parseImportSettings({}, "a.meta"))).toBe('a.meta: missing "format"; expected "myco.import@1".');
    expect(thrown(() => parseShaderGraph({}, "a.sg"))).toBe('a.sg: missing "format"; expected "myco.shadergraph@1" or "myco.shadersubgraph@1".');
    expect(parseSubgraphAsset({})).toBeNull();
    expect(parseBlockAsset({})).toBeNull();
    // Accepted without a header:
    expect(parseParticleEffect({ emitters: [] }).problems).toEqual([]);
    expect(parseParticleGraph({ emitters: [] }).migrated).toBe(true);
    expect(parseParticleGraph({}).problems).toEqual([]);
    expect(parseSky({}).problems).toEqual([]);
  });

  // ADR 0478: audio, localisation and animation data report a missing or wrong header and read on.
  it("words a lenient format's missing header without 'found undefined'", () => {
    const missing = (id: string, where: string) => `${where}: missing "format"; expected "${id}". Reading it as "${id}".`;
    expect(parseDialogue({}, "a.dialogue.json").problems[0]).toBe(missing("myco.dialogue@1", "a.dialogue.json"));
    expect(parseStringTable({ language: "en" }, "s.strings.json").problems[0]).toBe(missing("myco.strings@1", "s.strings.json"));
    expect(parseAudioProject({}).problems[0]).toBe(missing("myco.audio@1", "audio.json"));
    expect(parseTimeline({}).problems[0]).toContain(missing("myco.timeline@1", "format"));
    expect(parseDialogue({ format: "x" }, "a.dialogue.json").problems[0]).toBe('a.dialogue.json: unknown format "x"; expected "myco.dialogue@1". Reading it as "myco.dialogue@1".');
    // Still read: the events come through.
    expect(parseDialogue({ events: [{ name: "greet" }] }).dialogue.events.map((e) => e.name)).toEqual(["greet"]);
  });

  it("accepts the former name for lenient formats too", () => {
    expect(parseDialogue({ format: "tranquility.dialogue@1" }).problems).toEqual([]);
    expect(parseStringTable({ format: "tranquility.strings@1", language: "en" }).problems).toEqual([]);
    expect(parsePlaylist({ format: "tranquility.playlist@1", type: "queue" }).problems).toEqual([]);
    expect(parseTimeline({ format: "tranquility.timeline@1" }).problems.filter((p) => p.includes("format"))).toEqual([]);
  });

  it("refuses another format's file as a cubemap, and reads a header-less one", () => {
    const faces = { px: "a.png", nx: "b.png", py: "c.png", ny: "d.png", pz: "e.png", nz: "f.png" };
    expect(thrown(() => parseCubemap({ format: "myco.material@1", ...faces }, "m.mat"))).toBe('m.mat: unknown format "myco.material@1"; expected "myco.cubemap@1".');
    expect(parseCubemap(faces).px).toBe("a.png");
    expect(parseCubemap({ format: "tranquility.cubemap@1", ...faces }).nz).toBe("f.png");
  });

  it("drops a sample's source versions file that is another format", () => {
    const versions = [{ n: 1, file: "v1.wav", kind: "original" }];
    expect(parseSourceVersions({ format: "myco.material@1", versions }).versions).toEqual([]);
    expect(parseSourceVersions({ versions }).versions.map((v) => v.n)).toEqual([1]);
    expect(parseSourceVersions({ format: "myco.sampleVersions@1", versions }).versions.map((v) => v.n)).toEqual([1]);
  });

  it("warns on a missing header for a lenient format and says when a refused header is newer", () => {
    expect(checkFormat({}, "myco.lines@1", "l")).toMatchObject({ ok: true, format: "myco.lines@1", warning: 'l: missing "format"; expected "myco.lines@1". Reading it as "myco.lines@1".' });
    expect(checkFormat({ format: "myco.audiopack@2" }, "myco.audiopack@1", "toc")).toEqual({
      ok: false, newer: "myco.audiopack@2", message: 'toc: format "myco.audiopack@2" is newer than this build reads ("myco.audiopack@1"); update Myco to open it.',
    });
    expect(checkFormat({ format: "tranquility.audiopack@3" }, "myco.audiopack@1", "toc")).toMatchObject({ ok: false, newer: "myco.audiopack@3" });
    // A format that reads another format's header anyway still refuses a later version of its own (ADR 0587), and a
    // lenient reader reports it in the newer wording.
    expect(checkFormat({ format: "myco.sky@2" }, "myco.sky@1", "s.sky")).toMatchObject({ ok: false, newer: "myco.sky@2" });
    expect(parseSky({ format: "myco.sky@2" }, "s.sky").problems[0]?.severity).toBe("error");
    expect(checkFormat({ format: "myco.sky@1x" }, "myco.sky@1", "s.sky")).toMatchObject({ ok: true, format: "myco.sky@1" });
    expect(parseDialogue({ format: "myco.dialogue@2" }, "a.dialogue.json").problems[0]).toContain("is newer than this build reads");
    // An older version, or another format, is not "newer".
    expect(checkFormat({ format: "myco.material@0" }, MATERIAL_FORMAT, "m")).not.toHaveProperty("newer");
    expect(checkFormat({ format: "myco.shader@2" }, MATERIAL_FORMAT, "m")).not.toHaveProperty("newer");
    expect(thrown(() => parseInputRecording({ format: "x" }))).toBe('input recording: unknown format "x"; expected "myco-input-recording".');
  });

  it("words a file that isn't an object one way", () => {
    expect(thrown(() => parseMaterial(3, "a.mat"))).toBe('a.mat: expected a JSON object with "format": "myco.material@1".');
    expect(parseSky([], "s.sky").problems).toEqual([{ severity: "error", message: 's.sky: expected a JSON object with "format": "myco.sky@1".' }]);
  });
});
