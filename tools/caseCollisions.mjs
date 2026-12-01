// Paths a case-insensitive filesystem (Windows, default macOS) can't tell apart, for tools/check-filename-case.mjs.

const SCRIPT_EXT = /\.(d\.ts|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/**
 * The groups of `paths` (repository paths, `/`-separated) that collide on a case-insensitive filesystem, each sorted,
 * the groups sorted:
 * - two files whose paths are equal ignoring case (`foo.ts` and `Foo.ts`, or `foo.ts` and `foo.TS`): one overwrites
 *   the other on checkout;
 * - two folders whose paths are equal ignoring case (`ui/Panels/` and `ui/panels/`): their files merge into one folder;
 * - two script files equal ignoring case once the extension is dropped (`ambisonicBlock.ts` and `AmbisonicBlock.tsx`):
 *   an extensionless import such as "./AmbisonicBlock" resolves to whichever the resolver probes first, so the build
 *   breaks on Windows while a case-sensitive Linux checkout compiles fine. Same-case siblings (`foo.js` and `foo.d.ts`,
 *   `memory.ts` and `memory.mjs`) are fine.
 */
export function caseCollisions(paths) {
  /** @type {Map<string, Set<string>>} key -> the distinct real spellings sharing it */
  const groups = new Map();
  const add = (key, spelling) => {
    let set = groups.get(key);
    if (!set) groups.set(key, (set = new Set()));
    set.add(spelling);
  };
  const folders = new Set();
  for (const path of paths) {
    add(`file:${path.toLowerCase()}`, path);
    for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) folders.add(path.slice(0, at));
  }
  for (const folder of folders) add(`folder:${folder.toLowerCase()}`, `${folder}/`);
  const stem = (path) => path.replace(SCRIPT_EXT, "");
  for (const path of paths) if (SCRIPT_EXT.test(path)) add(`module:${stem(path).toLowerCase()}`, path);

  const out = new Map();
  for (const [key, set] of groups) {
    if (set.size < 2) continue;
    // A module group is a clash only when the stems differ in case; a file or folder group always is.
    if (key.startsWith("module:") && new Set([...set].map(stem)).size < 2) continue;
    const group = [...set].sort();
    out.set(group.join("\n"), group);
  }
  return [...out.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}
