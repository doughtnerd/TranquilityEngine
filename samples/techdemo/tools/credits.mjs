// The tech demo's credits, from LICENSES.md's third-party table (written by prepare-assets.mjs), so neither can drift
// from the licences:
//
//   node samples/techdemo/tools/credits.mjs      (also run by ui.mjs)
//
// It writes:
// - `CREDITS.md`: every third-party source with its author, licence and the files taken from it; sources whose
//   licence asks for attribution first and in full (the Khronos Rigged Figure, CC BY 4.0);
// - `ui/creditList.ts`: the in-game credits screen's list (ui/Credits.svelte).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLE } from "./lib.mjs";

/** The third-party sources in LICENSES.md's generated table, in its order: { title, site, url, author, licence, attribution, files }. */
export function thirdPartySources() {
  const text = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
  const block = text.slice(text.indexOf("<!-- prepare-assets:begin -->"), text.indexOf("<!-- prepare-assets:end -->"));
  const sources = new Map();
  for (const line of block.split("\n")) {
    const m = /^\| `([^`]+)` \| \[([^\]]+)\]\(([^)]+)\) \(([^)]+)\) \| ([^|]+) \| ([^|]+) \|/.exec(line);
    if (!m) continue;
    const [, file, title, url, site, author, licence] = m;
    if (!sources.has(title)) sources.set(title, { title, site: site.trim(), url, author: author.trim(), licence: licence.trim().replace(/ \(attribution required\)/, ""), attribution: !/CC0/.test(licence), files: [] });
    sources.get(title).files.push(file);
  }
  const list = [...sources.values()];
  if (!list.some((c) => c.attribution && /Rigged Figure/.test(c.title))) throw new Error("LICENSES.md: the Rigged Figure (CC BY 4.0) is missing");
  return list;
}

const LICENCE_URL = { "CC BY 4.0": "https://creativecommons.org/licenses/by/4.0/", "CC0 1.0": "https://creativecommons.org/publicdomain/zero/1.0/" };
/** What the sample did to an attributed source's files (CC BY asks to say whether changes were made). */
const CHANGES = { RiggedFigure: "copied unchanged" };

function creditsMarkdown(sources) {
  const attributed = sources.filter((s) => s.attribution), free = sources.filter((s) => !s.attribution);
  const files = (s) => s.files.filter((f) => !f.endsWith(".meta.json")).map((f) => `\`${f}\``).join(", ");
  const lines = [
    "# Golden Hour Harbour: credits",
    "",
    "Written by `tools/credits.mjs` from the third-party table of [LICENSES.md](LICENSES.md), which lists every file of the",
    "sample with its source; the in-game Credits screen shows the same list (`ui/creditList.ts`). Don't edit by hand: run",
    "the tool again after `tools/prepare-assets.mjs`.",
    "",
    "## Attribution required",
    "",
  ];
  for (const s of attributed) {
    const key = /\/Models\/(\w+)$/.exec(s.url)?.[1] ?? s.title;
    lines.push(
      `**${s.title}** (${s.site}), ${s.author}, licensed under [${s.licence}](${LICENCE_URL[s.licence] ?? s.url}).`,
      `Source: <${s.url}>. ${CHANGES[key] ? `${CHANGES[key][0].toUpperCase()}${CHANGES[key].slice(1)}` : "Modified for this sample"}: ${files(s)}.`,
      "",
    );
  }
  lines.push(
    "## CC0 (public domain), credited with thanks",
    "",
    "No attribution is required for these; they are credited anyway.",
    "",
    "| Source | Author | Licence | Files |",
    "|---|---|---|---|",
    ...free.map((s) => `| [${s.title}](${s.url}) (${s.site}) | ${s.author} | ${s.licence} | ${files(s)} |`),
    "",
    "## Made for this sample",
    "",
    "Everything else (scenes, prefabs, materials, generated textures and meshes, sound, music, the arcade's pixel art, UI,",
    "scripts) was made for this sample by the Myco Engine contributors, CC0 1.0; LICENSES.md names the tool that wrote each",
    "file.",
    "",
    "## Engine",
    "",
    "Myco Engine, with Babylon.js, Rapier, Howler and Svelte (their licences ship with the engine, not the sample).",
    "",
  );
  return lines.join("\n");
}

function creditListTs(sources) {
  const rows = sources.map((c) => `  { title: ${JSON.stringify(`${c.title} (${c.site})`)}, author: ${JSON.stringify(c.author)}, licence: ${JSON.stringify(c.licence)}, source: ${JSON.stringify(c.url)}, attribution: ${c.attribution} },`);
  return [
    "// The credits screen's list (ui/Credits.svelte): every third-party source of LICENSES.md, written by tools/credits.mjs",
    "// from its third-party table (as CREDITS.md is). Don't edit by hand: run the tool again after prepare-assets.mjs.",
    "",
    "/** A third-party source: what it is, who made it, its licence and where it's from; `attribution` when the licence asks for it. */",
    "export interface Credit {",
    "  readonly title: string;",
    "  readonly author: string;",
    "  readonly licence: string;",
    "  readonly source: string;",
    "  readonly attribution: boolean;",
    "}",
    "",
    "export const CREDITS: readonly Credit[] = [",
    ...rows,
    "];",
    "",
  ].join("\n");
}

/** Writes CREDITS.md and ui/creditList.ts; returns the files written with a note each. */
export function writeCredits() {
  const sources = thirdPartySources();
  writeFileSync(join(SAMPLE, "CREDITS.md"), creditsMarkdown(sources));
  writeFileSync(join(SAMPLE, "ui/creditList.ts"), creditListTs(sources));
  return [["CREDITS.md", "the sample's credits (through tools/credits.mjs)"], ["ui/creditList.ts", "the credits screen's list (through tools/credits.mjs)"]];
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const written = writeCredits();
  console.log(`${thirdPartySources().length} sources; wrote ${written.map(([f]) => f).join(", ")}`);
}
