//! Operators a browser refuses side by side without parentheses. WGSL has no precedence between some of them
//! (`a >> 4u & 15u`, `a & b == c`, `a && b || c`, `a + b << c`, `a < b < c`: https://www.w3.org/TR/WGSL/#operator-precedence-associativity),
//! and Tint refuses the module; naga takes them, so `tests/naga.rs` cannot tell. Every WGSL file of the core is read as
//! it stands, with every branch of its `#if`s.

use std::path::{Path, PathBuf};

/// A token and its line; names, numbers and punctuation alike.
type Token<'a> = (&'a str, u32);

/// `text` without its comments and its composer's lines (`#if` and the like).
fn tokens(text: &str) -> Vec<Token<'_>> {
    let bytes = text.as_bytes();
    let (mut out, mut at, mut line) = (Vec::new(), 0, 1);
    let mut fresh = true; // nothing but blanks since the line began
    while at < bytes.len() {
        let start = at;
        let rest = &text[at..];
        if bytes[at] == b'\n' {
            (line, fresh, at) = (line + 1, true, at + 1);
        } else if bytes[at].is_ascii_whitespace() {
            at += 1;
        } else if rest.starts_with("//") || (fresh && bytes[at] == b'#') {
            at += rest.find('\n').unwrap_or(rest.len());
        } else if rest.starts_with("/*") {
            let mut depth = 0;
            loop {
                match (bytes[at], bytes.get(at + 1)) {
                    (b'/', Some(b'*')) => (depth, at) = (depth + 1, at + 2),
                    (b'*', Some(b'/')) => (depth, at) = (depth - 1, at + 2),
                    (byte, _) => (line, at) = (line + u32::from(byte == b'\n'), at + 1),
                }
                if depth == 0 {
                    break;
                }
            }
        } else {
            fresh = false;
            let word = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_' || *b >= 0x80;
            if bytes[at].is_ascii_digit() || (bytes[at] == b'.' && bytes.get(at + 1).is_some_and(u8::is_ascii_digit)) {
                // a number, its fraction and exponent with it (`1.5e-3f`, `0xffu`)
                let hex = rest.starts_with("0x") || rest.starts_with("0X");
                while let Some(b) = bytes.get(at) {
                    let sign = matches!(b, b'+' | b'-') && !hex && matches!(bytes[at - 1], b'e' | b'E');
                    if !(word(b) || *b == b'.' || sign) {
                        break;
                    }
                    at += 1;
                }
            } else if word(&bytes[at]) {
                at += bytes[at..].iter().take_while(|b| word(b)).count();
            } else {
                const LONG: [&str; 20] = [
                    "<<=", ">>=", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "->", "+=", "-=", "*=", "/=", "%=", "&=", "|=",
                    "^=", "++",
                ];
                at += LONG.iter().find(|op| rest.starts_with(**op)).map_or(1, |op| op.len());
            }
            out.push((&text[start..at], line));
        }
    }
    out
}

/// Whether token `at` may end an operand, so that an operator after it has two sides.
fn ends_operand(token: &str) -> bool {
    let first = token.as_bytes()[0];
    first.is_ascii_alphanumeric() || first == b'_' || first == b'.' || matches!(token, ")" | "]")
}

