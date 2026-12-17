// ADR 0786 §4.5: the crowd records' word constants and the WGSL generated from them agree, laid out here with WGSL's own
// rules (storage address space) independently of the generator; and an agent row reads back as it was written.
import { describe, expect, it } from "vitest";
import { AGENT, AGENT_WORDS, BIN, BONE, CLIP, CROWD_RECORDS, DRAW_ARGS, crowdWgsl, readAgentRow, writeAgentRow, type AgentRowValues } from "./layout";
import { PALETTE_FLOATS } from "../skinning/skinKernel";

const LAYOUT: Record<string, readonly [size: number, align: number]> = {
  f32: [4, 4],
  u32: [4, 4],
  i32: [4, 4],
  "atomic<u32>": [4, 4],
  vec3f: [12, 16],
  vec4f: [16, 16],
};

/** Every struct in `wgsl`: its fields' byte offsets and its size, by WGSL's layout rules. */
function structs(wgsl: string): Map<string, { offsets: Map<string, number>; size: number }> {
  const out = new Map<string, { offsets: Map<string, number>; size: number }>();
  for (const m of wgsl.matchAll(/struct (\w+) \{\n([\s\S]*?)\n\}/g)) {
    const offsets = new Map<string, number>();
    let end = 0;
    let align = 4;
    for (const line of m[2]!.split("\n")) {
      const f = /^\s*(\w+): ([\w<>]+),$/.exec(line);
      if (!f) throw new Error(`unparsed line ${line}`);
      const [size, a] = LAYOUT[f[2]!]!;
      const at = Math.ceil(end / a) * a;
      offsets.set(f[1]!, at);
      end = at + size;
      align = Math.max(align, a);
    }
    out.set(m[1]!, { offsets, size: Math.ceil(end / align) * align });
  }
  return out;
}

describe("the crowd records (ADR 0786 §4.5)", () => {
  const wgsl = crowdWgsl();
  const parsed = structs(wgsl);

  it("generates a struct per record whose fields sit at their words, with atomic forms where kernels add", () => {
    for (const r of CROWD_RECORDS) {
      const s = parsed.get(r.name)!;
      expect(s, r.name).toBeDefined();
      expect(s.size, r.name).toBe(r.words * 4);
      for (const f of r.fields) expect(s.offsets.get(f.name), `${r.name}.${f.name}`).toBe(f.word * 4);
    }
    expect(wgsl).toContain("struct CrowdBinAtomic {");
    expect(wgsl).toContain("count: atomic<u32>,");
    expect(wgsl).toContain("struct CrowdDrawArgsAtomic {");
    expect(parsed.has("CrowdAgentAtomic")).toBe(false);
  });

  it("keeps the agent row at 32 bytes, a bone at mycoSkin's palette stride, and draw arguments at WebGPU's 5 words", () => {
    expect(AGENT.words * 4).toBe(32);
    expect(AGENT_WORDS.WORDS).toBe(AGENT.words);
    for (const f of AGENT.fields) expect(AGENT_WORDS[f.name.toUpperCase() as keyof typeof AGENT_WORDS]).toBe(f.word);
    expect(BONE.words).toBe(PALETTE_FLOATS);
    expect(DRAW_ARGS.words).toBe(5);
    expect(CLIP.words).toBe(4);
    expect(BIN.words).toBe(8);
    expect(wgsl).toContain("const CROWD_AGENT_WORDS: u32 = 8u;");
    expect(wgsl).toContain("const CROWD_BIN_COUNT: u32 = 5u;");
  });

  it("reads an agent row back as written: clips and ids exact, phases to 1/65536, blend and fade to 1/255", () => {
    const buffer = new ArrayBuffer(3 * 32);
    const f32 = new Float32Array(buffer), u32 = new Uint32Array(buffer);
    writeAgentRow(f32, u32, 1, 12.5, 1.75, -300.25, 1.2, 7, 65535, 0.3, 1.25, 0.5, 3, 4, 1, 513, 3);
    const out = readAgentRow(f32, u32, 1, {} as AgentRowValues);
    expect([out.x, out.y, out.z]).toEqual([12.5, 1.75, -300.25]);
    expect(out.heading).toBeCloseTo(1.2, 6);
    expect([out.clipA, out.clipB, out.variant, out.tier, out.archetype, out.flags]).toEqual([7, 65535, 3, 4, 513, 3]);
    expect(Math.abs(out.phaseA - 0.3)).toBeLessThan(1 / 65536);
    expect(Math.abs(out.phaseB - 0.25)).toBeLessThan(1 / 65536); // 1.25 wraps
    expect(Math.abs(out.blend - 0.5)).toBeLessThanOrEqual(0.5 / 255);
    expect(out.fade).toBe(1);
    // Neighbouring rows are untouched.
    expect([...u32.subarray(0, 8)].every((w) => w === 0)).toBe(true);
    expect([...u32.subarray(16, 24)].every((w) => w === 0)).toBe(true);
  });

  it("unpacks in WGSL with the same bits as the CPU", () => {
    expect(wgsl).toContain("fn crowdClipB(a: CrowdAgent) -> u32 { return a.clips >> 16u; }");
    expect(wgsl).toContain("fn crowdPhaseA(a: CrowdAgent) -> f32 { return f32(a.phases & 0xffffu) / 65536.0; }");
    expect(wgsl).toContain("fn crowdTier(a: CrowdAgent) -> u32 { return (a.look >> 16u) & 0xffu; }");
    expect(wgsl).toContain("fn crowdFlags(a: CrowdAgent) -> u32 { return a.archetype >> 16u; }");
  });
});
