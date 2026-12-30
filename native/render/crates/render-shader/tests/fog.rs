use render_shader::fog::{compose, Module};
#[test]
fn both_modules_are_whole() {
    for module in [Module::Scatter, Module::Walk] {
        let text = compose(module).unwrap_or_else(|e| panic!("{e}")).text().to_owned();
        let parsed = naga::front::wgsl::parse_str(&text).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&text)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::CUBE_ARRAY_TEXTURES).validate(&parsed).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&text)));
    }
}
