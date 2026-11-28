import { describe, expect, it } from "vitest";
import { textHash } from "./textHash";

describe("textHash", () => {
  it("is the first 16 hex digits of the text's SHA-256", () => {
    expect(textHash("abc")).toBe("ba7816bf8f01cfea");
    expect(textHash("We're late.")).toMatch(/^[0-9a-f]{16}$/);
    expect(textHash("We're late.")).not.toBe(textHash("We are late."));
  });
});
