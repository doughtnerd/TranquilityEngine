// A tiny static server for the B22 probe page: `node serve.mjs [--isolated]` serves this folder on
// http://localhost:<PORT or 4790> (localhost is a secure context, which WebGPU needs). `--isolated` adds COOP/COEP.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRequestPath, responseHeaders } from "./serveLib.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const isolated = process.argv.includes("--isolated");
const port = Number(process.env.PORT) || 4790;

const server = createServer(async (req, res) => {
  const file = resolveRequestPath(root, req.url ?? "/");
  if (!file) {
    res.writeHead(400, { "Content-Type": "text/plain" }).end("bad path");
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, responseHeaders(file, isolated)).end(body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`B22 probe: http://localhost:${port}/ (${isolated ? "cross-origin isolated" : "not isolated"}); Ctrl+C to stop`);
});
