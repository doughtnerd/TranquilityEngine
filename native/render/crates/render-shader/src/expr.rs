//! The condition of `#if` and `#elif` (`api-and-models.md` section 6.4): integers, define names, `defined(NAME)` (or
//! `defined NAME`), `!`, `&&`, `||`, the six comparisons and parentheses. C's precedence: `!`, then `<` `<=` `>`
//! `>=`, then `==` `!=`, then `&&`, then `||`. A value is an `i64`; a comparison, `!`, `&&` and `||` give 1 or 0;
//! a condition holds when its value is not 0.
//!
//! **A name that is not defined is an error** where its value is needed (C reads it as 0, which hides a misspelt
//! name). `&&` and `||` stop early, so `defined(N) && N > 2` is the way to test the value of a name that may be
//! missing. No arithmetic (the design names comparisons only).

use alloc::string::{String, ToString};

/// Why a condition could not be evaluated.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExprError {
    /// The text is not a condition; the reason says where it stopped.
    Syntax(&'static str),
    /// A name whose value is needed is not defined.
    Undefined(String),
}

/// Looks a define's value up.
pub(crate) trait Values {
    fn value(&self, name: &str) -> Option<i64>;
}

/// Evaluates `text` against `values`.
pub(crate) fn evaluate(text: &str, values: &dyn Values) -> Result<bool, ExprError> {
    let mut parser = Parser {
        text: text.as_bytes(),
        at: 0,
        values,
    };
    let value = parser.or(true)?;
    parser.skip_space();
    if parser.at != parser.text.len() {
        return Err(ExprError::Syntax("unexpected text after the condition"));
    }
    Ok(value != 0)
}

struct Parser<'a> {
    text: &'a [u8],
    at: usize,
    values: &'a dyn Values,
}

/// Whether `b` may start a name.
fn name_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

/// Whether `b` may continue a name.
fn name_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

impl<'a> Parser<'a> {
    fn skip_space(&mut self) {
        while self.at < self.text.len()
            && (self.text[self.at] == b' ' || self.text[self.at] == b'\t')
        {
            self.at += 1;
        }
    }

    /// Consumes `token` if the text continues with it.
    fn eat(&mut self, token: &str) -> bool {
        self.skip_space();
        if self.text[self.at..].starts_with(token.as_bytes()) {
            self.at += token.len();
            true
        } else {
            false
        }
    }

    // Each level takes `eval`: false where `&&` or `||` has already decided, so names there are parsed, not looked up.

    fn or(&mut self, eval: bool) -> Result<i64, ExprError> {
        let mut value = self.and(eval)?;
        while self.eat("||") {
            let decided = value != 0;
            let right = self.and(eval && !decided)?;
            value = (decided || right != 0) as i64;
        }
        Ok(value)
    }

    fn and(&mut self, eval: bool) -> Result<i64, ExprError> {
        let mut value = self.equality(eval)?;
        while self.eat("&&") {
            let decided = value == 0;
            let right = self.equality(eval && !decided)?;
            value = (!decided && right != 0) as i64;
        }
        Ok(value)
    }

    fn equality(&mut self, eval: bool) -> Result<i64, ExprError> {
        let mut value = self.relation(eval)?;
        loop {
            if self.eat("==") {
                value = (value == self.relation(eval)?) as i64;
            } else if self.eat("!=") {
                value = (value != self.relation(eval)?) as i64;
            } else {
                return Ok(value);
            }
        }
    }

    fn relation(&mut self, eval: bool) -> Result<i64, ExprError> {
        let mut value = self.unary(eval)?;
        loop {
            // Two-character operators first, so `<=` is not read as `<`.
            if self.eat("<=") {
                value = (value <= self.unary(eval)?) as i64;
            } else if self.eat(">=") {
                value = (value >= self.unary(eval)?) as i64;
            } else if self.eat("<") {
                value = (value < self.unary(eval)?) as i64;
            } else if self.eat(">") {
                value = (value > self.unary(eval)?) as i64;
            } else {
                return Ok(value);
            }
        }
    }

    fn unary(&mut self, eval: bool) -> Result<i64, ExprError> {
        self.skip_space();
        // `!` but not `!=`, which only follows a value.
        if self.text.get(self.at) == Some(&b'!') && self.text.get(self.at + 1) != Some(&b'=') {
            self.at += 1;
            return Ok((self.unary(eval)? == 0) as i64);
        }
        self.primary(eval)
    }

