// The public `myco` module as scripts and games see it: the declarations the engine library publishes and the code
// editor serves (`virtual:myco-types`, emitted with tsconfig.engine.json's settings). Its export list is recorded in
// `myco.exports.txt`, so a change to the public API shows up as a diff there (ADR 0447), and nothing it reaches names a
// renderer, physics or audio library (ADR 0010).
import ts from "typescript";
import declarations from "virtual:myco-types";
import { describe, expect, it } from "vitest";

const ROOT = "/types";
const files = new Map(Object.entries(declarations).map(([path, text]) => [`${ROOT}/${path}`, text]));

/** The relative module specifiers and the bare ones (packages) a declaration file imports or re-exports. */
function specifiersOf(text: string): string[] {
  const out: string[] = [];
  const info = ts.preProcessFile(text, true, true);
  for (const ref of info.importedFiles) out.push(ref.fileName);
  // `import("…")` type queries in declarations.
  for (const m of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]!);
  return out;
}

/** A relative specifier from `from`, as a key of `files` (`.d.ts` or `/index.d.ts`), or null. */
function resolve(from: string, spec: string): string | null {
  const base = from.slice(0, from.lastIndexOf("/"));
  const parts = `${base}/${spec}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== ".") out.push(p);
  }
  const path = out.join("/").replace(/\.(js|ts)$/, "");
  for (const candidate of [`${path}.d.ts`, `${path}/index.d.ts`]) if (files.has(candidate)) return candidate;
  return null;
}

/** Every declaration file `myco.d.ts` reaches, and the packages they import. */
function reach(): { files: Set<string>; packages: Map<string, string[]> } {
  const seen = new Set<string>();
  const packages = new Map<string, string[]>();
  const queue = [`${ROOT}/myco.d.ts`];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiersOf(files.get(file)!)) {
      if (spec.startsWith(".")) {
        const target = resolve(file, spec);
        if (target) queue.push(target);
      } else packages.set(spec, [...(packages.get(spec) ?? []), file.slice(ROOT.length + 1)]);
    }
  }
  return { files: seen, packages };
}

/** The folders of `files`, for the compiler host's `directoryExists`. */
const folders = new Set<string>();
for (const f of files.keys()) for (let i = f.lastIndexOf("/"); i > 0; i = f.lastIndexOf("/", i - 1)) folders.add(f.slice(0, i));
/** Whether `f` is under the declarations' root, which is all in memory (never looked for on disk). */
const inRoot = (f: string) => f === ROOT || f.startsWith(`${ROOT}/`);
/**
 * The declarations and TypeScript's libs, parsed once for every program of this file, as an editor's language service
 * shares them between its programs: each program parses about 4 MB otherwise.
 */
const parsed = new Map<string, ts.SourceFile>();

/** A program over the declarations, rooted at `roots`; `extra` adds files (a script that imports them). */
function declarationProgram(roots: string[], extra: ReadonlyMap<string, string> = new Map()): ts.Program {
  const options: ts.CompilerOptions = { noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [], skipLibCheck: true, strict: true };
  const host = ts.createCompilerHost(options);
  const fileExists = (f: string) => files.has(f) || extra.has(f) || (!inRoot(f) && ts.sys.fileExists(f));
  const readFile = (f: string) => files.get(f) ?? extra.get(f) ?? (inRoot(f) ? undefined : ts.sys.readFile(f));
  Object.assign(host, {
    fileExists,
    readFile,
    directoryExists: (d: string) => folders.has(d) || (!inRoot(d) && ts.sys.directoryExists(d)),
    getCurrentDirectory: () => ROOT,
    getSourceFile: (f: string, version: ts.ScriptTarget) => {
      if (extra.has(f)) return ts.createSourceFile(f, extra.get(f)!, version);
      const cached = parsed.get(f);
      if (cached && cached.languageVersion === version) return cached;
      const text = readFile(f);
      if (text === undefined) return undefined;
      const file = ts.createSourceFile(f, text, version);
      parsed.set(f, file);
      return file;
    },
  });
  return ts.createProgram({ rootNames: roots, options, host });
}

/** `myco`'s exports, one `name: value|type` line each, sorted. */
function exportList(): string {
  const program = declarationProgram([`${ROOT}/myco.d.ts`]);
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(program.getSourceFile(`${ROOT}/myco.d.ts`)!)!;
  return checker
    .getExportsOfModule(module)
    .map((s) => {
      const target = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
      return `${s.name}: ${target.flags & ts.SymbolFlags.Value ? "value" : "type"}`;
    })
    .sort()
    .join("\n");
}

describe("the public myco module", () => {
  it("exports exactly the recorded names (a public API change is a diff of myco.exports.txt)", async () => {
    const list = exportList();
    expect(list.split("\n").length).toBeGreaterThan(500);
    await expect(`${list}\n`).toMatchFileSnapshot("./myco.exports.txt");
    // A program over every declaration the module reaches, each export resolved: 2-3 s of checking on an idle machine. That
    // work is the check, so the budget is sized for it on a loaded one (as for the script below).
  }, 30_000);

  it("reaches no Babylon.js, three.js, Rapier or Howler type through its declarations (ADR 0010)", () => {
    const { files: reached, packages } = reach();
    // The walk works: it reaches the core and the plugins' public modules.
    expect(reached.size).toBeGreaterThan(100);
    expect([...reached].some((f) => f.includes("/plugins/sky/"))).toBe(true);
    const banned = [...packages].filter(([name]) => /^(@babylonjs\/|three($|\/)|@dimforge\/|howler($|\/))/.test(name));
    expect(banned).toEqual([]);
  });

  it("types what domains merge into the core for a script (ADR 0509): settings sections, `input`, music, marker and water hooks", () => {
    const script = `/script/check.ts`;
    const source = [
      `import { GameBehavior, type ProjectSettings, type MusicEvent, type AudioMarkerEvent, type WaterSplashEvent, type WaterImpactEvent } from "../types/myco";`,
      `export class Check extends GameBehavior {`,
      `  read(s: ProjectSettings): unknown[] {`,
      `    return [s.languages.list[0]!.code, s.subtitles.defaults.size, s.lighting2D.blendStyles[0]!.name, s.navigation.agentTypes.length, s.display.width];`,
      `  }`,
      `  update(): void { this.input.vector2("move").x.toFixed(); this.input.performed("jump") satisfies boolean; }`,
      `  onMusicBeat(e: MusicEvent): void { e.bar.toFixed(); }`,
      `  onAudioMarker(e: AudioMarkerEvent): void { e.name.trim(); }`,
      `  onWaterSplash(e: WaterSplashEvent): void { e.position.x.toFixed(); e.surface.waveScale.toFixed(); }`,
      `  onWaterImpact(e: WaterImpactEvent): void { e.normal.y.toFixed(); e.surface.waveScale.toFixed(); e.kind satisfies "wall" | "hull"; }`,
      `}`,
    ].join("\n");
    const program = declarationProgram([`${ROOT}/myco.d.ts`, script], new Map([[script, source]]));
    const errors = program.getSemanticDiagnostics(program.getSourceFile(script)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(errors).toEqual([]);
  }, 30_000);
});
