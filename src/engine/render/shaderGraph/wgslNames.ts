/**
 * What each name in a WGSL text stands for, by WGSL's own scope rules: enough to rewrite a project's code without
 * touching a parameter, a local or a struct's member that happens to have the same name. Pure text, no validation: a
 * text that is not WGSL gives some answer and never throws.
 *
 * The rules: a function's parameters belong to its body's scope; a local (`let`, `var`, `const`) is in scope from the
 * end of its own statement to its block's end; a `for`'s from its header to its body's end; a declaration at module
 * scope from anywhere. The composer's conditionals (`#if`, `#ifdef`, `#ifndef`, `#elif`, `#else`, `#endif`) are
 * followed branch by branch: a name that only some of them declare is `conditional` after the `#endif`.
 */

/**
 * - `module`: its declaration at module scope; `declared`: a parameter's or a local's;
 * - `bound`: a use of one the text declares; `free`: of one it does not; `conditional`: declared in some branches only;
 * - `member`: a struct's member, where it is declared (`a: f32`) or read (`s.a`), or an attribute.
 */
export type WgslUse = "module" | "declared" | "bound" | "free" | "conditional" | "member";

export interface WgslName {
  readonly name: string;
  readonly use: WgslUse;
  /** Where it starts and ends in the text. */
  readonly start: number;
  readonly end: number;
}

type Found = { -readonly [K in keyof WgslName]: WgslName[K] };

/** The names a scope declares: true, or false where only some branches of a conditional do. */
interface Scope {
  readonly kind: "module" | "struct" | "block" | "for";
  readonly names: Map<string, boolean>;
}

/** Where the scan is: what a conditional's next branch starts from again. */
interface State {
  scopes: Scope[];
  /** Locals whose statement has not ended, or parameters whose body has not begun. */
  pending: string[];
  /** In a function's header, from its name to its body. */
  header: boolean;
  /** The keyword whose name comes next, or null. */
  declares: string | null;
}

const copy = (s: State): State => ({ ...s, pending: [...s.pending], scopes: s.scopes.map((scope) => ({ kind: scope.kind, names: new Map(scope.names) })) });

/** After an `#endif`: a name every branch declares is declared, one that some do is conditional. */
function join(branches: readonly State[]): State {
  const out = copy(branches[branches.length - 1]);
  if (branches.some((b) => b.scopes.length !== out.scopes.length)) return out;
  out.scopes.forEach((scope, i) => {
    const each = branches.map((b) => b.scopes[i].names);
    for (const name of new Set(each.flatMap((names) => [...names.keys()]))) scope.names.set(name, each.every((names) => names.get(name) === true));
  });
  return out;
}

/** A comment's line, a block comment's start, a conditional's line, a number, a name, or any other character. */
const TOKEN = /\/\/[^\n]*|\/\*|^[ \t]*#[^\n]*|(?:0[xX][\da-fA-F.]+|\d[\d.]*)\w*|[A-Za-z_]\w*|\S/gm;
const DECLARES = new Set(["let", "var", "const", "override", "fn", "struct", "alias"]);

/** The end of the block comment that starts at `at` (they nest). */
function commentEnd(code: string, at: number): number {
  const mark = /\/\*|\*\//g;
  mark.lastIndex = at;
  let depth = 0;
  for (let m = mark.exec(code); m; m = mark.exec(code)) {
    depth += m[0] === "/*" ? 1 : -1;
    if (depth === 0) return mark.lastIndex;
  }
  return code.length;
}

interface Token {
  readonly text: string;
  readonly start: number;
}

function tokens(code: string): Token[] {
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(code); m; m = TOKEN.exec(code)) {
    if (m[0] === "/*") TOKEN.lastIndex = commentEnd(code, m.index);
    else if (!m[0].startsWith("//")) out.push({ text: m[0].trimStart(), start: m.index + m[0].length - m[0].trimStart().length });
  }
  return out;
}

/** Every name in `code` but WGSL's declaring keywords, in text order. */
export function wgslNames(code: string): WgslName[] {
  const found: Found[] = [];
  const all = tokens(code);
  let at: State = { scopes: [{ kind: "module", names: new Map() }], pending: [], header: false, declares: null };
  const conditionals: { before: State; branches: State[]; hasElse: boolean }[] = [];

  const directive = (line: string): void => {
    const word = /^#\s*(\w*)/.exec(line)![1];
    if (word.startsWith("if")) conditionals.push({ before: copy(at), branches: [], hasElse: false });
    const open = conditionals.at(-1);
    if (!open) return;
    if (word === "elif" || word === "else") {
      open.branches.push(at);
      open.hasElse ||= word === "else";
      at = copy(open.before);
    } else if (word === "endif") {
      conditionals.pop();
      at = join([...(open.hasElse ? [] : [open.before]), ...open.branches, at]);
    }
  };

  const useOf = (name: string): WgslUse => {
    let otherwise: WgslUse = "free";
    for (let i = at.scopes.length - 1; i > 0; i--) {
      const declared = at.scopes[i].names.get(name);
      if (declared) return "bound";
      if (declared === false) otherwise = "conditional";
    }
    return otherwise;
  };

  const settle = (): void => {
    for (const name of at.pending) at.scopes.at(-1)!.names.set(name, true);
    at.pending = [];
  };

  for (let i = 0; i < all.length; i++) {
    const { text, start } = all[i];
    const before = all[i - 1]?.text, after = all[i + 1]?.text;
    const scope = at.scopes.at(-1)!;
    if (text[0] === "#") directive(text);
    else if (/^[A-Za-z_]/.test(text)) {
      if (DECLARES.has(text)) {
        at.declares = text;
        // `var<private> name`
        if (text === "var" && after === "<") while (i + 1 < all.length && all[i].text !== ">") i++;
        continue;
      }
      let use: WgslUse;
      if (before === "." || before === "@" || (scope.kind === "struct" && after === ":")) use = "member";
      else if (at.declares) {
        use = scope.kind === "module" ? "module" : "declared";
        if (use === "declared") at.pending.push(text);
        if (at.declares === "fn") at.header = true;
        at.declares = null;
      } else if (at.header && after === ":") {
        use = "declared";
        at.pending.push(text);
      } else use = useOf(text);
      if (text === "for" && use === "free") at.scopes.push({ kind: "for", names: new Map() });
      found.push({ name: text, use, start, end: start + text.length });
    } else if (text === "{") {
      const struct = scope.kind === "module" && !at.header;
      at.scopes.push({ kind: struct ? "struct" : "block", names: new Map() });
      settle();
      at.header = false;
    } else if (text === "}") {
      if (at.scopes.length > 1) at.scopes.pop();
      if (at.scopes.at(-1)!.kind === "for") at.scopes.pop();
    } else if (text === ";") settle();
  }

  const own = new Set(found.filter((n) => n.use === "module").map((n) => n.name));
  for (const n of found) if ((n.use === "free" || n.use === "conditional") && own.has(n.name)) n.use = "bound";
  return found;
}

/** `code` with each name that `to` gives another for replaced; the rest of the text, comments included, as it was. */
export function replaceNames(code: string, to: (name: WgslName) => string | null): string {
  let out = "", at = 0;
  for (const name of wgslNames(code)) {
    const other = to(name);
    if (other === null) continue;
    out += code.slice(at, name.start) + other;
    at = name.end;
  }
  return out + code.slice(at);
}
