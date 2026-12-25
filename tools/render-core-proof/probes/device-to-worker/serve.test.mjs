// Tests for serveLib.mjs. Run: node --test tools/render-core-proof/probes/device-to-worker/
import test from "node:test";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { contentType, resolveRequestPath, responseHeaders } from "./serveLib.mjs";

const root = resolve("/srv/probe");

test("resolveRequestPath maps / to index.html and keeps files under the root", () => {
  assert.equal(resolveRequestPath(root, "/"), root + sep + "index.html");
  assert.equal(resolveRequestPath(root, "/worker.js?x=1"), root + sep + "worker.js");
});

test("resolveRequestPath refuses .. in any spelling and NUL", () => {
  assert.equal(resolveRequestPath(root, "/../secret"), null);
  assert.equal(resolveRequestPath(root, "/a/../../secret"), null);
  assert.equal(resolveRequestPath(root, "/%2e%2e/secret"), null);
  assert.equal(resolveRequestPath(root, "/..%5Csecret"), null);
  assert.equal(resolveRequestPath(root, "/a%00.js"), null);
  assert.equal(resolveRequestPath(root, "/%E0%A4%A"), null);
});

test("contentType knows the page's files", () => {
  assert.match(contentType("index.html"), /^text\/html/);
  assert.match(contentType("probe.js"), /^text\/javascript/);
  assert.equal(contentType("x.bin"), "application/octet-stream");
});

test("responseHeaders adds the isolation pair only when asked", () => {
  const plain = responseHeaders("index.html", false);
  assert.equal(plain["Cross-Origin-Opener-Policy"], undefined);
  const iso = responseHeaders("index.html", true);
  assert.equal(iso["Cross-Origin-Opener-Policy"], "same-origin");
  assert.equal(iso["Cross-Origin-Embedder-Policy"], "require-corp");
});
