// ADR 0781 §6 (wave 4, T19): an exported game's `serve.mjs` serves a `.mycoclusters` file by range, so its cluster pages
// stream one at a time: the engine's HTTP page source opens the file through the real script, spawned in Node.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildClusterMesh } from "../engine/models/clusters";
import { decodeClusterFile, encodeClusterFile } from "../engine/models/clusters/clusterFile";
import { httpByteSource, openClusterFile } from "../engine/models/clusters/pageSource";
import type { LodSource } from "../engine/models/lod/generate";
import { DEFAULT_CLUSTER_SETTINGS } from "../engine/scene/clusters/types";
import { SERVE_SCRIPT } from "./webBuild";

/** A wavy grid of `n` × `n` quads. */
function grid(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3);
  for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) positions.set([x, Math.sin(x / 3) * Math.cos(z / 4), z], (z * side + x) * 3);
  const index: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x;
      index.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
    }
  }
  return { streams: { positions, normals: null, tangents: null, uvs: null, uvs2: null, colors: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: new Uint32Array(index), groups: [] };
}

describe("serve.mjs and cluster page ranges (ADR 0781 §6)", () => {
  it("opens a cluster file through serve.mjs by range and reads every page as the whole file holds it", async () => {
    const mesh = (await buildClusterMesh(grid(40), { ...DEFAULT_CLUSTER_SETTINGS, minTriangles: 0 }))!;
    expect(mesh.pages.count).toBeGreaterThan(1);
    const bytes = encodeClusterFile({ settings: DEFAULT_CLUSTER_SETTINGS, meshes: [{ mesh: 0, key: "k", data: mesh }] });
    const whole = decodeClusterFile(bytes.slice().buffer).meshes[0].data;

    const dir = mkdtempSync(join(tmpdir(), "myco-serve-clusters-"));
    try {
      writeFileSync(join(dir, "serve.mjs"), SERVE_SCRIPT);
      writeFileSync(join(dir, "robot.fbx.mycoclusters"), bytes);
      const server = spawn(process.execPath, [join(dir, "serve.mjs"), "0"], { stdio: ["ignore", "pipe", "pipe"] });
      try {
        const port = await new Promise<number>((resolve, reject) => {
          let out = "";
          server.on("exit", (code) => reject(new Error(`serve.mjs exited ${code}`)));
          server.stdout.on("data", (d: Buffer) => {
            out += d;
            const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
            if (m) resolve(Number(m[1]));
          });
        });
        const statuses: number[] = [];
        const fetcher: typeof fetch = async (input, init) => {
          const res = await fetch(input, init);
          statuses.push(res.status);
          return res;
        };
        const opened = await openClusterFile(httpByteSource(`http://127.0.0.1:${port}/robot.fbx.mycoclusters`, fetcher));
        expect(opened.content.meshes[0].data.pageBytes).toBeNull();
        for (let p = 0; p < whole.pages.count; p++) {
          const at = whole.pages.byteOffset[p];
          const page = await new Promise<Uint8Array | null>((resolve) => opened.pages(0).read(p, p, (_, bytes) => resolve(bytes)));
          expect(Array.from(page!)).toEqual(Array.from(whole.pageBytes!.subarray(at, at + whole.pages.byteLength[p])));
        }
        // Every read a 206: the file is never sent whole.
        expect(statuses).toEqual(new Array(3 + whole.pages.count).fill(206));
      } finally {
        server.removeAllListeners("exit");
        server.kill();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
