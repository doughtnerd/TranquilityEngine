//! The files that carry a kernel's inputs and its CPU twin's answers to render-shader's tests (task K27). The twins are
//! here and naga is there, and neither crate's tests can name the other's, so the answers cross as text: the
//! `kernel_vectors_*.rs` tests ask the twin and hold each file to what it says; render-shader's `kernels_*.rs` give
//! the same inputs to the kernel's WGSL and hold it to the same file.
//!
//! **A file that no longer holds what the twin answers** (the twin or a record changed) is written again by
//! `MYCO_WRITE_KERNEL_VECTORS=1 cargo test -p render-core --test kernel_vectors_<kernel>`; render-shader's test then
//! says whether the WGSL changed with it.
//!
//! The form, a line each: `case <name>`; `bind <variable> : <words>`, a buffer or block the module reads;
//! `call <function> : <arguments> : <answer>`, scalar by scalar; `after <variable> : <words>`, what a buffer holds once
//! the call before it ran. A word is hexadecimal, a float by its bits, and `word*count` is a word repeated.

#![allow(dead_code)]

use std::fmt::Write;
use std::path::Path;

pub struct Vectors {
    text: String,
}

/// Floats as words.
pub fn bits(floats: &[f32]) -> Vec<u32> {
    floats.iter().map(|v| v.to_bits()).collect()
}

fn words(words: &[u32]) -> String {
    let mut out = String::new();
    for run in words.chunk_by(|a, b| a == b) {
        // (two of a word are no shorter as a run)
        if run.len() > 2 {
            write!(out, " {:x}*{}", run[0], run.len()).expect("text");
        } else {
            run.iter().for_each(|word| write!(out, " {word:x}").expect("text"));
        }
    }
    out
}

impl Vectors {
    pub fn new(kernel: &str) -> Self {
        let text = format!(
            "# {kernel}: inputs and the CPU twin's answers. Written by render-core's tests (tests/kernel_cases/mod.rs); \
             not edited by hand.\n"
        );
        Self { text }
    }

    pub fn case(&mut self, name: &str) {
        writeln!(self.text, "case {name}").expect("text");
    }

    pub fn bind(&mut self, variable: &str, value: &[u32]) {
        writeln!(self.text, "bind {variable} :{}", words(value)).expect("text");
    }

    pub fn call(&mut self, function: &str, arguments: &[u32], answer: &[u32]) {
        writeln!(self.text, "call {function} :{} :{}", words(arguments), words(answer)).expect("text");
    }

    pub fn after(&mut self, variable: &str, value: &[u32]) {
        writeln!(self.text, "after {variable} :{}", words(value)).expect("text");
    }

    /// Holds `file` (beside this module) to the text, or writes it where the run asks for that.
    pub fn hold(self, file: &str) {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/kernel_cases").join(file);
        if std::env::var_os("MYCO_WRITE_KERNEL_VECTORS").is_some() {
            std::fs::write(&path, &self.text).expect("the file written");
            return;
        }
        let held = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        let differs = held.lines().zip(self.text.lines()).position(|(held, now)| held != now);
        assert!(
            held == self.text,
            "{file} is not what the twin answers (from line {}): if the twin was meant to change, write it again with \
             MYCO_WRITE_KERNEL_VECTORS=1 and run render-shader's kernels_* tests",
            differs.unwrap_or(held.lines().count().min(self.text.lines().count())) + 1
        );
    }
}
