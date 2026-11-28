/**
 * One check for an asset file's `"format"` header (ADR 0474). Every JSON asset format reads its
 * header here: the exact id is accepted, so is the same id under the engine's former name
 * (`tranquility.material@1` for `myco.material@1`, ADR 0037), and a wrong or missing header is
 * reported in one wording. What a format does with a missing header, or with a header naming
 * another format, is declared in the table below rather than at each reader.
 *
 * Callers keep their own way of failing (throw, null, a problem list); the message comes from here.
 * Scene files keep their own versioned check with migrations (`migrateSceneFile`).
 */

/** What a reader does with a file whose header is absent. */
export type MissingHeader = "accept" | "reject";
/** What a reader does with a file whose header names another format: refuse it, or read it as this format with a warning. */
export type WrongHeader = "reject" | "read";

interface HeaderPolicy {
  missing: MissingHeader;
  wrong: WrongHeader;
}

/**
 * Each format's tolerance. A format not listed rejects both a missing and a wrong header.
 * Particle effects and skies were written without a header by early editors, so a missing one
 * reads as the format; a sky with another format's header is read anyway (it is only ever opened
 * as a sky).
 */
const POLICIES: Readonly<Record<string, HeaderPolicy>> = {
  "myco.material@1": { missing: "reject", wrong: "reject" },
  "myco.shader@1": { missing: "reject", wrong: "reject" },
  "myco.shadergraph@1": { missing: "reject", wrong: "reject" },
  "myco.shadersubgraph@1": { missing: "reject", wrong: "reject" },
  "myco.import@1": { missing: "reject", wrong: "reject" },
  "myco.particles@1": { missing: "accept", wrong: "reject" },
  "myco.particles@2": { missing: "accept", wrong: "reject" },
  "myco.particlesubgraph@1": { missing: "reject", wrong: "reject" },
  "myco.particleblock@1": { missing: "reject", wrong: "reject" },
  "myco.sky@1": { missing: "accept", wrong: "read" },
};
const STRICT: HeaderPolicy = { missing: "reject", wrong: "reject" };

const CURRENT_PREFIX = "myco.";
const LEGACY_PREFIX = "tranquility.";

/**
 * The outcome of reading a header. `format` is the matched id spelled as it is written today
 * (`myco.…`), or null when the header is missing and the format accepts that. `warning` is set
 * when the file is read despite naming another format. `fields` is `raw`, known to be an object.
 */
export type FormatCheck = { ok: true; format: string | null; warning?: string; fields: Record<string, unknown> } | { ok: false; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(" or ");

/**
 * Check `raw`'s `"format"` against `expected` (one id, or the ids a reader accepts; the first is
 * the one whose policy decides a missing header). `where` names the file in messages.
 */
export function checkFormat(raw: unknown, expected: string | readonly string[], where: string): FormatCheck {
  const ids = typeof expected === "string" ? [expected] : expected;
  const want = quoted(ids);
  if (!isRecord(raw)) return { ok: false, message: `${where}: expected a JSON object with "format": ${want}.` };
  const found = raw.format;
  const policy = POLICIES[ids[0]!] ?? STRICT;
  if (found === undefined) {
    return policy.missing === "accept" ? { ok: true, format: null, fields: raw } : { ok: false, message: `${where}: missing "format"; expected ${want}.` };
  }
  if (typeof found === "string") {
    const current = found.startsWith(LEGACY_PREFIX) ? CURRENT_PREFIX + found.slice(LEGACY_PREFIX.length) : found;
    if (ids.includes(current)) return { ok: true, format: current, fields: raw };
  }
  const message = `${where}: unknown format ${JSON.stringify(found)}; expected ${want}.`;
  return policy.wrong === "read" ? { ok: true, format: ids[0]!, warning: `${message} Reading it as "${ids[0]}".`, fields: raw } : { ok: false, message };
}
