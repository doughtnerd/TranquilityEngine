// The host's pass names against their sources: the generated layout's pass name ids and the Rust key ranges
// (`render_core::pipeline::keys`), which the layout does not generate.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as abi from "./abi";
import { KEY_RANGE_HOST_NAME, KEY_RANGE_NAMES, PASS_NAMES, keyRangeLabel, passNameLabel } from "./passNames";

const KEYS_RS = readFileSync(fileURLToPath(new URL("../../../../native/render/crates/render-core/src/pipeline/keys.rs", import.meta.url)), "utf8");

describe("the pass name ids", () => {
  const ids = Object.entries(abi).filter(([name, v]) => name.startsWith("PASS_NAME_") && typeof v === "number");

  it("every pass name id the generated layout has is named, the shadow maps' range by shadow<i>", () => {
    const first = abi.PASS_NAME_SHADOW_FIRST, most = abi.PASS_NAME_SHADOW_MOST;
    expect(ids.length).toBeGreaterThanOrEqual(19);
    for (const [name, id] of ids as [string, number][]) {
      if (name === "PASS_NAME_SHADOW_FIRST" || name === "PASS_NAME_SHADOW_MOST") continue;
      expect(PASS_NAMES.has(id), name).toBe(true);
      expect(passNameLabel(id), name).not.toMatch(/^pass /);
    }
    for (let i = 0; i < most; i++) expect(passNameLabel(first + i)).toBe(`shadow${i}`);
    expect(passNameLabel(first - 1)).toBe(`pass ${first - 1}`);
    // no two ids share a name
    expect(new Set(PASS_NAMES.values()).size).toBe(PASS_NAMES.size);
  });
});

describe("the key ranges' names", () => {
  it("are the Rust table's, in id order", () => {
    const enumIds = [...KEYS_RS.matchAll(/^\s{4}([A-Z][A-Za-z]*) = (\d+),$/gm)].map((m) => ({ variant: m[1]!, id: Number(m[2]) }));
    const names = [...KEYS_RS.matchAll(/Pass::([A-Z][A-Za-z]*) => "([A-Za-z]+)",/g)].map((m) => ({ variant: m[1]!, name: m[2]! }));
    expect(enumIds.length).toBeGreaterThan(0);
    expect(KEY_RANGE_NAMES).toHaveLength(enumIds.length);
    for (const { variant, id } of enumIds) {
      expect(names.find((n) => n.variant === variant)?.name, variant).toBe(KEY_RANGE_NAMES[id]);
    }
    expect(enumIds.map((e) => e.id)).toEqual(enumIds.map((_, i) => i));
    expect(keyRangeLabel(enumIds.length)).toBe(`pass ${enumIds.length}`);
  });

  it("name the host passes' range, the layout's KEY_RANGE_HOST, as the Rust file does", () => {
    expect(KEYS_RS).toContain("pub const HOST_RANGE: u8 = render_abi::tables::KEY_RANGE_HOST as u8;");
    const name = /pub const HOST_RANGE_NAME: &str = "([A-Za-z]+)";/.exec(KEYS_RS)?.[1];
    expect(name).toBe(KEY_RANGE_HOST_NAME);
    expect(keyRangeLabel(abi.KEY_RANGE_HOST)).toBe(name);
    expect(keyRangeLabel(abi.KEY_RANGE_HOST - 1)).toBe(`pass ${abi.KEY_RANGE_HOST - 1}`);
  });

  it("name the kinds' passes as the layout's pass names do (ranges 7 to 17, names 80 to 90)", () => {
    for (let i = 0; i < 11; i++) expect(KEY_RANGE_NAMES[7 + i]).toBe(passNameLabel(abi.PASS_NAME_SKIN + i));
  });
});
