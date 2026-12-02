/**
 * One check for an asset file's `"format"` header (ADR 0474, 0478). Every JSON asset format reads
 * its header here: the exact id is accepted, so is the same id under the engine's former name
 * (`tranquility.material@1` for `myco.material@1`, ADR 0037), and a wrong or missing header is
 * reported in one wording. What a format does with a missing header, or with a header naming
 * another format, is declared in the table below rather than at each reader.
 *
 * Callers keep their own way of failing (throw, null, a problem list); the message comes from here.
 * Scene files keep their own versioned check with migrations (`migrateSceneFile`).
 */

/**
 * What a reader does with a file whose header is absent: read it silently, read it with a warning
 * (ADR 0478), or refuse it.
 */
export type MissingHeader = "accept" | "warn" | "reject";
/** What a reader does with a file whose header names another format: refuse it, or read it as this format with a warning. */
export type WrongHeader = "reject" | "read";

interface HeaderPolicy {
  missing: MissingHeader;
  wrong: WrongHeader;
}

/** Report a missing or wrong header, then read the file anyway (ADR 0478). */
const LENIENT: HeaderPolicy = { missing: "warn", wrong: "read" };
/** Refuse a missing or wrong header (also what a format missing from the table gets). */
const STRICT: HeaderPolicy = { missing: "reject", wrong: "reject" };

/**
 * Each format's tolerance. A format not listed rejects both a missing and a wrong header.
 * Particle effects and skies were written without a header by early editors, so a missing one
 * reads as the format; a sky with another format's header is read anyway (it is only ever opened
 * as a sky). Cubemaps (often hand-written) and sample source versions read a header-less file but
 * refuse another format's. Audio, localisation and animation data, and take notes, are lenient:
 * a missing or wrong header is reported and the file is read anyway. The editor's machine caches
 * (ADR 0502: history slots and history files, audio peaks, saved layouts, the worlds graph's
 * positions) are strict: a cache without its own header is discarded, never read as another format.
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
  "myco.effecttype@1": STRICT,
  "myco.sky@1": { missing: "accept", wrong: "read" },
  "myco.cubemap@1": { missing: "accept", wrong: "reject" },
  "myco.sampleVersions@1": { missing: "accept", wrong: "reject" },
  "myco.audio@1": LENIENT,
  "myco.playlist@1": LENIENT,
  "myco.generator@1": LENIENT,
  "myco.sample@1": LENIENT,
  "myco.attenuation@1": LENIENT,
  "myco.audioscene@1": LENIENT,
  "myco.audioscene@2": LENIENT,
  "myco.audioevent@1": LENIENT,
  "myco.dialogue@1": LENIENT,
  "myco.lines@1": LENIENT,
  "myco.lineindex@1": LENIENT,
  "myco.takenotes@1": LENIENT,
  "myco.strings@1": LENIENT,
  "myco.strings.build@1": LENIENT,
  "myco.translation@1": LENIENT,
  "myco.timeline@1": LENIENT,
  "myco.anim-source@1": LENIENT,
  "myco.mask@1": LENIENT,
  "myco.animgraph-source@1": LENIENT,
  "myco.skelprofile@1": LENIENT,
  "myco.posedb-source@1": LENIENT,
  "myco.history-slot@1": STRICT,
  "myco.history@1": STRICT,
  "myco.peaks@1": STRICT,
  "myco.layout@1": STRICT,
  "myco.worldsGraph@1": STRICT,
};

const CURRENT_PREFIX = "myco.";
const LEGACY_PREFIX = "tranquility.";

/**
 * The outcome of reading a header. `format` is the matched id spelled as it is written today
 * (`myco.…`), or null when the header is missing and the format accepts that silently. `warning`
 * is set when the file is read despite a missing header or one naming another format (`format` is
 * then the first expected id). On a refusal, `newer` is the header (spelled as today) when it names
 * a later version of an expected format (`myco.audiopack@2` where `@1` is read), so a reader can
 * say "update Myco" rather than "wrong file". `fields` is `raw`, known to be an object.
 */
export type FormatCheck =
  | { ok: true; format: string | null; warning?: string; fields: Record<string, unknown> }
  | { ok: false; message: string; newer?: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const quoted = (ids: readonly string[]) => ids.map((id) => `"${id}"`).join(" or ");
const VERSIONED = /^(.+)@([1-9][0-9]*)$/;

/** True when `found` is a later version of an expected id and no expected id of that name is as late. */
function isNewer(found: string, ids: readonly string[]): boolean {
  const f = VERSIONED.exec(found);
  if (!f) return false;
  const versions = ids.flatMap((id) => {
    const m = VERSIONED.exec(id);
    return m && m[1] === f[1] ? [Number(m[2])] : [];
  });
  return versions.length > 0 && versions.every((v) => v < Number(f[2]));
}

/**
 * Check `raw`'s `"format"` against `expected` (one id, or the ids a reader accepts; the first is
 * the one whose policy decides, and the one a file read anyway is read as). `where` names the file
 * in messages.
 */
export function checkFormat(raw: unknown, expected: string | readonly string[], where: string): FormatCheck {
  const ids = typeof expected === "string" ? [expected] : expected;
  const want = quoted(ids);
  if (!isRecord(raw)) return { ok: false, message: `${where}: expected a JSON object with "format": ${want}.` };
  const found = raw.format;
  const policy = POLICIES[ids[0]!] ?? STRICT;
  const readAs = ` Reading it as "${ids[0]}".`;
  if (found === undefined) {
    const message = `${where}: missing "format"; expected ${want}.`;
    if (policy.missing === "accept") return { ok: true, format: null, fields: raw };
    return policy.missing === "warn" ? { ok: true, format: ids[0]!, warning: message + readAs, fields: raw } : { ok: false, message };
  }
  const current = typeof found === "string" && found.startsWith(LEGACY_PREFIX) ? CURRENT_PREFIX + found.slice(LEGACY_PREFIX.length) : found;
  if (typeof current === "string" && ids.includes(current)) return { ok: true, format: current, fields: raw };
  // A later version of this very format is refused whatever the policy (ADR 0587): read as the older version, its new
  // fields would be dropped, and saving it would write the older version over them.
  if (typeof current === "string" && isNewer(current, ids)) {
    return { ok: false, message: `${where}: format ${JSON.stringify(found)} is newer than this build reads (${want}); update Myco to open it.`, newer: current };
  }
  const message = `${where}: unknown format ${JSON.stringify(found)}; expected ${want}.`;
  if (policy.wrong === "read") return { ok: true, format: ids[0]!, warning: message + readAs, fields: raw };
  return { ok: false, message };
}

/**
 * For a lenient reader that keeps a problem list: what to report about `raw`'s header, or null
 * when there is nothing to say (the refusal's message, or the warning of a file read anyway).
 */
export function formatProblem(raw: unknown, expected: string | readonly string[], where: string): string | null {
  const check = checkFormat(raw, expected, where);
  return check.ok ? (check.warning ?? null) : check.message;
}
