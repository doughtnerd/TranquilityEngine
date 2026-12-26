// An exported web build served by its own serve.mjs (ADR 0041's `node serve.mjs [port]`), as a player of the game would
// serve it: started on a free port, its address read from what it prints, stopped when done. Used by the export test and
// by worker-build.mjs (CM2 tasks W8′, W10).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { servedAddress } from "./buildCheck.mjs";

/** Starts `dir/serve.mjs` on a free port. Resolves to `{ url, close() }` once it prints its address; rejects after `timeoutMs`. */
export function startServeMjs(dir, timeoutMs = 15000) {
  const script = join(dir, "serve.mjs");
  if (!existsSync(script)) return Promise.reject(new Error(`${dir} has no serve.mjs: is it a web export (npm run export -- <project> --out DIR)?`));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, "0"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let done = false;
    const close = () =>
      new Promise((r) => {
        if (child.exitCode !== null) return r();
        child.once("exit", () => r());
        child.kill();
      });
    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error(`serve.mjs printed no address within ${timeoutMs} ms:\n${out}`)), timeoutMs);
    const onData = (chunk) => {
      out += chunk;
      const url = servedAddress(out);
      if (url && !done) {
        done = true;
        clearTimeout(timer);
        resolve({ url, close });
      }
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", (c) => (out += c));
    child.once("exit", (code) => fail(new Error(`serve.mjs exited (${code}) before it printed an address:\n${out}`)));
    child.once("error", fail);
  });
}

/** What the server at `url` sends for each of `paths`: `[{ path, status, type }]` (a HEAD-free GET, body discarded). */
export async function contentTypes(url, paths) {
  const out = [];
  for (const path of paths) {
    const res = await fetch(new URL(path, url));
    await res.arrayBuffer();
    out.push({ path, status: res.status, type: res.headers.get("content-type") });
  }
  return out;
}
