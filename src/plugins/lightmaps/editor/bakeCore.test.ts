// ADR 0690 §3: the committed lightmap baker module, loaded under Node through the editor's interface, bakes a lit quad
// to the analytic irradiance, bakes probes in sh.ts's form, stops when aborted, and matches its Rust sources (the
// source hash rule in native/lightbake/crates/lb-wasm/source_hash.rs, recomputed here).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluateL1 } from "../../../engine/render/probeVolume/sh";
import { LIGHT_FLOATS, LightType, MATERIAL_FLOATS, NOT_LIGHTMAPPED, PROBE_FLOATS, TexelMask, loadWasmBakeCore, type BakeScene } from "./bakeCore";

/** A 2 m quad on y = 0 facing +Y, UV2 over the whole atlas, lit by a point light 1.5 m above its centre. */
function litQuad(extra: Partial<BakeScene> = {}): BakeScene {
  const material = new Float32Array(MATERIAL_FLOATS);
  material.set([0.5, 0.5, 0.5, 1]);
  const light = new Float32Array(LIGHT_FLOATS);
  light[0] = LightType.point;
  light.set([3, 3, 3], 1);
  light.set([0, 1.5, 0], 4);
  return {
    positions: Float32Array.of(-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1),
    normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0),
    uv2: Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    triangles: Uint32Array.of(0, 0, 0, 0),
    materials: material,
    lights: light,
    environment: { width: 0, height: 0, data: new Float32Array(0) },
    ...extra,
  };
}

describe("the wasm bake core", () => {
  it("bakes a quad lit by a point light to the inverse square times the cosine", async () => {
    const core = await loadWasmBakeCore();
    expect(core.kind).toBe("wasm");
    const scene = await core.loadScene(litQuad());
    const progress: number[] = [];
    const n = 8;
    const r = await scene.bakeAtlas({ atlas: 0, width: n, height: n, samples: 1, bounces: 0, directional: true, denoise: false, seed: 1 }, { onProgress: (p) => progress.push(p.done / p.total) });
    scene.dispose();
    expect(progress.at(-1)).toBe(1);
    expect(r.width).toBe(n);
    expect(Array.from(r.mask).every((m) => m === TexelMask.covered)).toBe(true);
    for (const [x, y] of [[0, 0], [3, 4], [7, 2]] as const) {
      const px = -1 + (2 * (x + 0.5)) / n, pz = -1 + (2 * (y + 0.5)) / n;
      const d2 = px * px + pz * pz + 1.5 * 1.5;
      const expected = (3 * 1.5) / Math.sqrt(d2) / d2;
      expect(r.irradiance[(y * n + x) * 3]).toBeCloseTo(expected, 4);
    }
    // The dominant direction at the centre texels points up at the light.
    expect(r.direction![((n / 2) * n + n / 2) * 3 + 1]).toBeGreaterThan(0.95);
  });

  it("bakes probes in sh.ts's pre-convolved form, with validity", async () => {
    const core = await loadWasmBakeCore();
    // A uniform sky of radiance (1, 2, 3) and the quad (not lightmapped) below the first probe.
    const scene = await core.loadScene(litQuad({ triangles: Uint32Array.of(0, NOT_LIGHTMAPPED, 0, NOT_LIGHTMAPPED), lights: new Float32Array(0), environment: { width: 1, height: 1, data: Float32Array.of(1, 2, 3) } }));
    const { values } = await scene.bakeProbes(Float32Array.of(0, 50, 0, 0, -0.5, 0), { samples: 512, bounces: 1, seed: 3 });
    scene.dispose();
    expect(values.length).toBe(2 * PROBE_FLOATS);
    // Far above the quad: the sky alone, so evaluating any normal gives its radiance.
    const out: [number, number, number] = [0, 0, 0];
    evaluateL1(values, 0, 0, 1, 0, out);
    expect(out[0]).toBeCloseTo(1, 1);
    expect(out[2]).toBeCloseTo(3, 1);
    expect(values[12]).toBe(1);
    // Below the one-sided quad, the rays going up hit its back: some of them are invalid.
    expect(values[PROBE_FLOATS + 12]).toBeLessThan(1);
  });

  it("rejects with an AbortError when the bake is aborted", async () => {
    const core = await loadWasmBakeCore();
    const scene = await core.loadScene(litQuad());
    const controller = new AbortController();
    controller.abort();
    await expect(scene.bakeAtlas({ atlas: 0, width: 64, height: 64, samples: 4, bounces: 1, directional: false, denoise: true, seed: 1 }, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    scene.dispose();
  });

  it("refuses a scene whose buffers don't match, saying which", async () => {
    const core = await loadWasmBakeCore();
    await expect(core.loadScene(litQuad({ normals: new Float32Array(3) }))).rejects.toThrow(/normals/);
  });
});

const nativeLightbake = fileURLToPath(new URL("../../../../native/lightbake/", import.meta.url));
const wasmDir = fileURLToPath(new URL("./wasm/", import.meta.url));

/** The source hash rule (native/lightbake/crates/lb-wasm/source_hash.rs), as 32 lowercase hex digits. */
function sourceHash(root: string): string {
  const skipped = ["target", "vectors", "tests"];
  const names = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml"];
  const files: [string, string][] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skipped.includes(entry.name)) walk(join(dir, entry.name), key);
      } else if (entry.isFile() && (entry.name.endsWith(".rs") || names.includes(entry.name))) files.push([key, join(dir, entry.name)]);
    }
  };
  walk(root, "");
  files.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
  const hash = createHash("sha256");
  for (const [key, path] of files) {
    const contents = Buffer.from(readFileSync(path, "latin1").replace(/\r\n/g, "\n"), "latin1");
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(contents.length));
    hash.update(Buffer.from(key, "utf8"));
    hash.update(Buffer.from([0]));
    hash.update(length);
    hash.update(contents);
  }
  return hash.digest().subarray(0, 16).toString("hex");
}

describe.skipIf(!existsSync(nativeLightbake))("the committed lightbake wasm", () => {
  it("was built from the current sources (else run `npm run build:lightbake`)", async () => {
    const recorded = JSON.parse(readFileSync(join(wasmDir, "hash.json"), "utf8")) as { sourceHash: string };
    const glue = await import("./wasm/myco_lightbake.js");
    await loadWasmBakeCore();
    expect(glue.source_hash()).toBe(recorded.sourceHash);
    expect(sourceHash(nativeLightbake)).toBe(recorded.sourceHash);
  });
});
