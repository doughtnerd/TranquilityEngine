// ADR 0821 (gap 12): the tag of the shader code kept between runs names what converts it: Babylon's version and our
// patch to it. Kept code made by another Babylon or another patch must not be used, so the tag has to follow both.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SHADER_CONVERSION } from "../render/babylon/shaderConversion";

const root = fileURLToPath(new URL("../../../", import.meta.url));

describe("the kept shader code's conversion tag (ADR 0821)", () => {
  it("is Babylon's version and the hash of our patch to it: set SHADER_CONVERSION to the value shown when either changes", () => {
    const version = (JSON.parse(readFileSync(`${root}node_modules/@babylonjs/core/package.json`, "utf8")) as { version: string }).version;
    // Line endings as committed (LF), so a Windows checkout with CRLF gets the same hash.
    const patch = readFileSync(`${root}patches/@babylonjs+core+${version}.patch`, "utf8").replace(/\r\n/g, "\n");
    const hash = createHash("sha256").update(patch).digest("hex").slice(0, 12);
    expect(SHADER_CONVERSION).toBe(`${version}+${hash}`);
  });
});
