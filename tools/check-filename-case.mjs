#!/usr/bin/env node
// Fails when two files or folders could be confused on a case-insensitive filesystem (Windows, default macOS): paths
// equal ignoring case, or script files equal ignoring case once the extension is dropped (`ambisonicBlock.ts` vs
// `AmbisonicBlock.tsx`), which an extensionless import resolves to either of (tools/caseCollisions.mjs says which).
//
// Checks tracked and untracked (not ignored) files, so a new file is caught before it is committed.
import { execFileSync } from "node:child_process";
import { caseCollisions } from "./caseCollisions.mjs";

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\0")
  .filter(Boolean);

const clashes = caseCollisions(files);
if (clashes.length) {
  console.error("Files or folders whose names differ only in case (or in case plus a script extension).");
  console.error("A Windows or macOS checkout can't hold both, and imports between them resolve differently there than on Linux. Rename one:\n");
  for (const c of clashes) console.error(`  ${c.join("  <->  ")}`);
  process.exit(1);
}
console.log(`check-filename-case: ${files.length} files, no case collisions.`);
