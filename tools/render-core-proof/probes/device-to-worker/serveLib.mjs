// The pure parts of serve.mjs: path resolution, content types, response headers.
import { resolve, sep, extname } from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** The content type for a file name (octet-stream when unknown). */
export function contentType(file) {
  return TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** The file a URL path names under `root`, or null when it is malformed or leaves `root`. "/" is index.html. */
export function resolveRequestPath(root, urlPath) {
  let p;
  try {
    p = decodeURIComponent(String(urlPath).split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (p.includes("\0")) return null;
  if (p.split(/[\\/]/).includes("..")) return null;
  if (p === "" || p.endsWith("/")) p += "index.html";
  const base = resolve(root);
  const full = resolve(base, "." + (p.startsWith("/") ? p : "/" + p));
  return full === base || full.startsWith(base + sep) ? full : null;
}

/** Response headers for a file; `isolated` adds the two that make the page cross-origin isolated. */
export function responseHeaders(file, isolated) {
  const h = { "Content-Type": contentType(file), "Cache-Control": "no-store" };
  if (isolated) {
    h["Cross-Origin-Opener-Policy"] = "same-origin";
    h["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  return h;
}