    fn primary(&mut self, eval: bool) -> Result<i64, ExprError> {
        self.skip_space();
        let Some(&first) = self.text.get(self.at) else {
            return Err(ExprError::Syntax(
                "a value is missing at the end of the condition",
            ));
        };
        if first == b'(' {
            self.at += 1;
            let value = self.or(eval)?;
            if !self.eat(")") {
                return Err(ExprError::Syntax("a `(` is not closed"));
            }
            return Ok(value);
        }
        if first.is_ascii_digit() || first == b'-' {
            return self.integer();
        }
        if name_start(first) {
            let name = self.name();
            if name == "defined" {
                let parenthesised = self.eat("(");
                self.skip_space();
                if !self.text.get(self.at).is_some_and(|&b| name_start(b)) {
                    return Err(ExprError::Syntax("`defined` takes a name"));
                }
                let name = self.name();
                if parenthesised && !self.eat(")") {
                    return Err(ExprError::Syntax("`defined(` is not closed"));
                }
                return Ok(self.values.value(name).is_some() as i64);
            }
            if !eval {
                return Ok(0);
            }
            return self
                .values
                .value(name)
                .ok_or_else(|| ExprError::Undefined(name.to_string()));
        }
        Err(ExprError::Syntax(
            "expected a number, a name, `defined`, `!` or `(`",
        ))
    }

    fn name(&mut self) -> &'a str {
        let text: &'a [u8] = self.text;
        let start = self.at;
        while self.at < text.len() && name_char(text[self.at]) {
            self.at += 1;
        }
        // Only ASCII bytes were taken, so this is a valid str.
        core::str::from_utf8(&text[start..self.at]).unwrap_or("")
    }

    fn integer(&mut self) -> Result<i64, ExprError> {
        let start = self.at;
        if self.text[self.at] == b'-' {
            self.at += 1;
        }
        while self.at < self.text.len() && name_char(self.text[self.at]) {
            self.at += 1;
        }
        let token = core::str::from_utf8(&self.text[start..self.at]).unwrap_or("");
        parse_integer(token).ok_or(ExprError::Syntax("not an integer"))
    }
}

/// An integer as a define's value or a condition writes it: decimal, or hexadecimal after `0x`, optionally negative.
pub(crate) fn parse_integer(token: &str) -> Option<i64> {
    let (negative, digits) = match token.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, token),
    };
    let magnitude = if let Some(hex) = digits
        .strip_prefix("0x")
        .or_else(|| digits.strip_prefix("0X"))
    {
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        i64::from_str_radix(hex, 16).ok()?
    } else {
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        digits.parse::<i64>().ok()?
    };
    Some(if negative { -magnitude } else { magnitude })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Map(&'static [(&'static str, i64)]);
    impl Values for Map {
        fn value(&self, name: &str) -> Option<i64> {
            self.0.iter().find(|(n, _)| *n == name).map(|(_, v)| *v)
        }
    }
    const M: Map = Map(&[("A", 1), ("B", 0), ("N", 3)]);

    fn eval(text: &str) -> Result<bool, ExprError> {
        evaluate(text, &M)
    }

    #[test]
    fn values_and_operators() {
        assert_eq!(eval("A"), Ok(true));
        assert_eq!(eval("B"), Ok(false));
        assert_eq!(eval("!B"), Ok(true));
        assert_eq!(eval("A && !B"), Ok(true));
        assert_eq!(eval("B || N == 3"), Ok(true));
        assert_eq!(
            eval("N >= 3 && N < 4 && N != 2 && N <= 3 && N > 2"),
            Ok(true)
        );
        assert_eq!(eval("(A || B) && !(N == 3)"), Ok(false));
        assert_eq!(eval("0x10 == 16 && -1 < 0"), Ok(true));
        // C's precedence: `!A == 0` is `(!A) == 0`.
        assert_eq!(eval("!A == 0"), Ok(true));
    }

    #[test]
    fn defined_in_both_spellings() {
        assert_eq!(eval("defined(A)"), Ok(true));
        assert_eq!(eval("defined B"), Ok(true));
        assert_eq!(eval("defined(MISSING)"), Ok(false));
        assert_eq!(eval("!defined MISSING"), Ok(true));
    }

    #[test]
    fn an_undefined_name_is_an_error_only_where_its_value_is_needed() {
        assert_eq!(eval("MISSING"), Err(ExprError::Undefined("MISSING".into())));
        assert_eq!(
            eval("A && MISSING > 1"),
            Err(ExprError::Undefined("MISSING".into()))
        );
        assert_eq!(eval("defined(MISSING) && MISSING > 1"), Ok(false));
        assert_eq!(eval("A || MISSING"), Ok(true));
    }

    #[test]
    fn syntax_errors() {
        assert!(matches!(eval(""), Err(ExprError::Syntax(_))));
        assert!(matches!(eval("(A"), Err(ExprError::Syntax(_))));
        assert!(matches!(eval("A B"), Err(ExprError::Syntax(_))));
        assert!(matches!(eval("A +"), Err(ExprError::Syntax(_))));
        assert!(matches!(eval("defined()"), Err(ExprError::Syntax(_))));
        assert!(matches!(eval("12ab"), Err(ExprError::Syntax(_))));
    }
}
