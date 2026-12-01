// ADR 0351 §7, ADR 0354 §6, split out of `packages.ts` by ADR 0535: which packages there are and what each holds. In a
// build, from the media table (each package's `.mycopak` URL and size, its language parts, and which sounds each holds);
// without one (editor Play, the dev server), from `audio.json`'s `packages` over the project's sources, by the same
// rule the export packs by (`packageContents`: each include a path, a folder or a glob, plus every dependency of what it
// matched, transitively), so a missing load shows before export. Parsed once per `audio.json`, platform and media table.
//
// Each package's language part is a loadable unit of its own, keyed `<name>|<code>` (`partKey`: `|` can't be in a
// package name, `whyNotPackageName`).
import { audioDependencies, defaultPackagingOptions, packageContents, shipsOn, type PackageDef, type PackagingOptions } from "../../../../engine/audio/packaging/definitions";
import { defaultEncodingConfig } from "../../../../engine/audio/encoding/format";
import { compileGlob, hasWildcard, literalPath } from "../../../../engine/audio/encoding/pathGlob";
import type { EncodingConfig } from "../../../../engine/audio/encoding/types";
import { parseAudioProject } from "../../../../engine/audio/project/format";
import { AUDIO_PROJECT_FILE } from "../../../../engine/audio/project/types";
import { fallbackChain } from "../../../../engine/localisation/languages";
import { Assets } from "../../../../engine/scene/Assets";
import { projectLanguages } from "../localisation/languageState";
import { entryPackages, installedAudio, mediaEntry } from "./mediaTable";

/** One loadable unit: a package's base, or one of its language parts. */
export interface Definition {
  readonly name: string;
  readonly preload: boolean;
  /** A build's package file URL; null over the sources. */
  readonly url: string | null;
  readonly bytes: number;
  /** Over the sources: whether the package holds the sound at `path`. A build answers from its media table. */
  holds(path: string): boolean;
  /** ADR 0354 §6: a build package's language parts (code → file), or null without. */
  readonly parts: Readonly<Record<string, { readonly url: string; readonly bytes: number }>> | null;
}

export interface Definitions {
  readonly list: readonly Definition[];
  readonly byName: ReadonlyMap<string, Definition>;
  /** Every loadable unit by key: each package's base (its name) and its language parts (`partKey`). */
  readonly units: ReadonlyMap<string, Definition>;
  readonly packaging: PackagingOptions;
  readonly config: EncodingConfig;
  /** From a build's media table (packaged bytes in `.mycopak` files), or over the sources. */
  readonly built: boolean;
}

/** A language part's unit key: `|` can't be in a package name (`whyNotPackageName`). */
export const partKey = (name: string, code: string): string => `${name}|${code}`;

/** The package a unit key belongs to. */
export const packageOfUnit = (key: string): string => key.split("|")[0]!;

/** Whether a unit key is a language part's. */
export const isPartKey = (key: string): boolean => key.includes("|");

/** A unit as messages and capture events name it: the package, or its part's file stem (`Dialogue.fr`). */
export const unitLabel = (key: string): string => key.replace("|", ".");

/** A unit as a warning names it: `"Forest"`, or `"Dialogue" (its fr part)`. */
export const unitInMessage = (key: string): string => (isPartKey(key) ? `"${packageOfUnit(key)}" (its ${key.slice(key.indexOf("|") + 1)} part)` : `"${key}"`);

/** `audio.json` as the runtime reads it (the same object until the file changes). */
let parsedFrom: { raw: unknown; platform: string; installed: unknown; defs: Definitions } | null = null;

