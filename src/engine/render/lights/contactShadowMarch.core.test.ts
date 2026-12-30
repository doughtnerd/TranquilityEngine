// CM4 task D11c: the render core's contact shadows run this folder's march. Its shader is a file of its own (the core's
// shaders are read by `cargo`, with no TypeScript beside it), so this holds the two texts together.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTACT_SHADOW_SHADER, CONTACT_SHADOW_UNIFORMS } from "./contactShadowMarch";

const core = readFileSync(fileURLToPath(new URL("../../../../native/render/shaders/occlusion/contact.wgsl", import.meta.url)), "utf8").replaceAll("\r\n", "\n");
const march = CONTACT_SHADOW_SHADER.text("wgsl");

/** Each function of a WGSL text by its name, with the comment lines before it left out. */
function functions(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [whole, name] of text.matchAll(/^fn (\w+)\([\s\S]*?\n\}$/gm)) out.set(name!, whole);
  return out;
}

describe("the core's contact shadow march", () => {
  it("is contactShadowMarch.ts's, function for function, but for the read of the depth", () => {
    const ours = functions(core), theirs = functions(march);
    expect([...theirs.keys()]).toEqual(["csDepth", "csSky", "csViewAt", "csScreen", "csMarch", "contactShadows"]);
    for (const [name, text] of theirs) if (name !== "csDepth") expect(ours.get(name), name).toBe(text);
  });

  it("reads the uniforms packContactShadowView writes, in its order", () => {
    const block = core.slice(core.indexOf("struct ContactView {"), core.indexOf("\n}\n"));
    const members = [...block.matchAll(/^ {4}(cs\w+): vec4f,$/gm)].map((m) => m[1]);
    expect(members).toEqual(CONTACT_SHADOW_UNIFORMS);
    expect(block.indexOf("rect: vec4u")).toBeGreaterThan(block.indexOf("csLength: vec4f"));
  });
});
