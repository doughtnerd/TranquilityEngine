//! CM3's task S0f (ruling R111): **bindings 8 to 11 of group 2 are a kind's own** in all four templates (the
//! geometry and colour passes, the cascade caster and the local caster). A kind's module-scope chunk declares its
//! storage buffers there (render-core's `passes/kinds/data.rs` makes the layout and binds them); the templates
//! declare nothing there, which is what this file holds them to: a kind that declares and reads all four composes
//! and validates with naga (every check, every capability) in every template, and one that declares a binding a
//! template has does not.

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::geometry::GeometryVariant;
use render_shader::kind::{Hook, Hooks};
use render_shader::{compose, Define};

/// The four buffers, declared at module scope.
const DECLARED: &str = "// The kind's data, beside the instances.
@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;
@group(2) @binding(9) var<storage, read> kind_scales: array<vec4f>;
@group(2) @binding(10) var<storage, read> kind_tints: array<vec4f>;
@group(2) @binding(11) var<storage, read> kind_fades: array<vec4f>;
";

/// A vertex stage that reads the first two.
const VERTEX: &str = "
fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    let previous = (*in).position;
    (*in).position = (*in).position * kind_scales[0].xyz + kind_offsets[0].xyz;
    return previous;
}
";

/// A surface that reads the other two in the fragment stage.
const SURFACE: &str =
    "fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour = (*surface).base_colour * kind_tints[0].x * kind_fades[0].x;
}
";

/// A caster stage that reads all four.
const CASTER_VERTEX: &str = "
fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f) {
    let scale = kind_scales[0].xyz * kind_tints[0].x * kind_fades[0].x;
    (*in).position = (*in).position * scale + kind_offsets[0].xyz;
}
";

/// A chunk that declares a buffer where every template has its own first binding of the group.
const TAKEN: &str = "@group(2) @binding(0) var<storage, read> kind_offsets: array<vec4f>;
";

/// `parts` joined: a chunk is one `&'static str`.
fn chunk(parts: &[&str]) -> &'static str {
    Box::leak(parts.concat().into_boxed_str())
}

fn scene_kind(declared: &str) -> Hooks {
    Hooks::NONE
        .with(Hook::Vertex, chunk(&[declared, VERTEX]))
        .with(Hook::Surface, SURFACE)
}

fn caster_kind(declared: &str) -> Hooks {
    Hooks::NONE.with(Hook::CasterVertex, chunk(&[declared, CASTER_VERTEX]))
}

/// Parse, then validate with every check and every capability on: the error's text, or nothing.
fn validated(text: &str) -> Result<(), String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map(|_| ())
        .map_err(|e| format!("{e:?}"))
}

fn spread() -> Vec<GeometryVariant> {
    use GeometryVariant as V;
    [
        0,
        V::NORMAL,
        V::NORMAL | V::UV,
        V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        V::NORMAL | V::UV | V::MAPS | V::NORMAL_MAP_GREEN_DOWN,
        V::ALL_BITS,
    ]
    .into_iter()
    .map(V::new)
    .collect()
}

fn scene_texts(hooks: &Hooks) -> Vec<(String, String)> {
    let mut texts = Vec::new();
    for variant in spread() {
        let geometry = variant
            .compose_with(hooks)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        texts.push((format!("geometry {variant:?}"), geometry));
        let colour = render_shader::colour::compose_with(variant, hooks)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        texts.push((format!("colour {variant:?}"), colour));
    }
    texts
}

const CASTER: &str = include_str!("../../../shaders/caster.wgsl");
const LOCAL_CASTER: &str = include_str!("../../../shaders/local_caster.wgsl");

fn caster_texts(hooks: &Hooks) -> Vec<(String, String)> {
    let cascades: [&[&str]; 4] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
        &["CUTOUT", "CLAMP", "FADE", "FRAGMENT"],
    ];
    let local: [&[&str]; 4] = [
        &[],
        &["NORMAL"],
        &["NORMAL", "POINT", "OVER", "FRAGMENT"],
        &["CUTOUT", "FADE", "POINT", "FRAGMENT"],
    ];
    let mut texts = Vec::new();
    for (module, text, sets) in [
        ("caster", CASTER, cascades),
        ("local_caster", LOCAL_CASTER, local),
    ] {
        for names in sets {
            let mut defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
            for hook in Hook::ALL {
                if hooks.get(hook).is_some() {
                    defines.push(Define::on(hook.define()));
                }
            }
            let composed = compose(module, text, &defines, hooks)
                .unwrap_or_else(|e| panic!("{module} {names:?}: {e}"))
                .into_text();
            texts.push((format!("{module} {names:?}"), composed));
        }
    }
    texts
}

#[test]
fn a_kind_declares_four_storage_buffers_at_bindings_8_to_11_of_group_2_in_every_template() {
    let mut texts = scene_texts(&scene_kind(DECLARED));
    texts.extend(caster_texts(&caster_kind(DECLARED)));
    assert_eq!(texts.len(), 2 * spread().len() + 8);
    for (name, text) in &texts {
        for binding in 8..12 {
            let declared = format!("@group(2) @binding({binding}) var<storage, read> kind_");
            assert_eq!(text.matches(&declared).count(), 1, "{name}: binding {binding}");
        }
        if let Err(error) = validated(text) {
            panic!("{name}: {error}");
        }
    }
}

/// A kind that reads one buffer, declared by `declared`, in its vertex stage: every template composed with it.
fn one_buffer_texts(declared: &str) -> Vec<(String, String)> {
    let vertex = "
fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    let previous = (*in).position;
    (*in).position = (*in).position + kind_offsets[0].xyz;
    return previous;
}
";
    let caster = "
fn kind_caster_vertex(in: ptr<function, VertexIn>, world: mat4x4f) {
    (*in).position = (*in).position + kind_offsets[0].xyz;
}
";
    let mut texts = scene_texts(&Hooks::NONE.with(Hook::Vertex, chunk(&[declared, vertex])));
    texts.extend(caster_texts(
        &Hooks::NONE.with(Hook::CasterVertex, chunk(&[declared, caster])),
    ));
    texts
}

#[test]
fn a_kind_that_declares_a_binding_a_template_has_does_not_validate() {
    // (so the test above holds the templates to leaving 8 to 11 alone: a template that took one would fail it)
    for (name, text) in &one_buffer_texts(TAKEN) {
        let error = validated(text).expect_err(name);
        assert!(error.contains("BindingCollision"), "{name}: {error}");
    }
    // the same kind at its own first binding validates
    let own = "@group(2) @binding(8) var<storage, read> kind_offsets: array<vec4f>;\n";
    for (name, text) in &one_buffer_texts(own) {
        if let Err(error) = validated(text) {
            panic!("{name}: {error}");
        }
    }
}
