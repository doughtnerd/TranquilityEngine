// ADR 0786 §1.3 (wave 4, T33): an exported game's `serve.mjs` answers a byte range by reading only that range from disk,
// so a cell archive of any size streams a cell at a time. Proven on a sparse file past Node's 2 GiB whole-file read
// limit: a server that read the whole file to answer a range couldn't serve it at all.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SERVE_SCRIPT } from "./webBuild";

const BIG = 3 * 1024 ** 3; // 3 GiB, sparse: only its last 16 bytes are written
const TAIL = new Uint8Array([...Array(16).keys()].map((k) => 200 + k));
let dir = "";
let port = 0;
let server: ReturnType<typeof spawn> | null = null;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "myco-serve-ranges-"));
  writeFileSync(join(dir, "serve.mjs"), SERVE_SCRIPT);
  writeFileSync(join(dir, "small.mycocells"), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  const fd = openSync(join(dir, "big.mycocells"), "w");
  writeSync(fd, TAIL, 0, TAIL.length, BIG - TAIL.length);
  closeSync(fd);
  server = spawn(process.execPath, [join(dir, "serve.mjs"), "0"], { stdio: ["ignore", "pipe", "pipe"] });
  port = await new Promise<number>((resolve, reject) => {
    let out = "";
    server!.on("exit", (code) => reject(new Error(`serve.mjs exited ${code}`)));
    server!.stdout!.on("data", (d: Buffer) => {
      out += d;
      const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
      if (m) resolve(Number(m[1]));
    });
  });
});

afterAll(() => {
  server?.removeAllListeners("exit");
  server?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, range?: string, method = "GET") => fetch(`http://127.0.0.1:${port}/${path}`, { method, headers: range ? { Range: range } : {} });

describe("serve.mjs byte ranges (ADR 0786 §1.3)", () => {
  it("serves ranges of an archive bigger than a whole-file read allows, from disk", async () => {
    const tail = await get("big.mycocells", `bytes=${BIG - 16}-${BIG - 1}`);
    expect(tail.status).toBe(206);
    expect(tail.headers.get("content-range")).toBe(`bytes ${BIG - 16}-${BIG - 1}/${BIG}`);
    expect(tail.headers.get("content-length")).toBe("16");
    expect(Array.from(new Uint8Array(await tail.arrayBuffer()))).toEqual(Array.from(TAIL));
    const head = await get("big.mycocells", "bytes=0-7");
    expect(head.status).toBe(206);
    expect(Array.from(new Uint8Array(await head.arrayBuffer()))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    const suffix = await get("big.mycocells", "bytes=-4");
    expect(Array.from(new Uint8Array(await suffix.arrayBuffer()))).toEqual(Array.from(TAIL.subarray(12)));
    // HEAD tells the size without a body.
    const info = await get("big.mycocells", undefined, "HEAD");
    expect(info.status).toBe(200);
    expect(info.headers.get("content-length")).toBe(String(BIG));
  });

  it("still serves whole files, open ranges, and refuses a range past the end", async () => {
    const whole = await get("small.mycocells");
    expect(whole.status).toBe(200);
    expect(Array.from(new Uint8Array(await whole.arrayBuffer()))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const open = await get("small.mycocells", "bytes=5-");
    expect(open.status).toBe(206);
    expect(Array.from(new Uint8Array(await open.arrayBuffer()))).toEqual([6, 7, 8]);
    const past = await get("small.mycocells", "bytes=20-30");
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */8");
    expect((await get("nothing.bin")).status).toBe(404);
  });
});
