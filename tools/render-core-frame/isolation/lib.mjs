// The isolation check's pure parts (task C26): which files of a build are the render core's, the size sums, the command
// line and the report's text. run.mjs does the file copying, the serving and the browser; nothing here touches either.
// Run the tests: node --test tools/render-core-frame/isolation/lib.test.mjs (or `npm run test:tools`).

/**
 * What the render core ships, by the names the build gives it. `src/engine/render/core/wasm/` holds `myco_render.wasm`,
 * `myco_render_null.wasm`, `myco_render_page.wasm`, their glue (`myco_render.js`, `myco_render_null.js`) and the
 * declaration files; a bundler adds a content hash to an emitted name (`myco_render-3fa9c1.wasm`, `myco_render.3fa9c1.js`).
 * A file is the core's when its name is `myco_render` (or `_null`/`_page`), then an optional hash, then an extension, or
 * when its path runs through the core's own folder.
 */
const CORE_NAME = /^myco_render(?:_null|_page)?(?:[-.][\w-]+)?(?:\.d)?\.(?:wasm|wgsl|js|mjs|ts|map|json)$/i;
const CORE_FOLDER = /(?:^|\/)render\/core\/wasm\//;

const slashed = (path) => path.replace(/\\/g, "/");

/** Whether the file at `path` (relative to the build's root, either slash) is one of the render core's. */
export function isCoreFile(path, extra = []) {
  const p = slashed(path);
  const name = p.slice(p.lastIndexOf("/") + 1);
  return CORE_NAME.test(name) || CORE_FOLDER.test(p) || extra.some((re) => re.test(p));
}

/** The core's files among `files` (`{ path, size }`), sorted by path. */
export function findCoreFiles(files, extra = []) {
  return files.filter((f) => isCoreFile(f.path, extra)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The sum of the files' sizes in bytes. */
export function totalSize(files) {
  return files.reduce((sum, f) => sum + f.size, 0);
}

/** The sizes of a build: with everything, the core's files alone, and without them. */
export function sizes(files, extra = []) {
  const core = findCoreFiles(files, extra);
  const all = totalSize(files);
  const coreBytes = totalSize(core);
  return { files: files.length, coreFiles: core.length, withCore: all, core: coreBytes, withoutCore: all - coreBytes };
}

/** A byte count as text: `1.5 MB`, `812 KB`, `37 B`. */
export function bytesText(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** The command line: `--build DIR` (the sample's export), `--editor DIR` (default dist/editor), the rest as listed in usage(). */
export function parseArgs(argv, root = ".") {
  const o = { build: null, editor: `${root}/dist/editor`, sample: "flappy", out: `${root}/test-results/render-core-frame/isolation`, browser: "msedge", headless: false, isolated: false, frames: 30, timeout: 60, settle: 3, keep: false, port: 0, extra: [] };
  const num = (flag, v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${flag} wants a number, not "${v}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} wants a value`);
      return argv[++i];
    };
    if (a === "--build") o.build = value();
    else if (a === "--editor") o.editor = value();
    else if (a === "--sample") o.sample = value();
    else if (a === "--out") o.out = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--frames") o.frames = num(a, value());
    else if (a === "--timeout") o.timeout = num(a, value());
    else if (a === "--settle") o.settle = num(a, value());
    else if (a === "--port") o.port = num(a, value());
    else if (a === "--core-file") o.extra.push(new RegExp(value()));
    else if (a === "--headless") o.headless = true;
    else if (a === "--isolated") o.isolated = true;
    else if (a === "--keep") o.keep = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.build) throw new Error("--build DIR is required: the sample's export, from `npm run export -- samples/<name> --out DIR`");
  return o;
}

export function usage() {
  return `node tools/render-core-frame/isolation/run.mjs --build DIR [options]
  --build DIR        a built export of a sample (npm run export -- samples/<name> --out DIR); required
  --editor DIR       the built editor (default dist/editor)
  --sample NAME      the sample the editor opens (default flappy)
  --out DIR          where report.txt and report.json go (default test-results/render-core-frame/isolation)
  --browser NAME     msedge | chrome | chromium (default msedge); --headless
  --isolated         serve with COOP/COEP headers (default: none, so crossOriginIsolated reads what a plain host gives)
  --frames N         frames the page must step (default 30); --timeout SECONDS (60); --settle SECONDS of quiet after (3)
  --core-file REGEX  one more path pattern counted as the core's
  --keep             keep the scratch copies (printed)`;
}

/** The part of a page's result a verdict reads: no problems listed, frames stepped, switches off. */
export function pageProblems(page) {
  const problems = [];
  if (page.loadError) problems.push(`did not load: ${page.loadError}`);
  if (!page.loadError && !(page.frames >= page.framesWanted)) problems.push(`stepped ${page.frames ?? 0} frames, wanted ${page.framesWanted}`);
  for (const [name, on] of Object.entries(page.switches ?? {})) if (on) problems.push(`Graphics.renderCore.${name} is on`);
  for (const e of page.consoleErrors ?? []) problems.push(`console error: ${e}`);
  for (const e of page.pageErrors ?? []) problems.push(`uncaught error: ${e}`);
  for (const r of page.failedRequests ?? []) problems.push(`failed request: ${r}`);
  return problems;
}

/** One page's verdict: `{ ...page, problems, ok }`. */
export function judge(page) {
  const problems = pageProblems(page);
  return { ...page, problems, ok: problems.length === 0 };
}

/** The report's text: one block per copy (sizes, files deleted, page facts, problems), then the verdict line. */
export function reportText(run) {
  const lines = [`render core isolation check: ${run.when}`, `browser: ${run.browser}; served ${run.isolated ? "with COOP/COEP headers" : "without COOP/COEP headers"}`, ""];
  for (const c of run.copies) {
    const s = c.sizes;
    lines.push(`${c.name} (${c.source})`);
    lines.push(`  size: ${bytesText(s.withCore)} with the core, ${bytesText(s.withoutCore)} without (${bytesText(s.core)} in ${s.coreFiles} core file${s.coreFiles === 1 ? "" : "s"}; ${s.files} files)`);
    lines.push(`  deleted: ${c.deleted.length ? c.deleted.join(", ") : "nothing: no core file was found, so this proves nothing"}`);
    const p = c.page;
    lines.push(`  page: ${p.url}`);
    lines.push(`  frames stepped: ${p.frames ?? "n/a"} (wanted ${p.framesWanted}); crossOriginIsolated: ${p.crossOriginIsolated ?? "n/a"}`);
    lines.push(`  Graphics.renderCore: ${p.switches ? Object.entries(p.switches).map(([k, v]) => `${k}=${v}`).join(" ") : "not readable"}`);
    lines.push(`  console errors: ${p.consoleErrors?.length ?? 0}; failed requests: ${p.failedRequests?.length ?? 0}`);
    if (c.problems.length) for (const x of c.problems) lines.push(`  PROBLEM: ${x}`);
    lines.push(`  ${c.ok ? "PASS" : "FAIL"}`);
    lines.push("");
  }
  const bad = run.copies.filter((c) => !c.ok || c.deleted.length === 0);
  lines.push(bad.length === 0 ? "PASS: both run with the core's files deleted and every switch off." : `FAIL: ${bad.map((c) => c.name).join(", ")}`);
  return lines.join("\n") + "\n";
}

/** Whether the run as a whole passed (every copy ok, and a core file was deleted from each). */
export function runOk(run) {
  return run.copies.every((c) => c.ok && c.deleted.length > 0);
}
