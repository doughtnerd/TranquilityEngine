import { afterEach, describe, expect, it } from "vitest";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Assets } from "../../scene/Assets";
import { authoredTextureSize } from "./authoredTextureSize";

afterEach(() => Assets.clearSources());

const texture = (width: number, height: number) => ({ getBaseSize: () => ({ width, height }) }) as unknown as BaseTexture;

describe("authoredTextureSize (ADR 0119, 0559)", () => {
  it("answers the sidecar's source size for a shrunk image, else the texture's own", () => {
    Assets.addSource(Assets.fromObject({
      "images/big.png": "blob:big",
      "images/big.png.meta.json": { format: "myco.import@1", sourceSize: [256, 128] },
      "images/plain.png": "blob:plain",
    }));
    expect(authoredTextureSize("images/big.png", texture(64, 32))).toEqual([256, 128]);
    expect(authoredTextureSize("asset:images/big.png", texture(64, 32))).toEqual([256, 128]);
    expect(authoredTextureSize("images/plain.png", texture(64, 32))).toEqual([64, 32]);
    // Settings the caller already looked up are used as they are, not looked up again.
    expect(authoredTextureSize("images/plain.png", texture(64, 32), Assets.importSettings("images/big.png"))).toEqual([256, 128]);
  });
});
