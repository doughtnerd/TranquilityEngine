/**
 * CSS's lexical rules the UI's CSS readers share (ADR 0585): escapes in identifiers and strings (`.hover\:bg`,
 * `#\31 23`), identifiers as CSS Syntax reads them, and comments in values. The stylesheet parser (whose `css-tree`
 * parser keeps names and raw values as written), the selector query reader and inline styles read through these, so
 * a class written `.a\:b` matches the class `a:b` wherever the selector comes from. Pure.
 */

const HEX = /[0-9a-fA-F]/;
const isSpace = (ch: string | undefined): boolean => ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";

/**
 * The escape at `text[at]` (a backslash): the character it stands for and where it ends. `\31 ` (up to six hex digits
 * and one whitespace) is a code point (zero, a surrogate or one past U+10FFFF is U+FFFD); `\:` is the character; a
 * backslash at the end is U+FFFD.
 */
function escapeAt(text: string, at: number): { char: string; end: number } {
  let i = at + 1;
  if (i >= text.length) return { char: "�", end: i };
  if (!HEX.test(text[i])) {
    const cp = text.codePointAt(i)!;
    const char = String.fromCodePoint(cp);
    return { char, end: i + char.length };
  }
  let hex = "";
  while (i < text.length && hex.length < 6 && HEX.test(text[i])) hex += text[i++];
  if (text[i] === "\r" && text[i + 1] === "\n") i += 2;
  else if (isSpace(text[i])) i++;
  const cp = parseInt(hex, 16);
  const ok = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
  return { char: ok ? String.fromCodePoint(cp) : "�", end: i };
}

/** `text` with its CSS escapes undone: `a\:b` → `a:b`, `x\31 ` → `x1`. */
export function unescapeCss(text: string): string {
  if (!text.includes("\\")) return text;
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "\\") {
      out += text[i++];
      continue;
    }
    const e = escapeAt(text, i);
    out += e.char;
    i = e.end;
  }
  return out;
}

const isNameStart = (ch: string): boolean => /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) > 0x7f;
const isName = (ch: string): boolean => isNameStart(ch) || /[0-9-]/.test(ch);
const validEscape = (text: string, i: number): boolean => text[i] === "\\" && text[i + 1] !== "\n";

/**
 * The identifier starting at `text[at]` (CSS Syntax's ident: `-x`, `--x`, `_x`, `x\:y`, non-ASCII), escapes undone,
 * and where it ends; null when none starts there.
 */
export function readCssIdent(text: string, at: number): { value: string; end: number } | null {
  let i = at;
  // Starts an identifier: a name-start character or an escape, after at most one hyphen; or two hyphens.
  const first = text[i] === "-" ? i + 1 : i;
  const starts = text[i] === "-" && text[i + 1] === "-" ? true : first < text.length && (isNameStart(text[first]) || validEscape(text, first));
  if (!starts) return null;
  let value = "";
  while (i < text.length) {
    const ch = text[i];
    if (validEscape(text, i)) {
      const e = escapeAt(text, i);
      value += e.char;
      i = e.end;
    } else if (isName(ch)) {
      value += ch;
      i++;
    } else break;
  }
  return { value, end: i };
}

/**
 * The quoted string starting at `text[at]` (a `"` or `'`): its value, escapes undone (a backslash before a newline
 * continues the line), and where it ends after the closing quote; null when the quote isn't closed.
 */
export function readCssString(text: string, at: number): { value: string; end: number } | null {
  const quote = text[at];
  let value = "";
  for (let i = at + 1; i < text.length; ) {
    const ch = text[i];
    if (ch === quote) return { value, end: i + 1 };
    if (ch === "\\") {
      if (text[i + 1] === "\n") {
        i += 2;
        continue;
      }
      const e = escapeAt(text, i);
      value += e.char;
      i = e.end;
      continue;
    }
    value += ch;
    i++;
  }
  return null;
}

/**
 * A declaration's value with its comments taken out, as CSS's tokenizer drops them: each comment becomes a space (it
 * separates tokens, `0/*x*\/4px` is two values), then the value is trimmed. Quoted strings and unquoted `url(…)` keep
 * their text.
 */
export function stripCssComments(value: string): string {
  if (!value.includes("/*")) return value;
  let out = "";
  for (let i = 0; i < value.length; ) {
    const ch = value[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < value.length && value[j] !== ch) j += value[j] === "\\" ? 2 : 1;
      out += value.slice(i, j + 1);
      i = j + 1;
    } else if ((ch === "u" || ch === "U") && !/[\w-]/.test(value[i - 1] ?? "") && /^url\(\s*[^"'\s)]/i.test(value.slice(i))) {
      const close = value.indexOf(")", i);
      const j = close < 0 ? value.length : close + 1;
      out += value.slice(i, j);
      i = j;
    } else if (ch === "/" && value[i + 1] === "*") {
      const close = value.indexOf("*/", i + 2);
      out += " ";
      i = close < 0 ? value.length : close + 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out.trim();
}
