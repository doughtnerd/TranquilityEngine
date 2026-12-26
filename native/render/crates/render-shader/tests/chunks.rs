//! Chunks with declared inputs and outputs: a set is refused when a chunk's outputs are not what its text declares,
//! when two chunks give one name, or when an input has no giver; the closure of a template's inputs is deterministic,
//! givers first; and the declarations scan reads module scope only.

use render_shader::chunk::{declarations, Chunk, ChunkError, Chunks};

const MATH: &str =
    "const PI: f32 = 3.14159;\nfn square(x: f32) -> f32 {\n    let y = x * x;\n    return y;\n}\n";
const LIGHT: &str = "struct Light {\n    dir: vec3f,\n}\nfn lambert(l: Light, n: vec3f) -> f32 {\n    return max(dot(l.dir, n), 0.0) / PI;\n}\n";
const SHADE: &str = "fn shade(l: Light, n: vec3f) -> f32 {\n    return square(lambert(l, n));\n}\n";

fn math() -> Chunk {
    Chunk::new("lib/math", MATH, &[], &["PI", "square"])
}
fn light() -> Chunk {
    Chunk::new("lib/light", LIGHT, &["PI"], &["Light", "lambert"])
}
fn shade() -> Chunk {
    Chunk::new(
        "lib/shade",
        SHADE,
        &["Light", "lambert", "square"],
        &["shade"],
    )
}

#[test]
fn the_closure_gives_the_givers_first_each_once() {
    let set = Chunks::new(vec![shade(), light(), math()]).unwrap();
    let names = |order: Vec<usize>| -> Vec<String> {
        order
            .iter()
            .map(|&i| set.chunks()[i].name.to_string())
            .collect()
    };
    assert_eq!(
        names(set.closure(&["shade"]).unwrap()),
        ["lib/math", "lib/light", "lib/shade"]
    );
    assert_eq!(
        names(set.closure(&["square", "shade"]).unwrap()),
        ["lib/math", "lib/light", "lib/shade"]
    );
    assert_eq!(
        names(set.closure(&["Light"]).unwrap()),
        ["lib/math", "lib/light"]
    );
    assert_eq!(
        set.closure(&["fog"]),
        Err(ChunkError::Missing {
            chunk: String::new(),
            symbol: "fog".into()
        })
    );
}

#[test]
fn outputs_are_what_the_text_declares() {
    let says_more = Chunk::new("lib/math", MATH, &[], &["PI", "square", "cube"]);
    assert_eq!(
        Chunks::new(vec![says_more]),
        Err(ChunkError::NotDeclared {
            chunk: "lib/math".into(),
            symbol: "cube".into()
        })
    );
    let says_less = Chunk::new("lib/math", MATH, &[], &["PI"]);
    assert_eq!(
        Chunks::new(vec![says_less]),
        Err(ChunkError::Undeclared {
            chunk: "lib/math".into(),
            symbol: "square".into(),
            line: 2
        })
    );
}

#[test]
fn a_name_given_twice_or_needed_and_not_given_is_refused() {
    let again = Chunk::new("lib/again", "const PI: f32 = 3.0;\n", &[], &["PI"]);
    assert_eq!(
        Chunks::new(vec![math(), again]),
        Err(ChunkError::GivenTwice {
            symbol: "PI".into(),
            first: "lib/math".into(),
            again: "lib/again".into()
        })
    );
    assert_eq!(
        Chunks::new(vec![light()]),
        Err(ChunkError::Missing {
            chunk: "lib/light".into(),
            symbol: "PI".into()
        })
    );
    assert_eq!(
        Chunks::new(vec![math(), math()]),
        Err(ChunkError::DuplicateChunk("lib/math".into()))
    );
    assert_eq!(
        Chunks::new(vec![Chunk::new("lib/../x", "", &[], &[])]),
        Err(ChunkError::BadName("lib/../x".into()))
    );
    assert_eq!(
        Chunks::new(vec![Chunk::new("lib/x", "", &["not a name"], &[])]),
        Err(ChunkError::BadSymbol {
            chunk: "lib/x".into(),
            symbol: "not a name".into()
        })
    );
}

#[test]
fn the_scan_reads_module_scope_only() {
    let text = "\
// fn commented_out() {}
/* struct Hidden {
} */
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var t: texture_2d<f32>;
override QUALITY: u32 = 1u;
alias Colour = vec3f;
#ifdef A
const BRANCH: u32 = 1u;
#else
const BRANCH: u32 = 2u;
#endif
var<private> seed: u32;
@vertex
fn main(
    @builtin(vertex_index) i: u32,
) -> @builtin(position) vec4f {
    var local = 1.0;
    const inner = 2.0;
    return vec4f(local);
}
const_assert 1 < 2;
@fragment fn frag() {}
";
    let names: Vec<&str> = declarations(text).into_iter().map(|(n, _)| n).collect();
    assert_eq!(
        names,
        ["view", "t", "QUALITY", "Colour", "BRANCH", "seed", "main", "frag"]
    );
    assert_eq!(declarations(text)[6], ("main", 15));
}

#[test]
fn a_set_finds_a_chunk_by_name_as_the_composer_does() {
    use render_shader::Includes;
    let set = Chunks::new(vec![math()]).unwrap();
    assert_eq!(set.source("lib/math"), Some(MATH));
    assert_eq!(set.source("lib/none"), None);
    assert_eq!(set.giver("square"), Some(0));
}