const readAsset = (path: string): unknown => {
  try {
    return Assets.has(path) ? Assets.get(path) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Over the sources: what `def` holds, by the export's rule (`packageContents` over the project's files), worked out on
 * the first question. A glob include also matches a file added after that (it is matched against the path itself).
 */
function sourceHolds(def: PackageDef): (path: string) => boolean {
  const globs = def.include.filter(hasWildcard).map(compileGlob);
  let contents: Set<string> | null = null;
  return (path) => {
    contents ??= sourceContents(def);
    return contents.has(path) || globs.some((g) => g.matches(path));
  };
}

/**
 * `packageContents` over the files `Assets` lists, plus what it has without listing (a source need not list its files:
 * an exact include, and a dependency reported missing that `Assets` does have, are added and the contents worked out
 * again).
 */
function sourceContents(def: PackageDef): Set<string> {
  const deps = audioDependencies(readAsset, (p) => Assets.has(p));
  const files = new Set(Assets.paths());
  for (const inc of def.include) {
    const exact = literalPath(inc);
    if (exact !== null && Assets.has(exact)) files.add(exact);
  }
  for (;;) {
    const c = packageContents(def, [...files], deps);
    const unlisted = c.missing.filter((m) => !files.has(m.path) && Assets.has(m.path));
    if (unlisted.length === 0) return new Set(c.paths);
    for (const m of unlisted) files.add(m.path);
  }
}

/** The packages this build (or project) has for the platform, in `audio.json`'s order, with their units. */
export function definitions(): Definitions {
  const raw = readAsset(AUDIO_PROJECT_FILE);
  const installed = installedAudio();
  const platform = Assets.platform;
  if (parsedFrom && parsedFrom.raw === raw && parsedFrom.platform === platform && parsedFrom.installed === installed) return parsedFrom.defs;
  const project = raw === undefined ? null : parseAudioProject(raw).project;
  const packaging = project?.packaging ?? defaultPackagingOptions();
  const config = project?.encoding ?? defaultEncodingConfig();
  let list: Definition[];
  if (installed) {
    const media = installed.audio.media;
    const holders = new Map<string, Set<string>>();
    for (const [path, entry] of Object.entries(media)) for (const name of entryPackages(entry)) (holders.get(name) ?? holders.set(name, new Set()).get(name)!).add(path);
    list = installed.audio.packages.map((p) => ({ name: p.name, preload: p.preload, url: p.url, bytes: p.bytes, holds: (path: string) => holders.get(p.name)?.has(path) ?? false, parts: p.languages && Object.keys(p.languages).length ? p.languages : null }));
  } else {
    list = (project?.packages ?? []).filter((d) => shipsOn(d, platform)).map((d) => ({ name: d.name, preload: d.preload, url: null, bytes: 0, holds: sourceHolds(d), parts: null }));
  }
  const units = new Map<string, Definition>(list.map((d) => [d.name, d]));
  for (const d of list) {
    for (const [code, part] of Object.entries(d.parts ?? {})) units.set(partKey(d.name, code), { name: partKey(d.name, code), preload: false, url: part.url, bytes: part.bytes, holds: () => false, parts: null });
  }
  const defs: Definitions = { list, byName: new Map(list.map((d) => [d.name, d])), units, packaging, config, built: installed !== null };
  parsedFrom = { raw, platform, installed, defs };
  return defs;
}

/** Forgets the parsed definitions (the audio session's release). */
export function forgetDefinitions(): void {
  parsedFrom = null;
}

/**
 * The units holding the sound at project path `path` (a build's media table, or the definitions over the sources): its
 * packages, or for a localised sound their language parts (`partKey`) that hold it.
 */
export function holdersOf(path: string): readonly string[] {
  const defs = definitions();
  if (defs.built) {
    const entry = mediaEntry(path);
    if (!entry) return [];
    const names = entryPackages(entry);
    const languages = entry.languages ?? (entry.language ? [entry.language] : []);
    return languages.length ? names.flatMap((n) => languages.map((c) => partKey(n, c))) : names;
  }
  return defs.list.filter((d) => d.holds(path)).map((d) => d.name);
}

/** The part of `def` the language `code` loads: its chain's first language with a part, else the first part; null without parts. */
export function partCodeFor(def: Definition, code: string): string | null {
  if (!def.parts) return null;
  const codes = Object.keys(def.parts);
  for (const c of fallbackChain(projectLanguages(), code)) {
    const hit = codes.find((x) => x.toLowerCase() === c.toLowerCase());
    if (hit) return hit;
  }
  return codes[0] ?? null;
}