/// The token after the template list that opens at `at` (`array<vec2u, 4>`), or none where `<` compares: a list closes
/// before anything that ends an expression, and holds no `&&` or `||` of its own level (the language's own rule).
fn template_end(tokens: &[Token<'_>], at: usize) -> Option<(usize, bool)> {
    let (mut angles, mut round) = (1u32, 0u32);
    for (place, (token, _)) in tokens.iter().enumerate().skip(at + 1) {
        match *token {
            "(" | "[" => round += 1,
            ")" | "]" if round == 0 => return None,
            ")" | "]" => round -= 1,
            _ if round > 0 => {}
            "<" => angles += 1,
            ">" if angles == 1 => return Some((place + 1, false)),
            ">" => angles -= 1,
            // both of a nested list's ends, or one and the start of a comparison
            ">>" if angles == 2 => return Some((place + 1, false)),
            ">>" if angles > 2 => angles -= 2,
            ">=" if angles == 1 => return Some((place + 1, true)),
            ";" | "{" | ":" | "=" | "&&" | "||" => return None,
            _ => {}
        }
    }
    None
}

const COMPARE: [&str; 6] = ["<", ">", "<=", ">=", "==", "!="];
const BITS: [&str; 3] = ["&", "|", "^"];
const SHIFT: [&str; 2] = ["<<", ">>"];
const SUMS: [&str; 5] = ["+", "-", "*", "/", "%"];
const LOGIC: [&str; 2] = ["&&", "||"];

/// What is wrong with the operators of one expression, its parts in brackets apart.
fn fault(operators: &[&str]) -> Option<String> {
    let of = |set: &[&str]| operators.iter().find(|op| set.contains(op)).copied();
    if let Some(logic) = of(&LOGIC) {
        if let Some(other) = operators.iter().find(|op| LOGIC.contains(op) && **op != logic) {
            return Some(format!("`{logic}` beside `{other}`"));
        }
        return operators.split(|op| *op == logic).find_map(fault);
    }
    if let Some(bits) = of(&BITS) {
        return operators.iter().find(|op| **op != bits).map(|other| format!("`{bits}` beside `{other}`"));
    }
    if let Some(compare) = of(&COMPARE) {
        let sides: Vec<_> = operators.split(|op| COMPARE.contains(op)).collect();
        return if sides.len() > 2 { Some(format!("`{compare}` beside another comparison")) } else { sides.into_iter().find_map(fault) };
    }
    let shift = of(&SHIFT)?;
    (operators.len() > 1).then(|| format!("`{shift}` beside `{}`", operators.iter().find(|op| **op != shift).unwrap_or(&shift)))
}

/// The faults of `text`: line and what.
fn faults(text: &str) -> Vec<(u32, String)> {
    let tokens = tokens(text);
    let mut found = Vec::new();
    // the operators of each expression that is open, innermost last
    let mut open: Vec<Vec<&str>> = vec![Vec::new()];
    let mut at = 0;
    while at < tokens.len() {
        let (token, line) = tokens[at];
        let mut close = |operators: &mut Vec<&str>| {
            if let Some(what) = fault(operators) {
                found.push((line, what));
            }
            operators.clear();
        };
        let two_sided = at > 0 && ends_operand(tokens[at - 1].0) && tokens[at - 1].0 != "return";
        match token {
            "(" | "[" => open.push(Vec::new()),
            ")" | "]" => {
                close(open.last_mut().unwrap());
                open.pop();
            }
            "<" if two_sided => {
                if let Some((next, compares)) = template_end(&tokens, at) {
                    // (what a list holds is types and constants; the end of one ends an operand)
                    if compares {
                        open.last_mut().unwrap().push(">=");
                    }
                    at = next;
                    // the list's end is an operand's, so a sign after it has two sides
                    if let Some((sign, _)) = tokens.get(at).filter(|(t, _)| SUMS.contains(t) || BITS.contains(t)) {
                        open.last_mut().unwrap().push(sign);
                        at += 1;
                    }
                    continue;
                }
                open.last_mut().unwrap().push(token);
            }
            _ if two_sided && [&COMPARE[..], &BITS, &SHIFT, &SUMS, &LOGIC].iter().any(|set| set.contains(&token)) => {
                open.last_mut().unwrap().push(token);
            }
            "," | ";" | "{" | "}" | ":" => close(open.last_mut().unwrap()),
            _ if token.ends_with('=') && !COMPARE.contains(&token) => close(open.last_mut().unwrap()),
            _ => {}
        }
        at += 1;
    }
    found
}

fn wgsl_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            wgsl_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "wgsl") {
            out.push(path);
        }
    }
}

#[test]
fn every_shader_of_the_core_has_the_parentheses_a_browser_wants() {
    let crates = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    wgsl_files(&crates.join("../../shaders"), &mut files);
    wgsl_files(&crates.join("../render-core/src"), &mut files);
    assert!(files.len() > 60, "{} files", files.len());
    let found: Vec<String> = files
        .iter()
        .flat_map(|path| {
            let text = std::fs::read_to_string(path).unwrap();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            faults(&text).into_iter().map(move |(line, what)| format!("{name}:{line}: {what}")).collect::<Vec<_>>()
        })
        .collect();
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn what_a_browser_refuses_is_found_and_what_it_takes_is_not() {
    for bad in [
        "let a = b >> 4u & 15u;",
        "let a = b & c == 0u;",
        "let a = b && c || d;",
        "let a = b + c << d;",
        "let a = b < c < d;",
        "let a = b & c | d;",
        "let a = b << c << d;",
        "f(1u, (b | c >> d));",
        "if (a.x & 3u) == 1u && b & 1u != 0u { }",
        "return x[a << 2u | b];",
        "let a = array<u32, 4>(b, c ^ d + e, f, g);",
        "a = b / vec2<f32>(c) << d;",
    ] {
        assert_eq!(faults(bad).len(), 1, "{bad}: {:?}", faults(bad));
    }
    for good in [
        "let a = (b >> 4u) & 15u;",
        "let a = b & c & d;",
        "let a = (b & c) == 0u && d + e * f < g;",
        "let a = b << (c + d);",
        "let a = -b * c - -d / 2.0e-3 + 1.5e+3f;",
        "var<storage, read_write> a: array<vec2<u32>>;",
        "let a = array<vec2<f32>, 4>(b) ;",
        "let a = select(b, c, d < e) + f32(g > h);",
        "let a = &b; *a = !c && ~d == e;",
        "for (var i = 0u; i < n && i <= m; i++) { a |= 1u << i; }",
        "a >>= b & c; // b >> c & d\n#if A && B || C\n/* a & b == c */ let d = 1;",
        "fn f(a: ptr<function, u32>) -> vec2<f32> { return -a; }",
    ] {
        assert_eq!(faults(good), [], "{good}");
    }
}
