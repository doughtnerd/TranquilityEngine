//! The unrolled include (`api-and-models.md` section 6.4; task D2): `#include <name>[count]` gives the module `count`
//! times, the copy's index written where its text says `{X}`.

mod common;

use render_shader::{compose, ComposeErrorKind, Define, Includes};

const LIGHT: &str = "#ifdef LIGHT{X}
    // light {X}
    total += shade(lights[{X}]);
#endif
";

const ROOT: &str = "struct Light { colour: vec3f }
@group(0) @binding(0) var<uniform> lights: array<Light, 4>;
fn shade(light: Light) -> vec3f { return light.colour; }
@fragment
fn fragment() -> @location(0) vec4f {
    var total = vec3f(0.0);
#include <light>[LIGHTS]
    return vec4f(total, 1.0);
}
";

fn run(root: &str, defines: &[Define<'_>]) -> Result<render_shader::Composed, render_shader::ComposeError> {
    let includes: [(&str, &str); 1] = [("light", LIGHT)];
    assert!(includes[..].source("light").is_some());
    compose("root", root, defines, &includes[..])
}

#[test]
fn an_unrolled_include_gives_the_module_once_a_copy_with_the_copys_index() {
    let defines = [
        Define::new("LIGHTS", 3),
        Define::on("LIGHT0"),
        Define::on("LIGHT2"),
    ];
    let composed = run(ROOT, &defines).unwrap();
    let text = composed.text();
    // copy 1's conditional is not taken; copies 0 and 2 are, each with its index
    assert!(text.contains("    // light 0\n    total += shade(lights[0]);\n"));
    assert!(!text.contains("lights[1]"));
    assert!(text.contains("    // light 2\n    total += shade(lights[2]);\n"));
    assert!(!text.contains("{X}"));
    common::validated("unrolled", text);
    // each copy's lines are the module's own lines
    for index in ["lights[0]", "lights[2]"] {
        let out = text.lines().position(|l| l.contains(index)).unwrap() as u32 + 1;
        let at = composed.source_line(out).unwrap();
        assert_eq!((at.module, at.line), ("light", 3));
    }
    // the count as a number, and none
    let literal = ROOT.replace("[LIGHTS]", "[2]");
    let two = run(&literal, &[Define::on("LIGHT0"), Define::on("LIGHT1")]).unwrap();
    assert!(two.text().contains("lights[1]") && !two.text().contains("lights[2]"));
    let none = run(ROOT, &[Define::new("LIGHTS", 0)]).unwrap();
    assert!(!none.text().contains("lights["));
    // asked for twice, given twice (a plain include is once a composition)
    let twice = ROOT.replace(
        "#include <light>[LIGHTS]\n",
        "#include <light>[1]\n#include <light>[1]\n",
    );
    let twice = run(&twice, &[Define::on("LIGHT0")]).unwrap();
    assert_eq!(twice.text().matches("lights[0]").count(), 2);
}

#[test]
fn an_unrolled_include_refuses_a_count_it_cannot_read() {
    for (count, defines) in [
        ("[MISSING]", &[][..]),
        ("[65]", &[][..]),
        ("[-1]", &[][..]),
        ("(2)", &[][..]),
        ("[LIGHTS]", &[Define::new("LIGHTS", 100)][..]),
    ] {
        let root = ROOT.replace("[LIGHTS]", count);
        let error = run(&root, defines).unwrap_err();
        assert!(
            matches!(error.kind, ComposeErrorKind::Malformed(_)),
            "{count}: {error}"
        );
        assert_eq!((error.module.as_str(), error.line), ("root", 7));
    }
    // a module that is not there is named at the line
    let root = ROOT.replace("<light>", "<lamp>");
    let error = run(&root, &[Define::new("LIGHTS", 1)]).unwrap_err();
    assert_eq!(error.kind, ComposeErrorKind::MissingInclude("lamp".into()));
}
