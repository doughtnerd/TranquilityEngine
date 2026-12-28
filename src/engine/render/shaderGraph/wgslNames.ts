/**
 * What each name in a WGSL text stands for, by WGSL's own scope rules: enough to rewrite a project's code without
 * touching a parameter, a local or a struct's member that happens to have the same name. Pure text, no validation: a
 * text that is not WGSL gives some answer and never throws.
 *
 * The rules: a function's parameters belong to its body's scope; a local (`let`, `var`, `const`) is in scope from the
 * end of its own statement to its block's end; a `for`'s from its header to its body's end; a declaration at module
 * scope from anywhere. The composer's conditionals (`#if`, `#ifdef`, `#ifndef`, `#elif`, `#else`, `#endif`) are
 * followed branch by branch: a name that only some of them declare is `conditional` after the `#endif`, and one that
 * stands in a branch says so ({@link WgslName.branch}), so a reader can ask which keywords it is there for.
 *
 * **Names of the language's own** ({@link LANGUAGE} below): some places take a word no declaration can stand for,
 * whatever the text declares under that spelling (`@builtin(position)` beside a `const position`). They are found by
 * their place alone. A name is Unicode's (`XID_Start XID_Continue*`), as WGSL says.
 */

/**
 * - `module`: its declaration at module scope; `declared`: a parameter's or a local's;
 * - `bound`: a use of a parameter or a local; `global`: of a name the text declares at module scope; `free`: of one it
 *   does not declare; `conditional`: of a local declared in some branches only;
 * - `member`: a struct's member, where it is declared (`a: f32`) or read (`s.a`, a swizzle);
 * - `language`: an attribute's name, or a word of the language's in a place that takes no other.
 */
export type WgslUse = "module" | "declared" | "bound" | "global" | "free" | "conditional" | "member" | "language";

export interface WgslName {
  readonly name: string;
  readonly use: WgslUse;
  /** It stands in a branch of a conditional: whether it is there is the defines' to say. */
  readonly branch: boolean;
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

/**
 * A comment's line (it ends at any of WGSL's line breaks), a block comment's start, a conditional's line, a number, a
 * name, or any other character that is not blank.
 */
const TOKEN = /\/\/[^\n\v\f\r\u0085\u2028\u2029]*|\/\*|^[ \t]*#[^\n]*|(?:0[xX][\da-fA-F.]+|\d[\d.]*)\w*|[\p{XID_Start}_]\p{XID_Continue}*|[^\s\u0085\u200E\u200F]/gmu;
const NAME = /^[\p{XID_Start}_]/u;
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

/**
 * The places that take the language's own words: the attributes whose arguments are such (every other attribute's are
 * expressions), the directives, up to their `;`, and the types with an address space, a texel format or an access mode
 * among their template's arguments, by the arguments' places.
 */
const LANGUAGE = {
  attributes: new Set(["builtin", "interpolate", "diagnostic"]),
  directives: new Set(["enable", "requires", "diagnostic"]),
  template: (type: string): readonly number[] | null => (type === "ptr" ? [0, 2] : type.startsWith("texture_storage_") ? [0, 1] : null),
};

/** Which of `all` are the language's own names, by {@link LANGUAGE}. */
function languageNames(all: readonly Token[]): Set<number> {
  const out = new Set<number>();
  const text = (i: number): string => all[i]?.text ?? "";
  for (let i = 0; i < all.length; i++) {
    if (text(i) === "@") {
      out.add(i + 1);
      if (LANGUAGE.attributes.has(text(i + 1)) && text(i + 2) === "(") for (let k = i + 3; k < all.length && text(k) !== ")"; k++) out.add(k);
    } else if (LANGUAGE.directives.has(text(i)) && (i === 0 || text(i - 1) === ";" || text(i - 1)[0] === "#")) {
      for (; i < all.length && text(i) !== ";"; i++) out.add(i);
    } else if (text(i + 1) === "<") {
      const places = LANGUAGE.template(text(i));
      if (places === null) continue;
      // A `<` in a template's argument is another template's: a comparison there is in parentheses.
      for (let k = i + 2, place = 0, templates = 1, brackets = 0; k < all.length && templates > 0 && text(k) !== ";"; k++) {
        const t = text(k);
        if (t === "(" || t === "[") brackets++;
        else if (t === ")" || t === "]") brackets--;
        else if (brackets > 0) continue;
        else if (t === "<") templates++;
        else if (t === ">") templates--;
        else if (templates > 1) continue;
        else if (t === ",") place++;
        else if (places.includes(place)) out.add(k);
      }
    }
  }
  return out;
}

/** Every name in `code` but WGSL's declaring keywords, in text order. */
export function wgslNames(code: string): WgslName[] {
  const found: Found[] = [];
  const all = tokens(code), language = languageNames(all);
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
    else if (NAME.test(text)) {
      let use: WgslUse;
      if (language.has(i)) use = "language";
      else if (before === "." || (scope.kind === "struct" && after === ":")) use = "member";
      else if (DECLARES.has(text)) {
        at.declares = text;
        // `var<private> name`
        if (text === "var" && after === "<") while (i + 1 < all.length && all[i].text !== ">") i++;
        continue;
      } else if (at.declares) {
        use = scope.kind === "module" ? "module" : "declared";
        if (use === "declared") at.pending.push(text);
        if (at.declares === "fn") at.header = true;
        at.declares = null;
      } else if (at.header && after === ":") {
        use = "declared";
        at.pending.push(text);
      } else use = useOf(text);
      if (text === "for" && use === "free") at.scopes.push({ kind: "for", names: new Map() });
      found.push({ name: text, use, branch: conditionals.length > 0, start, end: start + text.length });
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
  for (const n of found) if (n.use === "free" && own.has(n.name)) n.use = "global";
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
