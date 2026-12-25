//! The composer's own check of the text it gives out: what can be told of WGSL without a WGSL front end. Comments
//! (WGSL's block comments nest) end; `(`, `[` and `{` pair with their closers; no `#` is left outside a comment (a
//! directive the composer did not resolve, or one written mid-line). It is not a validator: types, names and
//! uniformity are naga's in CI and the browser's (Tint) at run time (`api-and-models.md` section 6.6). It exists so a
//! fault the composer can see is reported against the source file and line, not as a device error later.

/// A fault the check found: its 1-based line in the checked text and what it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fault {
    pub line: u32,
    pub kind: FaultKind,
}

/// What the check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FaultKind {
    /// A `/*` with no `*/`.
    UnclosedComment,
    /// An opener with no closer; the fault's line is the opener's.
    Unclosed(char),
    /// A closer with no opener.
    Unopened(char),
    /// A closer that does not match the innermost opener, which opened on `opened_at`.
    Mismatched {
        closer: char,
        opener: char,
        opened_at: u32,
    },
    /// A `#` outside a comment.
    StrayDirective,
}

impl core::fmt::Display for FaultKind {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match *self {
            FaultKind::UnclosedComment => write!(f, "a `/*` comment is not closed"),
            FaultKind::Unclosed(c) => write!(f, "a `{c}` is not closed"),
            FaultKind::Unopened(c) => write!(f, "a `{c}` closes nothing"),
            FaultKind::Mismatched {
                closer,
                opener,
                opened_at,
            } => {
                write!(f, "a `{closer}` closes the `{opener}` of line {opened_at}")
            }
            FaultKind::StrayDirective => {
                write!(f, "a `#` that is not a directive on a line of its own")
            }
        }
    }
}

/// How deep brackets may nest before the check gives up counting them (far deeper than any shader).
const DEPTH: usize = 256;

/// Checks `text` (already normalised: `\n` line endings). The first fault, in text order.
pub fn check(text: &str) -> Result<(), Fault> {
    let bytes = text.as_bytes();
    let mut line: u32 = 1;
    // Open brackets, innermost last: the character and its line. A fixed array, so the check allocates nothing.
    let mut open = [(0u8, 0u32); DEPTH];
    let mut depth = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'\n' => line += 1,
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                let start = line;
                let mut nesting = 1u32;
                i += 2;
                while nesting > 0 {
                    match bytes.get(i) {
                        None => {
                            return Err(Fault {
                                line: start,
                                kind: FaultKind::UnclosedComment,
                            })
                        }
                        Some(b'\n') => line += 1,
                        Some(b'/') if bytes.get(i + 1) == Some(&b'*') => {
                            nesting += 1;
                            i += 1;
                        }
                        Some(b'*') if bytes.get(i + 1) == Some(&b'/') => {
                            nesting -= 1;
                            i += 1;
                        }
                        _ => {}
                    }
                    i += 1;
                }
                continue;
            }
            b'(' | b'[' | b'{' => {
                if depth == DEPTH {
                    return Err(Fault {
                        line,
                        kind: FaultKind::Unclosed(b as char),
                    });
                }
                open[depth] = (b, line);
                depth += 1;
            }
            b')' | b']' | b'}' => {
                let opener = match b {
                    b')' => b'(',
                    b']' => b'[',
                    _ => b'{',
                };
                if depth == 0 {
                    return Err(Fault {
                        line,
                        kind: FaultKind::Unopened(b as char),
                    });
                }
                let (top, opened_at) = open[depth - 1];
                if top != opener {
                    return Err(Fault {
                        line,
                        kind: FaultKind::Mismatched {
                            closer: b as char,
                            opener: top as char,
                            opened_at,
                        },
                    });
                }
                depth -= 1;
            }
            b'#' => {
                return Err(Fault {
                    line,
                    kind: FaultKind::StrayDirective,
                })
            }
            _ => {}
        }
        i += 1;
    }
    if depth > 0 {
        let (top, opened_at) = open[depth - 1];
        return Err(Fault {
            line: opened_at,
            kind: FaultKind::Unclosed(top as char),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balanced_text_with_comments_passes() {
        assert_eq!(check("fn f() { let a = array<f32, 2>(1.0, 2.0)[0]; }\n// ( unclosed in a comment\n/* { /* nested ) */ */\n"), Ok(()));
    }

    #[test]
    fn faults_name_their_line() {
        assert_eq!(
            check("fn main( { }"),
            Err(Fault {
                line: 1,
                kind: FaultKind::Unclosed('(')
            })
        );
        assert_eq!(
            check("fn f() {\n}\n}"),
            Err(Fault {
                line: 3,
                kind: FaultKind::Unopened('}')
            })
        );
        assert_eq!(
            check("fn f() {\n  let a = (1;\n}"),
            Err(Fault {
                line: 3,
                kind: FaultKind::Mismatched {
                    closer: '}',
                    opener: '(',
                    opened_at: 2
                }
            })
        );
        assert_eq!(
            check("a\n/* /* */\n"),
            Err(Fault {
                line: 2,
                kind: FaultKind::UnclosedComment
            })
        );
        assert_eq!(
            check("a\nlet b = 1; #define X\n"),
            Err(Fault {
                line: 2,
                kind: FaultKind::StrayDirective
            })
        );
    }
}
