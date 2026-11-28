// ADR 0480: one table of file types, both ways.
import { describe, expect, it } from "vitest";
import { AUDIO_EXTENSIONS } from "../audio/audioFiles";
import { extensionOfMime, mimeOf } from "./mimeTypes";

describe("mimeOf", () => {
  it("types a path, a file name or a bare extension, in any case", () => {
    expect(mimeOf("images/a.PNG")).toBe("image/png");
    expect(mimeOf("hero.glb")).toBe("model/gltf-binary");
    expect(mimeOf(".avif")).toBe("image/avif");
    expect(mimeOf("index.html")).toBe("text/html; charset=utf-8");
    expect(mimeOf("a/b.v2/readme")).toBeUndefined();
    expect(mimeOf("model.fbx")).toBeUndefined(); // the caller's default (bytes)
  });

  it("types every sound file extension (ADR 0479)", () => {
    for (const ext of AUDIO_EXTENSIONS) expect(mimeOf(`a${ext}`)).toMatch(/^audio\//);
    expect(mimeOf("hum.opus")).toBe("audio/ogg");
  });
});

describe("extensionOfMime", () => {
  it("gives a type's usual extension, ignoring parameters", () => {
    expect(extensionOfMime("image/jpeg")).toBe("jpg");
    expect(extensionOfMime("IMAGE/PNG")).toBe("png");
    expect(extensionOfMime("audio/ogg; codecs=opus")).toBe("ogg");
    expect(extensionOfMime("text/html")).toBe("html");
    expect(extensionOfMime("image/x-unknown")).toBeUndefined();
  });
});
