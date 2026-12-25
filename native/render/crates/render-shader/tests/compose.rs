//! The composer through its public interface: includes, defines, slot markers, the line map, determinism and the
//! hash's independence of line endings.

use render_shader::{
    compose, text_hash, ComposeErrorKind, Composed, Define, ExprError, Includes, NoIncludes,
    SourceLine,
};

fn modules(pairs: &[(&'static str, &'static str)]) -> Vec<(&'static str, &'static str)> {
    pairs.to_vec()
}

fn run(root: &str, defines: &[Define<'_>], includes: &[(&str, &str)]) -> Composed {
    let text = includes
        .source(root)
        .expect("the root is among the modules");
    compose(root, text, defines, includes).unwrap_or_else(|e| panic!("{e}"))
}

fn fail(
    root: &str,
    defines: &[Define<'_>],
    includes: &[(&str, &str)],
) -> (String, u32, ComposeErrorKind, String) {
    let text = includes
        .source(root)
        .expect("the root is among the modules");
    let e = compose(root, text, defines, includes).expect_err("composition should fail");
    let message = e.to_string();
    (e.module, e.line, e.kind, message)
}

// ---------------------------------------------------------------------------------------------------------------------
// Includes

#[test]
fn nested_includes_give_each_module_in_place() {
    let m = modules(&[
        ("root", "// root 1\n#include <a>\n// root 3\n"),
        ("a", "// a 1\n#include <lib/b>\n// a 3\n"),
        ("lib/b", "// b 1\n"),
    ]);
    let c = run("root", &[], &m);
    assert_eq!(c.text(), "// root 1\n// a 1\n// b 1\n// a 3\n// root 3\n");
    assert_eq!(c.modules(), ["root", "a", "lib/b"]);
}

#[test]
fn a_diamond_gives_the_shared_module_once() {
    let m = modules(&[
        ("root", "#include <left>\n#include <right>\nfn main() {}\n"),
        ("left", "#include <base>\nfn left() {}\n"),
        ("right", "#include <base>\nfn right() {}\n"),
        ("base", "struct Base { x: f32 }\n"),
    ]);
    let c = run("root", &[], &m);
    assert_eq!(
        c.text(),
        "struct Base { x: f32 }\nfn left() {}\nfn right() {}\nfn main() {}\n"
    );
    assert_eq!(c.text().matches("struct Base").count(), 1);
}

#[test]
fn a_cycle_is_an_error_at_the_include_that_closes_it() {
    let m = modules(&[
        ("root", "#include <a>\n"),
        ("a", "// a\n#include <b>\n"),
        ("b", "\n\n#include <a>\n"),
    ]);
    let (module, line, kind, message) = fail("root", &[], &m);
    assert_eq!((module.as_str(), line), ("b", 3));
    assert_eq!(
        kind,
        ComposeErrorKind::IncludeCycle(vec!["a".into(), "b".into(), "a".into()])
    );
    assert_eq!(message, "b:3: include cycle: a -> b -> a");
}

#[test]
fn including_the_root_again_is_a_cycle() {
    let m = modules(&[("root", "#include <a>\n"), ("a", "#include <root>\n")]);
    let (module, line, kind, _) = fail("root", &[], &m);
    assert_eq!((module.as_str(), line), ("a", 1));
    assert_eq!(
        kind,
        ComposeErrorKind::IncludeCycle(vec!["root".into(), "a".into(), "root".into()])
    );
}

#[test]
fn a_missing_module_is_an_error_naming_file_and_line() {
    let m = modules(&[
        ("root", "#include <a>\n"),
        ("a", "fn a() {}\n\n  #include <common/nowhere>\n"),
    ]);
    let (module, line, kind, message) = fail("root", &[], &m);
    assert_eq!((module.as_str(), line), ("a", 3));
    assert_eq!(
        kind,
        ComposeErrorKind::MissingInclude("common/nowhere".into())
    );
    assert_eq!(message, "a:3: no module named `common/nowhere`");
}

#[test]
fn an_include_in_a_branch_not_taken_is_not_read() {
    let m = modules(&[(
        "root",
        "#ifdef NEVER\n#include <nowhere>\n#endif\nfn main() {}\n",
    )]);
    assert_eq!(run("root", &[], &m).text(), "fn main() {}\n");
}

#[test]
fn include_syntax_is_angle_brackets_and_a_module_name() {
    for bad in [
        "#include \"a\"\n",
        "#include a\n",
        "#include <../a>\n",
        "#include <>\n",
        "#include<a>\n",
    ] {
        let m = modules(&[("root", bad), ("a", "")]);
        let (_, line, kind, _) = fail("root", &[], &m);
        assert_eq!(line, 1, "{bad}");
        assert!(
            matches!(
                kind,
                ComposeErrorKind::Malformed(_) | ComposeErrorKind::UnknownDirective(_)
            ),
            "{bad}: {kind:?}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Defines and conditionals

const NESTED: &str = "\
#ifdef SHADOW
shadow
#if TAPS > 4
  wide
#elif TAPS == 4
  four
#else
  narrow
#endif
#else
no_shadow
#ifndef FOG
  no_fog
#endif
#endif
end
";

#[test]
fn nested_conditionals_select_lines() {
    let m = modules(&[("root", NESTED)]);
    let text = |defines: &[Define<'_>]| run("root", defines, &m).into_text();
    assert_eq!(
        text(&[Define::on("SHADOW"), Define::new("TAPS", 8)]),
        "shadow\n  wide\nend\n"
    );
    assert_eq!(
        text(&[Define::on("SHADOW"), Define::new("TAPS", 4)]),
        "shadow\n  four\nend\n"
    );
    assert_eq!(
        text(&[Define::on("SHADOW"), Define::new("TAPS", 1)]),
        "shadow\n  narrow\nend\n"
    );
    assert_eq!(text(&[]), "no_shadow\n  no_fog\nend\n");
    assert_eq!(text(&[Define::on("FOG")]), "no_shadow\nend\n");
}

#[test]
fn an_undefined_name_is_an_error_where_its_value_is_needed() {
    // TAPS is not defined: the `#if TAPS > 4` under SHADOW needs its value.
    let m = modules(&[("root", NESTED)]);
    let (module, line, kind, message) = fail("root", &[Define::on("SHADOW")], &m);
    assert_eq!((module.as_str(), line), ("root", 3));
    assert_eq!(
        kind,
        ComposeErrorKind::Condition(ExprError::Undefined("TAPS".into()))
    );
    assert!(
        message.starts_with("root:3: `TAPS` is not defined"),
        "{message}"
    );
    // Not where the branch is not taken, nor behind `defined(...) &&`.
    let m = modules(&[(
        "root",
        "#if defined(TAPS) && TAPS > 4\nwide\n#endif\n#ifdef X\n#if TAPS\n#endif\n#endif\n",
    )]);
    assert_eq!(run("root", &[], &m).text(), "");
}

#[test]
fn defines_in_the_source_hold_after_them_and_across_includes() {
    let m = modules(&[
        (
            "root",
            "#include <config>\n#if LIGHTS == 8 && defined(CLUSTERED)\neight\n#endif\n",
        ),
        ("config", "#define LIGHTS 8\n#define CLUSTERED\n"),
    ]);
    assert_eq!(run("root", &[], &m).text(), "eight\n");
}

#[test]
fn redefinition_with_the_same_value_is_allowed_and_with_another_is_an_error() {
    let m = modules(&[(
        "root",
        "#define A 2\n#define A 2\n#define B\n#define B 1\nok\n",
    )]);
    assert_eq!(run("root", &[], &m).text(), "ok\n");

    let m = modules(&[
        ("root", "#include <a>\n\n#define N 4\n"),
        ("a", "#define N 3\n"),
    ]);
    let (module, line, kind, message) = fail("root", &[], &m);
    assert_eq!((module.as_str(), line), ("root", 3));
    assert_eq!(
        kind,
        ComposeErrorKind::Redefined {
            name: "N".into(),
            value: 4,
            earlier: 3,
            earlier_at: Some(("a".into(), 1))
        }
    );
    assert_eq!(
        message,
        "root:3: `N` is defined again as 4, but was 3 (defined at a:1)"
    );

    // Against a define of the variant.
    let m = modules(&[("root", "#define N 4\n")]);
    let (_, line, kind, _) = fail("root", &[Define::new("N", 2)], &m);
    assert_eq!(line, 1);
    assert_eq!(
        kind,
        ComposeErrorKind::Redefined {
            name: "N".into(),
            value: 4,
            earlier: 2,
            earlier_at: None
        }
    );
}

#[test]
fn a_define_value_must_be_an_integer_and_a_variant_name_a_name() {
    let m = modules(&[("root", "#define COLOR red\n")]);
    assert_eq!(
        fail("root", &[], &m).2,
        ComposeErrorKind::NotInteger("COLOR".into())
    );
    let m = modules(&[("root", "ok\n")]);
    let (_, line, kind, _) = fail("root", &[Define::on("not a name")], &m);
    assert_eq!(
        (line, kind),
        (0, ComposeErrorKind::BadDefineName("not a name".into()))
    );
}

#[test]
fn unpaired_and_unterminated_conditionals_are_errors() {
    for (text, line, kind) in [
        ("#endif\n", 1, ComposeErrorKind::Unpaired("endif")),
        ("#else\n", 1, ComposeErrorKind::Unpaired("else")),
        ("#elif A\n", 1, ComposeErrorKind::Unpaired("elif")),
        (
            "#ifdef A\n#else\n#else\n#endif\n",
            3,
            ComposeErrorKind::Unpaired("else"),
        ),
        (
            "#ifdef A\n#else\n#elif B\n#endif\n",
            3,
            ComposeErrorKind::Unpaired("elif"),
        ),
        (
            "x\n#ifdef A\n#ifdef B\n#endif\n",
            2,
            ComposeErrorKind::Unterminated,
        ),
        (
            "#ifdefA\n",
            1,
            ComposeErrorKind::UnknownDirective("ifdefA".into()),
        ),
        (
            "#pragma once\n",
            1,
            ComposeErrorKind::UnknownDirective("pragma".into()),
        ),
    ] {
        let m = modules(&[("root", text)]);
        let (_, at, found, _) = fail("root", &[], &m);
        assert_eq!((at, found), (line, kind), "{text:?}");
    }
    // A file closes what it opens: an include cannot close its includer's conditional.
    let m = modules(&[("root", "#ifdef A\n#include <a>\n"), ("a", "#endif\n")]);
    let (module, line, kind, _) = fail("root", &[Define::on("A")], &m);
    assert_eq!(
        (module.as_str(), line, kind),
        ("a", 1, ComposeErrorKind::Unpaired("endif"))
    );
}

#[test]
fn directives_take_a_trailing_comment_and_leading_space() {
    let m = modules(&[("root", "  #ifdef A // the feature\nyes\n\t#endif // A\n")]);
    assert_eq!(run("root", &[Define::on("A")], &m).text(), "yes\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// Slots

#[test]
fn a_slot_marker_must_name_a_slot_of_the_table_and_stays_in_the_text() {
    let m = modules(&[(
        "root",
        "fn f() {\n  //@slot albedoBlock\n  //@slot fragment.beforeLights\n}\n",
    )]);
    assert_eq!(
        run("root", &[], &m).text(),
        "fn f() {\n  //@slot albedoBlock\n  //@slot fragment.beforeLights\n}\n"
    );

    let m = modules(&[("root", "fn f() {\n  //@slot albedoBlok\n}\n")]);
    let (module, line, kind, _) = fail("root", &[], &m);
    assert_eq!(
        (module.as_str(), line, kind),
        (
            "root",
            2,
            ComposeErrorKind::UnknownSlot("albedoBlok".into())
        )
    );

    // In a branch not taken it is not read.
    let m = modules(&[("root", "#ifdef X\n//@slot nothing\n#endif\n")]);
    assert_eq!(run("root", &[], &m).text(), "");
}

// ---------------------------------------------------------------------------------------------------------------------
// The line map and the composer's own check

#[test]
fn every_output_line_maps_back_to_its_source() {
    let m = modules(&[
        (
            "root",
            "// r1\n#include <a>\n#ifdef X\n// r4 not taken\n#else\n// r6\n#endif\n// r8\n",
        ),
        ("a", "// a1\n#define Y\n// a3\n"),
    ]);
    let c = run("root", &[], &m);
    assert_eq!(c.text(), "// r1\n// a1\n// a3\n// r6\n// r8\n");
    let expected = [("root", 1), ("a", 1), ("a", 3), ("root", 6), ("root", 8)];
    for (i, (module, line)) in expected.iter().enumerate() {
        assert_eq!(
            c.source_line(i as u32 + 1),
            Some(SourceLine {
                module,
                line: *line
            }),
            "output line {}",
            i + 1
        );
        // The text agrees: each output line names its own source.
        let out = c.text().lines().nth(i).unwrap();
        assert_eq!(
            out,
            format!("// {}{}", if *module == "root" { "r" } else { "a" }, line)
        );
    }
    assert_eq!(c.source_line(0), None);
    assert_eq!(c.source_line(6), None);
}

#[test]
fn a_fault_in_the_output_is_reported_at_its_source_line() {
    let m = modules(&[
        ("root", "#include <a>\nfn main() {}\n"),
        ("a", "// one\nfn helper( {\n}\n"),
    ]);
    let (module, line, kind, message) = fail("root", &[], &m);
    assert_eq!((module.as_str(), line), ("a", 2));
    assert!(matches!(kind, ComposeErrorKind::Wgsl(_)));
    assert!(message.starts_with("a:2: "), "{message}");
}

// ---------------------------------------------------------------------------------------------------------------------
// Determinism and line endings

#[test]
fn composing_twice_gives_identical_bytes() {
    let m = modules(&[
        (
            "root",
            "#include <left>\n#include <right>\n#if N > 1\nfn many() {}\n#endif\nfn main() {}\n",
        ),
        ("left", "#include <base>\nfn left() {}\n"),
        ("right", "#include <base>\nfn right() {}\n"),
        ("base", "struct Base { x: f32 }\n"),
    ]);
    let defines = [Define::new("N", 3)];
    let a = run("root", &defines, &m);
    let b = run("root", &defines, &m);
    assert_eq!(a.text().as_bytes(), b.text().as_bytes());
    assert_eq!(a.hash(), b.hash());
    assert_eq!(a, b);
    assert_eq!(a.hash(), text_hash(a.text()));
}

#[test]
fn crlf_sources_compose_to_the_same_bytes_and_hash_as_lf() {
    let lf_root = "// one\n#include <a>\n#ifdef X\nx\n#endif\nfn main() {}";
    let lf_a = "fn a() {}\n";
    let crlf_root = lf_root.replace('\n', "\r\n");
    let crlf_a = format!("\u{feff}{}", lf_a.replace('\n', "\r\n"));
    let lf_c = compose("root", lf_root, &[Define::on("X")], &[("a", lf_a)][..]).unwrap();
    let crlf_c = compose(
        "root",
        &crlf_root,
        &[Define::on("X")],
        &[("a", crlf_a.as_str())][..],
    )
    .unwrap();
    assert_eq!(lf_c.text(), crlf_c.text());
    assert_eq!(lf_c.hash(), crlf_c.hash());
    assert!(!crlf_c.text().contains('\r'));
    // A last line without its newline gets one.
    assert!(lf_c.text().ends_with("fn main() {}\n"));
    // The hash of a text is the hash of its normalised form.
    assert_eq!(text_hash(&crlf_root), text_hash(lf_root));
    assert_eq!(text_hash("a\rb"), text_hash("a\nb"));
    assert_ne!(text_hash("a\nb"), text_hash("a\n\nb"));
}

#[test]
fn the_hash_is_fnv1a_64_and_fixed() {
    // Fixed values, so a change of the hash (which would orphan every cached pipeline key) shows here.
    assert_eq!(text_hash(""), 0xcbf2_9ce4_8422_2325);
    assert_eq!(text_hash("a"), 0xaf63_dc4c_8601_ec8c);
    assert_eq!(text_hash("foobar"), 0x85944171f73967e8);
}

// ---------------------------------------------------------------------------------------------------------------------
// The engine's own variant file, as the composer reads it

#[test]
fn the_caster_shader_composes_in_all_thirty_two_variants() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../shaders/caster.wgsl");
    let text = std::fs::read_to_string(path).expect("native/render/shaders/caster.wgsl");
    let names = ["NORMAL", "CUTOUT", "CLAMP", "FADE", "FRAGMENT"];
    let mut hashes = Vec::new();
    for mask in 0..32u32 {
        let defines: Vec<Define<'_>> = names
            .iter()
            .enumerate()
            .filter(|(i, _)| mask & (1 << i) != 0)
            .map(|(_, n)| Define::on(n))
            .collect();
        let c = compose("caster", &text, &defines, &NoIncludes)
            .unwrap_or_else(|e| panic!("variant {mask}: {e}"));
        assert!(c.text().contains("@vertex"));
        assert_eq!(
            c.text().contains("@fragment"),
            mask & 16 != 0,
            "the fragment stage is FRAGMENT's"
        );
        assert!(
            !c.text().lines().any(|l| l.trim_start().starts_with('#')),
            "no directive line is left"
        );
        hashes.push(c.hash());
    }
    hashes.sort_unstable();
    hashes.dedup();
    assert_eq!(hashes.len(), 32, "every variant is a distinct text");
}
