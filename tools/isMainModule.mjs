// Whether a module is the script Node was started with, for tools that are both a library and a command.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A path with symlinks resolved (the path itself when it can't be). */
function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Whether the module at `moduleUrl` (its `import.meta.url`) is the script Node was started with (`node script.mjs`).
 * Node resolves symlinks in `import.meta.url` but not in `process.argv[1]`, and on Windows the two can differ in the
 * drive letter's case, so comparing them as strings said no for a script run through a symlinked folder (macOS's
 * `/tmp`, a linked checkout) or from `c:\…`: the command did nothing and exited 0.
 */
export function isMainModule(moduleUrl) {
  const script = process.argv[1];
  if (!script) return false;
  const a = real(script);
  const b = real(fileURLToPath(moduleUrl));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
