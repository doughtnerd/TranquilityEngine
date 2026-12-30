//! The second seam, end to end (seam S0h): what a host registers is what a material row draws with, in the four
//! record-drawing passes. On the null device, through `frame::execute_frame_with`, with the engine's kinds (whose
//! first is the registry) and one kind of the test's that draws with textures of its own.
//!
//! - A shader registered from the boundary's record, with code in `fragment.alpha`, draws through a material row
//!   that names it, a block of a host buffer and a texture in slot 5: in every pass the row's draws have a module
//!   of their own with the code in it and bind the block and the texture; no other draw changes.
//! - A plugin's feature turned on by a row changes that row's draws (their module, so their key) and no other's.
//! - A draw that names a texture of its own (`DrawRecord::with_textures`) binds it at slot 10 in every pass; one
//!   whose texture is not whole is left out, counted and named, and drawn once it is.
//! - After the device is lost and another attached, the registrations are there and the row draws the same.
//!
//! A contribution to a slot of CM4's is refused by name: `tests/registry.rs`.

mod gbuffer_host;
mod kinds_host;
mod registry_record;

use std::collections::HashSet;

use kinds_host::{variant_of, Made, Scene, CASCADE, COLOUR, CUBE_INDICES, GEOMETRY, POINT, SPOT};
use registry_record::{Entry, Record};
use render_abi::tables::{
    batch_flags, caster_key, drawable_flags, lightmap_flags, material_flags, material_surface, mesh_streams, mesh_vertex_layout,
    shading_model, texture_format,
};
use render_abi::{Batch, Drawable, Lightmap};
use render_core::graph::spec::Given;
use render_core::passes::kinds::registry::record;
use render_core::passes::kinds::{
    And, BuiltIn, CasterPlan, DrawRecord, Hook, Hooks, HostBuffer, Instances, Kind, Kinds, Range, Registry, ViewPlan,
};
use render_core::Status;
use render_device::{
    buffer_usage, BindGroupEntry, BindingResource, BufferDesc, BufferId, Device, PipelineId, TextureViewId,
};
use render_shader::geometry::{bind, lit};
use render_shader::own::ValueType;

/// Frames before the ones asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The four passes that draw records, by the label of their draws' device passes (the local maps' twice).
const PASSES: [&str; 5] = [GEOMETRY, COLOUR, CASCADE, SPOT, POINT];

/// The registered shader's id, and its code.
const EMBER: u32 = 0x656d_6265;
const EMBER_ALPHA: &str = "surface.alpha *= EMBER_FADE;";
/// The plugin's code.
const WIND_CODE: &str = "vertex.pos_local.x += WIND_REACH;";
/// Where its value is in the row's block, and what the composer declares of its value and its texture (slot 9).
const WIND_OFFSET: u32 = 48;
const WIND_DECLARED: [&str; 3] = [
    "@align(16) @size(16) wind: plugin_wind,",
    "@group(1) @binding(9) var<uniform> plugin: plugin_values;",
    "@group(1) @binding(20) var wind_gusts: texture_2d<f32>;",
];

/// The host buffer's handle, as the boundary's `buffer_alloc` would name it, its bytes, and the block a row names.
const HANDLE: u32 = (3 << 16) | 5;
const BUFFER_BYTES: u64 = 2048;
const BLOCK: (u32, u32) = (256, 64);

/// The kind of the test's: it claims the scene's special batch (two still cubes) and draws it, in the views and in
/// the shadow maps, with the textures of its own it is told.
#[derive(Default)]
struct Carded {
    made: Made,
    textures: [u32; 2],
    /// A second draw of the same material row in the views, with these textures of its own; none: no second draw.
    also: [u32; 2],
}

/// The kind's fragment side: it reads both textures of its draws' own.
const CARDED_SURFACE: &str = "@group(1) @binding(22) var carded_first: texture_2d<f32>;
@group(1) @binding(23) var carded_first_sampler: sampler;
@group(1) @binding(24) var carded_second: texture_2d<f32>;
@group(1) @binding(25) var carded_second_sampler: sampler;
fn kind_surface(in: VertexOut, front: bool, surface: ptr<function, Surface>) {
    (*surface).base_colour *= textureSampleLevel(carded_first, carded_first_sampler, vec2f(0.5), 0.0).rgb;
    (*surface).base_colour *= textureSampleLevel(carded_second, carded_second_sampler, vec2f(0.5), 0.0).rgb;
}
";

impl Kind for Carded {
    const NAME: &'static str = "carded";
    const KEY: u8 = 52;

    fn hooks(&self) -> Hooks {
        Hooks::NONE.with(Hook::Surface, CARDED_SURFACE)
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (first, count, _) = plan.pack_range(range.first, range.count, 0);
        let draws = 1 + usize::from(self.also != [0; 2]);
        for textures in [self.textures, self.also].into_iter().take(if count == 0 { 0 } else { draws }) {
            let (row, handle, layout) = self.made.first;
            plan.push(
                DrawRecord::mesh(Self::KEY, row, handle)
                    .with_vertices(layout, 0, true)
                    .with_indices(0, CUBE_INDICES)
                    .with_instances(Instances::Packed { first, count })
                    .with_surface(self.made.material, variant_of(layout), 0)
                    .with_textures(textures),
            );
        }
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        if range.batch != self.made.batch {
            return false;
        }
        let (row, handle, layout) = self.made.first;
        plan.push(
            DrawRecord::mesh(Self::KEY, row, handle)
                .with_vertices(layout, 0, true)
                .with_indices(0, CUBE_INDICES)
                .with_instances(Instances::Packed {
                    first: range.first,
                    count: range.count,
                })
                .with_surface(0, (caster_key::NORMAL | caster_key::UV) as u16, 0)
                .with_textures(self.textures),
        );
        true
    }
}

type Table = render_core::kinds![Carded; BuiltIn];

fn registry(kinds: &mut Table) -> &mut Registry {
    &mut kinds.1 .0
}

/// One draw: its pipeline, its module's text, and what its group 1 holds of a material's own.
#[derive(Clone, Debug)]
struct Drawn {
    pipeline: PipelineId,
    text: String,
    /// The block: its buffer, offset and bytes; nulls in a scene pass whose key declares none.
    values: (BufferId, u64, u64),
    /// The views of slots 4 to 11; null for one that is not bound, and for one that holds the one white texel.
    textures: [TextureViewId; 8],
    /// The vertex buffers it binds.
    buffers: usize,
}

fn drawn_of(scene: &Scene, pipeline: PipelineId, entries: &[BindGroupEntry], buffers: usize) -> Drawn {
    let at = |binding: u32| entries.iter().find(|entry| entry.binding == binding).map(|entry| entry.resource);
    let values = match at(bind::MATERIAL_VALUES) {
        Some(BindingResource::Buffer { buffer, offset, size }) => (buffer, offset, size),
        Some(other) => panic!("binding 9 is the block: {other:?}"),
        None => (BufferId::NULL, 0, 0),
    };
    let mut textures = [TextureViewId::NULL; 8];
    for (n, view) in textures.iter_mut().enumerate() {
        *view = match at(bind::own_texture(bind::OWN_TEXTURE_FIRST + n as u32)) {
            Some(BindingResource::TextureView(texture)) => {
                let shown = scene.device.inner.view(texture).expect("a live view").texture;
                let white = scene.device.inner.texture(shown).expect("its texture").width == 1;
                if white { TextureViewId::NULL } else { texture }
            }
            Some(other) => panic!("slot {}: {other:?}", 4 + n),
            None => TextureViewId::NULL,
        };
    }
    Drawn {
        pipeline,
        text: scene.device.module_text(pipeline).to_owned(),
        values,
        textures,
        buffers,
    }
}

/// `frames` more frames, and every draw of them by pass (a still caster is in a shadow map's first drawing only,
/// so the frames are read one at a time).
fn frames_of(scene: &mut Scene, kinds: &mut Table, frames: usize) -> Vec<Vec<Drawn>> {
    let mut by_pass: Vec<Vec<Drawn>> = PASSES.iter().map(|_| Vec::new()).collect();
    for _ in 0..frames {
        scene.device.inner.take_log();
        scene.frame(kinds);
        let log = scene.device.inner.log();
        for (label, drawn) in PASSES.iter().zip(&mut by_pass) {
            for draw in log
                .passes
                .iter()
                .filter(|pass| pass.label == *label)
                .flat_map(|pass| pass.draws.iter())
            {
                let entries = scene
                    .device
                    .inner
                    .bind_group(draw.bind_groups[1])
                    .expect("the draw's group 1");
                let buffers = draw.vertex_buffers.iter().filter(|buffer| !buffer.is_null()).count();
                drawn.push(drawn_of(scene, draw.pipeline, entries, buffers));
            }
        }
    }
    by_pass
}

fn texts(drawn: &[Drawn]) -> HashSet<&str> {
    drawn.iter().map(|draw| draw.text.as_str()).collect()
}

/// A 4 × 4 colour texture in the core's table: whole when `whole`, else allocated and not written.
fn texture(scene: &mut Scene, whole: bool) -> u32 {
    let handle = scene.host.core.gpu.context.texture_alloc(
        Some(&mut scene.device),
        [4, 4, 1],
        texture_format::RGBA8,
        1,
    );
    assert_ne!(handle, 0);
    if whole {
        fill(scene, handle);
    }
    handle
}

fn fill(scene: &mut Scene, handle: u32) {
    assert_eq!(
        scene
            .host
            .core
            .gpu
            .context
            .texture_write(&mut scene.device, handle, 0, &[200u8; 64]),
        Status::Ok
    );
}

/// A host buffer on the scene's device, given to the registry for the frames after as the boundary gives its live
/// buffers before each frame.
fn give(scene: &mut Scene, kinds: &mut Table) -> BufferId {
    let buffer = scene
        .device
        .buffer_create(&BufferDesc {
            label: "host/buffer/values",
            size: BUFFER_BYTES,
            usage: buffer_usage::UNIFORM | buffer_usage::COPY_DST,
        })
        .expect("a buffer");
    registry(kinds).give(core::iter::once(HostBuffer {
        handle: HANDLE,
        given: Given {
            buffer,
            generation: 1,
            size: BUFFER_BYTES,
        },
    }));
    buffer
}

fn ember() -> Vec<u8> {
    Record::shader(EMBER, "graphs/ember", "ember")
        .model(shading_model::DEFAULT as u32)
        .entry(Entry::new("fragment.definitions", "const EMBER_FADE: f32 = 0.5;"))
        .entry(Entry::new("fragment.alpha", EMBER_ALPHA))
        .values(0, &[("glow", ValueType::F32)])
        .texture("mask", 5)
        .bytes()
}

fn wind() -> Vec<u8> {
    Record::plugin("WIND", "wind")
        .entry(Entry::new("vertex.definitions", "const WIND_REACH: f32 = 0.5;"))
        .entry(Entry::new("vertex.position", WIND_CODE))
        .entry(Entry::new(
            "vertex.world",
            "vertex.pos_world.y += plugin.wind.sway * textureSampleLevel(wind_gusts, wind_gusts_sampler, vertex.uv, 0.0).r;",
        ))
        .values(WIND_OFFSET, &[("sway", ValueType::F32)])
        .texture("gusts", 9)
        .bytes()
}

/// The scene with a material of its own on the mover (of surface `surface`: a cutout tests the alpha of a base
/// colour texture made here, so its casters have a fragment stage), and the test's kind with `textures`: the
/// scene, the material's handle, and the kinds.
fn start(surface: u8, textures: impl FnOnce(&mut Scene) -> [u32; 2]) -> (Scene, u32, Table) {
    let mut scene = Scene::new();
    let material = scene.shaded_as(surface);
    if surface == material_surface::CUTOUT {
        let base = texture(&mut scene, true);
        scene.host.material_texture(material, 0, base);
    }
    let row = material;
    let textures = textures(&mut scene);
    let mut kinds: Table = And(
        Carded {
            made: scene.made,
            textures,
            also: [0; 2],
        },
        BuiltIn::default(),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    (scene, row, kinds)
}

/// Writes the words of `material`'s row and what it names of its own in a frame of its own (with its base colour
/// texture `base`, when it is given one again), then draws until the pipelines are ready.
#[allow(clippy::too_many_arguments)]
fn write_row(
    scene: &mut Scene,
    kinds: &mut Table,
    material: u32,
    base: Option<u32>,
    shader: u32,
    values: [u32; 4],
    textures: [u32; 8],
    features: [u32; 2],
) {
    let row = gbuffer_host::common::row(material);
    scene.begin();
    if let Some(base) = base {
        scene.host.material_texture(material, 0, base);
    }
    scene.material_shader(row, shader, [0, 0], shading_model::DEFAULT);
    scene.material_own(row, values, textures, 0, features);
    scene.end(kinds);
    for _ in 0..2 * WARM {
        scene.frame(kinds);
    }
}

#[test]
fn a_registered_shader_with_alpha_code_a_block_and_a_texture_in_slot_5_draws_in_all_four_passes_and_after_a_device_loss() {
    // the row is a cutout: its alpha is tested in the shadow maps too, so the casters have the fragment's slots
    let (mut scene, material, mut kinds) = start(material_surface::CUTOUT, |_| [0, 0]);
    let plain = frames_of(&mut scene, &mut kinds, 2 * WARM);

    // registered through the record, as the boundary's `material_shader_register` does; then the row names it
    assert!(registry(&mut kinds).register(record::KIND_SHADER, &ember()));
    let buffer = give(&mut scene, &mut kinds);
    let handle = texture(&mut scene, true);
    let mut textures = [0u32; 8];
    textures[1] = handle;
    write_row(&mut scene, &mut kinds, material, None, EMBER, [HANDLE, BLOCK.0, BLOCK.1, 0], textures, [0, 0]);
    let named = frames_of(&mut scene, &mut kinds, 2);

    let check = |label: &str, was: &[Drawn], now: &[Drawn], buffer: BufferId, same_device: bool| {
        let before = texts(was);
        assert!(before.iter().all(|text| !text.contains(EMBER_ALPHA)), "{label}");
        let of_row: Vec<&Drawn> = now.iter().filter(|draw| draw.values.0 == buffer).collect();
        assert!(!of_row.is_empty(), "{label}: no draw binds the row's block");
        for draw in &of_row {
            // its module: the shader's code in it, so a key and a pipeline no draw had before
            assert!(draw.text.contains(EMBER_ALPHA), "{label}: the contribution is in the row's module");
            assert!(draw.text.contains("const EMBER_FADE: f32 = 0.5;"), "{label}");
            assert!(!before.contains(draw.text.as_str()), "{label}: a module of its own");
            if same_device {
                assert!(was.iter().all(|other| other.pipeline != draw.pipeline), "{label}: a pipeline of its own");
            }
            // its bindings: the block's place in the host's buffer, the texture in slot 5 and nowhere else
            assert_eq!((draw.values.1, draw.values.2), (u64::from(BLOCK.0), u64::from(BLOCK.1)), "{label}");
            let white = draw.textures[0];
            for (n, view) in draw.textures.iter().enumerate() {
                assert_eq!(*view == white, n != 1, "{label}: slot {}", 4 + n);
            }
        }
        // every other draw: a module it had before
        for draw in now.iter().filter(|draw| draw.values.0 != buffer) {
            assert!(before.contains(draw.text.as_str()), "{label}: another draw's module changed");
        }
    };
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&named) {
        check(label, was, now, buffer, true);
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
    let row_texts: Vec<HashSet<String>> = named
        .iter()
        .map(|drawn| {
            drawn
                .iter()
                .filter(|draw| draw.values.0 == buffer)
                .map(|draw| draw.text.clone())
                .collect()
        })
        .collect();

    // the device is lost and another attached: the host commits its meshes and gives its buffer and its textures
    // again (they were the device's), and registers nothing: the registration is the core's
    scene.restore();
    scene.commit_meshes();
    let buffer = give(&mut scene, &mut kinds);
    let base = texture(&mut scene, true);
    let handle = texture(&mut scene, true);
    textures[1] = handle;
    write_row(&mut scene, &mut kinds, material, Some(base), EMBER, [HANDLE, BLOCK.0, BLOCK.1, 0], textures, [0, 0]);
    let restored = frames_of(&mut scene, &mut kinds, 2);
    assert_eq!(registry(&mut kinds).counts(), [1, 0, 0]);
    for (at, label) in PASSES.iter().enumerate() {
        check(label, &plain[at], &restored[at], buffer, false);
        let now: HashSet<String> = restored[at]
            .iter()
            .filter(|draw| draw.values.0 == buffer)
            .map(|draw| draw.text.clone())
            .collect();
        assert_eq!(now, row_texts[at], "{label}: the row's modules after the restore");
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn a_plugins_feature_on_a_row_changes_that_rows_draws_and_no_other_draws() {
    let (mut scene, material, mut kinds) = start(material_surface::OPAQUE, |_| [0, 0]);
    let plain = frames_of(&mut scene, &mut kinds, 2 * WARM);

    // a feature asked before the plugin's: the plugin's is the second bit
    assert_eq!(registry(&mut kinds).feature("LIGHTMAP"), Some(0));
    assert!(registry(&mut kinds).register(record::KIND_PLUGIN, &wind()));
    let bit = registry(&mut kinds).feature("WIND").expect("the plugin's feature");
    assert_eq!(bit, 1);

    // registered and on no row: every draw is what it was
    let off = frames_of(&mut scene, &mut kinds, 2);
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&off) {
        let before = texts(was);
        assert!(now.iter().all(|draw| before.contains(draw.text.as_str())), "{label}");
    }

    // the row turns the feature on (and names a block, so its draws are told from the others')
    let buffer = give(&mut scene, &mut kinds);
    let mut textures = [0; 8];
    textures[5] = texture(&mut scene, true);
    write_row(&mut scene, &mut kinds, material, None, 0, [HANDLE, BLOCK.0, BLOCK.1, 0], textures, [1 << bit, 0]);
    let on = frames_of(&mut scene, &mut kinds, 2);
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&on) {
        let before = texts(was);
        let of_row: Vec<&Drawn> = now.iter().filter(|draw| draw.values.0 == buffer).collect();
        assert!(!of_row.is_empty(), "{label}: no draw binds the row's block");
        for draw in &of_row {
            assert!(draw.text.contains(WIND_CODE), "{label}: the plugin's code is in the row's module");
            for declared in WIND_DECLARED {
                assert!(draw.text.contains(declared), "{label}: {declared}");
            }
            // its value is in the row's block, its texture in slot 9 and nowhere else
            assert!(draw.values.2 >= u64::from(WIND_OFFSET) + 16, "{label}");
            for (n, view) in draw.textures.iter().enumerate() {
                assert_eq!(*view == draw.textures[0], n != 5, "{label}: slot {}", 4 + n);
            }
            assert!(was.iter().all(|other| other.pipeline != draw.pipeline), "{label}: a pipeline of its own");
        }
        let others: Vec<&Drawn> = now.iter().filter(|draw| draw.values.0 != buffer).collect();
        if *label == GEOMETRY || *label == COLOUR {
            assert!(!others.is_empty(), "{label}");
        }
        for draw in others {
            assert!(!draw.text.contains(WIND_CODE), "{label}: another draw has the plugin's code");
            assert!(before.contains(draw.text.as_str()), "{label}: another draw's module changed");
        }
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

/// A plugin whose vertex code reads every attribute a mesh may have.
const SWAY_CODE: &str =
    "vertex.pos_local += vertex.tangent.xyz * (vertex.uv.x + vertex.uv2.y) * SWAY_REACH;";

fn sway() -> Vec<u8> {
    Record::plugin("SWAY", "sway")
        .entry(Entry::new("vertex.definitions", "const SWAY_REACH: f32 = 0.5;"))
        .entry(Entry::new("vertex.position", SWAY_CODE))
        .bytes()
}

/// The shadow passes of [`PASSES`].
const CASTERS: std::ops::Range<usize> = 2..5;

/// The scene whose mover is a cube with the streams `streams`, drawn with an opaque material of its own (`flags`)
/// that turns the sway plugin on when `on`: every draw of the row in the shadow passes, by pass. The plugin is
/// registered either way.
fn swaying(streams: u16, flags: u8, on: bool) -> Vec<Vec<Drawn>> {
    let mut scene = Scene::new();
    let layout = mesh_vertex_layout::POSITION_NORMAL_UV;
    let mesh = scene.host.cube_streams(&mut scene.device, layout, streams);
    scene.made.first = (gbuffer_host::common::row(mesh) as u32, mesh, layout);
    let material = scene.shaded_as(material_surface::OPAQUE);
    let row = gbuffer_host::common::row(material);
    scene.material_flags(row, flags);
    let mut kinds: Table = And(Carded::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    assert!(registry(&mut kinds).register(record::KIND_PLUGIN, &sway()));
    assert_eq!(registry(&mut kinds).feature("SWAY"), Some(0));
    let buffer = give(&mut scene, &mut kinds);
    scene.material_own(row, [HANDLE, BLOCK.0, BLOCK.1, 0], [0; 8], 0, [u32::from(on), 0]);
    scene.end(&mut kinds);
    let mut drawn = frames_of(&mut scene, &mut kinds, 3 * WARM);
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
    drawn
        .drain(CASTERS)
        .map(|of_pass| of_pass.into_iter().filter(|draw| draw.values.0 == buffer || !on).collect())
        .collect()
}

#[test]
fn a_caster_whose_plugin_moves_it_reads_what_the_mesh_has_in_every_shadow_pass() {
    let both = mesh_streams::TANGENT | mesh_streams::UV2;
    let (uv, tangent, uv2) = ("@location(2) uv: vec2f", "@location(4) tangent: vec4f", "@location(5) uv2: vec2f");
    // the colours are a stream no caster's code can read: not bound
    for (streams, reads, buffers) in [
        (both | mesh_streams::COLOR, &[uv, tangent, uv2][..], 3),
        (mesh_streams::UV2, &[uv, uv2][..], 2),
        (0, &[uv][..], 1),
    ] {
        for (label, drawn) in PASSES[CASTERS].iter().zip(swaying(streams, material_flags::CASTS, true)) {
            assert!(!drawn.is_empty(), "{label}: the row casts");
            for draw in &drawn {
                assert!(draw.text.contains(SWAY_CODE), "{label}: the plugin's code");
                for declared in [uv, tangent, uv2] {
                    assert_eq!(draw.text.contains(declared), reads.contains(&declared), "{label}: {declared}");
                }
                assert_eq!(draw.buffers, buffers, "{label}: the streams bound");
            }
        }
    }
    // the plugin off: the casters read the position and the normal, whatever the mesh has
    for (label, drawn) in PASSES[CASTERS].iter().zip(swaying(both, material_flags::CASTS, false)) {
        assert!(!drawn.is_empty(), "{label}");
        for draw in &drawn {
            for declared in [uv, tangent, uv2] {
                assert!(!draw.text.contains(declared), "{label}: {declared}");
            }
            assert_eq!(draw.buffers, 1, "{label}");
        }
    }
}

#[test]
fn a_material_whose_shadow_moves_casts_when_its_row_names_the_code_that_moves_it() {
    let moves = material_flags::CASTS | material_flags::SHADOW_MOVES;
    for (label, drawn) in PASSES[CASTERS].iter().zip(swaying(0, moves, true)) {
        assert!(!drawn.is_empty(), "{label}: its own code casts");
    }
    // the code off: its shadow is the host's, so it draws less than a material whose shadow stands
    for ((label, moving), still) in PASSES[CASTERS]
        .iter()
        .zip(swaying(0, moves, false))
        .zip(swaying(0, material_flags::CASTS, false))
    {
        assert!(moving.len() < still.len(), "{label}: {} of {}", moving.len(), still.len());
    }
}

#[test]
fn a_cutout_with_no_texture_is_cut_in_the_shadow_maps_by_its_own_shaders_code() {
    let mut scene = Scene::new();
    let material = scene.shaded_as(material_surface::CUTOUT);
    let mut kinds: Table = And(Carded::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    assert!(registry(&mut kinds).register(record::KIND_SHADER, &ember()));
    let buffer = give(&mut scene, &mut kinds);
    scene.end(&mut kinds);
    write_row(&mut scene, &mut kinds, material, None, EMBER, [HANDLE, BLOCK.0, BLOCK.1, 0], [0; 8], [0, 0]);
    let drawn = frames_of(&mut scene, &mut kinds, 2);
    for (label, drawn) in PASSES.iter().zip(&drawn) {
        let of_row: Vec<&Drawn> = drawn.iter().filter(|draw| draw.values.0 == buffer).collect();
        assert!(!of_row.is_empty(), "{label}: the row is drawn");
        assert!(of_row.iter().all(|draw| draw.text.contains(EMBER_ALPHA)), "{label}: cut by its code");
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

#[test]
fn a_draw_with_a_texture_of_its_own_binds_it_in_all_four_passes() {
    let mut atlas = 0;
    let (mut scene, _, mut kinds) = start(material_surface::OPAQUE, |scene| {
        atlas = texture(scene, true);
        [atlas, 0]
    });
    assert_ne!(atlas, 0);
    // from the first frame: the kind's casters stand still, so each shadow map draws them once
    let drawn = frames_of(&mut scene, &mut kinds, 2 * WARM);
    for (label, drawn) in PASSES.iter().zip(&drawn) {
        // the kind's draws: slot 10 is the draw's texture, every other slot the white fallback
        let own: Vec<&Drawn> = drawn
            .iter()
            .filter(|draw| draw.textures[6] != draw.textures[0])
            .collect();
        assert!(!own.is_empty(), "{label}: no draw binds a texture of its own in slot 10");
        for draw in &own {
            let white = draw.textures[0];
            for (n, view) in draw.textures.iter().enumerate() {
                assert_eq!(*view == white, n != 6, "{label}: slot {}", 4 + n);
            }
            assert_eq!(draw.textures[6], own[0].textures[6], "{label}: one texture");
        }
        // and the others bind none: the mesh kinds' draws
        assert!(drawn.iter().any(|draw| draw.textures[6] == draw.textures[0]), "{label}");
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

/// Writes one column of a row in the frame begun (the tables' one group, `ALL`).
fn column<T>(scene: &mut Scene, table: u32, column: usize, handle: u32, value: T, group: u8) {
    let log_rows = scene.host.capacities.log_rows;
    let row = gbuffer_host::common::row(handle);
    gbuffer_host::common::write(&mut scene.host.core, table, column, row, value, group, log_rows);
}

/// A plugin that carries the lightmap coordinate to the fragment as code would before it reads the atlas (CM4's
/// decode): the second UV set by the instance's rectangle, on a varying of its own.
const CARRY_CODE: &str = "vertex.own0 = vec4f(vertex.uv2 * vertex.inst_st.xy + vertex.inst_st.zw, 0.0, 0.0);";
const READ_CODE: &str = "surface.alpha *= textureSampleLevel(carry_atlas, carry_atlas_sampler, surface.own0.xy, 0.0).a;";

/// What [`lightmapped`] made: handles.
struct Baked {
    atlas: u32,
    light: u32,
    drawable: u32,
    material: u32,
}

/// A cube with the streams `streams` in a batch of its own that names a lightmap with directions, whose light is
/// multiplied by 8, and a material of its own that turns on `features`: drawn until its pipelines are ready.
fn lightmapped(scene: &mut Scene, kinds: &mut Table, streams: u16, features: [u32; 2], rectangle: [f32; 4]) -> Baked {
    const ALL: u8 = 1;
    // the lightmap table has room from the next frame on
    scene.host.capacities.lightmaps = 4;
    let [light, direction] = [texture(scene, true), texture(scene, true)];
    scene.begin();
    let mesh = match streams {
        0 => scene.made.first.1,
        streams => scene.host.cube_streams(&mut scene.device, scene.made.first.2, streams),
    };
    let material = scene.host.material(material_surface::OPAQUE, 0);
    let batch = scene.host.batch(mesh, material);
    let drawable = scene.host.drawable(batch, kinds_host::cube_at([0.0, 0.0, 2.0], 1.0));
    scene.material_own(gbuffer_host::common::row(material), [0; 4], [0; 8], 0, features);
    let atlas = render_core::scene::try_alloc(&mut scene.host.core.scene, Lightmap::DESC.id);
    assert_ne!(atlas, 0);
    let table = Lightmap::DESC.id;
    let live = lightmap_flags::LIVE | lightmap_flags::DIRECTIONAL;
    column(scene, table, Lightmap::flags.index(), atlas, live, ALL);
    column(scene, table, Lightmap::light.index(), atlas, light, ALL);
    column(scene, table, Lightmap::direction.index(), atlas, direction, ALL);
    column(scene, table, Lightmap::scale.index(), atlas, 8.0f32, ALL);
    let table = Batch::DESC.id;
    let flags = batch_flags::LIVE | batch_flags::LIGHTMAP;
    column(scene, table, Batch::flags.index(), batch, flags, ALL);
    let row = gbuffer_host::common::row(atlas) as u32;
    column(scene, table, Batch::lightmap.index(), batch, row, ALL);
    let mut params = [0.0f32; 16];
    params[..4].copy_from_slice(&rectangle);
    let group = gbuffer_host::common::group("PARAMS");
    column(scene, Drawable::DESC.id, Drawable::params.index(), drawable, params, group);
    scene.end(kinds);
    frames_of(scene, kinds, 2 * WARM);
    Baked { atlas, light, drawable, material }
}

/// The last eight words of the instance record `draw` reads first, of a frame that wrote it: its tags and its
/// lightmap rectangle.
fn record_end(scene: &Scene, draw: &render_null::DrawRecord) -> [u32; 8] {
    let instances = scene.device.inner.bind_group(draw.bind_groups[2]).expect("group 2");
    let BindingResource::Buffer { buffer, offset, .. } = instances[0].resource else { panic!("the instances") };
    let at = offset as usize + draw.first_instance as usize * 160 + 32 * 4;
    let bytes = scene.device.writes.iter().rev().find_map(|(to, from, bytes)| {
        let from = at.checked_sub(*from as usize)?;
        (*to == buffer).then(|| bytes.get(from..from + 32))?
    });
    let bytes = bytes.expect("the frame wrote its instances' records");
    core::array::from_fn(|word| u32::from_le_bytes(bytes[word * 4..][..4].try_into().unwrap()))
}

/// A frame's draws in the two scene passes whose module has `declares`: each with its record's last eight words.
fn scene_draws(scene: &mut Scene, kinds: &mut Table, declares: &str) -> Vec<(Drawn, [u32; 8])> {
    scene.device.inner.take_log();
    scene.device.writes.clear();
    scene.frame(kinds);
    let log = scene.device.inner.log();
    let passes = log.passes.iter().filter(|pass| pass.label == GEOMETRY || pass.label == COLOUR);
    let drawn = passes.flat_map(|pass| pass.draws.iter()).map(|draw| {
        let entries = scene.device.inner.bind_group(draw.bind_groups[1]).expect("group 1");
        (drawn_of(scene, draw.pipeline, entries, 0), record_end(scene, draw))
    });
    drawn.filter(|(drawn, _)| drawn.text.contains(declares)).collect()
}

/// The surface that will read a lightmap (task LM): its modules declare the two textures, its draw binds
/// them, and its record says how to read them, whom it is lit by and that it takes shadows. Ruling R160: the variant
/// is LIGHTMAP's; what else lights a surface is in the frame's group.
#[test]
fn a_lightmapped_mesh_with_a_second_uv_set_is_a_variant_that_binds_its_lightmap() {
    const DECLARED: &str = "@group(1) @binding(22) var lightmap_light: texture_2d<f32>;";
    const LAYERS: u32 = 0b101;
    let mut scene = Scene::new();
    let mut kinds: Table = And(Carded::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let baked = lightmapped(&mut scene, &mut kinds, mesh_streams::UV2, [0, 0], [0.5, 0.25, 0.125, 0.75]);
    let group = gbuffer_host::common::group("FLAGS");
    let flags = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::RECEIVE_SHADOW;
    scene.begin();
    column(&mut scene, Drawable::DESC.id, Drawable::flags.index(), baked.drawable, flags, group);
    column(&mut scene, Drawable::DESC.id, Drawable::layer_mask.index(), baked.drawable, LAYERS, group);
    scene.end(&mut kinds);

    let bound = scene_draws(&mut scene, &mut kinds, DECLARED);
    assert_eq!(bound.len(), 2, "in both scene passes, which share a draw's group");
    let (drawn, record) = &bound[0];
    assert!(!drawn.textures[6].is_null() && !drawn.textures[7].is_null());
    let lit = lit::RECEIVES_SHADOWS | lit::LIGHTMAP | lit::LIGHTMAP_DIRECTIONS | 3 << lit::LIGHTMAP_SCALE_SHIFT;
    assert_eq!(record[1..4], [0, LAYERS, lit]);
    assert_eq!(record[4..], [0.5f32, 0.25, 0.125, 0.75].map(f32::to_bits));

    // while the atlas is not there the variant stays, and the record says there is nothing to read
    scene.begin();
    column(&mut scene, Lightmap::DESC.id, Lightmap::light.index(), baked.atlas, 0u32, 1);
    scene.end(&mut kinds);
    let bound = scene_draws(&mut scene, &mut kinds, DECLARED);
    assert_eq!((bound.len(), bound[0].1[3]), (2, lit::RECEIVES_SHADOWS));
    scene.begin();
    column(&mut scene, Lightmap::DESC.id, Lightmap::light.index(), baked.atlas, baked.light, 1);
    scene.end(&mut kinds);

    // the scene's `lightmapping.filtering`: at the nearest texel, and by the filter again
    let live = lightmap_flags::LIVE | lightmap_flags::DIRECTIONAL;
    for (flags, point) in [(live | lightmap_flags::POINT, lit::LIGHTMAP_POINT), (live, 0)] {
        scene.begin();
        column(&mut scene, Lightmap::DESC.id, Lightmap::flags.index(), baked.atlas, flags, 1);
        scene.end(&mut kinds);
        let bound = scene_draws(&mut scene, &mut kinds, DECLARED);
        assert_eq!((bound.len(), bound[0].1[3]), (2, lit | point));
    }

    // a material that names all four maps: a device of 16 sampled textures has room for five beside the frame's 11,
    // so the surface is drawn without its lightmap
    let named = |scene: &mut Scene, kinds: &mut Table| {
        let maps = [0; 4].map(|_| texture(scene, true));
        scene.begin();
        for (which, map) in maps.into_iter().enumerate() {
            scene.host.material_texture(baked.material, which, map);
        }
        scene.end(kinds);
        frames_of(scene, kinds, 2 * WARM);
        assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
        let drawn = scene_draws(scene, kinds, "var emissive_texture: texture_2d<f32>;");
        let lightmapped = drawn.iter().filter(|(drawn, _)| drawn.text.contains(DECLARED)).count();
        (drawn.len(), lightmapped)
    };
    assert_eq!(named(&mut scene, &mut kinds), (2, 0));
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
}

#[test]
fn a_lightmapped_batch_binds_its_atlases_and_its_instances_carry_their_rectangle_to_the_fragment() {
    const ALL: u8 = 1;
    const RECTANGLE: [f32; 4] = [0.5, 0.25, 0.125, 0.75];
    let mut scene = Scene::new();
    let mut kinds: Table = And(Carded::default(), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    let carry = Record::plugin("CARRY", "carry")
        .entry(Entry::new("vertex.end", CARRY_CODE))
        .entry(Entry::new("fragment.alpha", READ_CODE))
        .texture("atlas", 10)
        .texture("direction", 11)
        .bytes();
    assert!(registry(&mut kinds).register(record::KIND_PLUGIN, &carry), "{:?}", registry(&mut kinds).refusals().last());
    assert_eq!(registry(&mut kinds).feature("CARRY"), Some(0));
    scene.end(&mut kinds);

    let baked = lightmapped(&mut scene, &mut kinds, 0, [1, 0], RECTANGLE);
    let (atlas, light, live) = (baked.atlas, baked.light, lightmap_flags::LIVE | lightmap_flags::DIRECTIONAL);

    let atlases = |scene: &mut Scene, kinds: &mut Table| -> Vec<(Drawn, [u32; 8])> {
        scene.device.inner.take_log();
        scene.device.writes.clear();
        scene.frame(kinds);
        let log = scene.device.inner.log();
        let mut of_code = Vec::new();
        for draw in log.passes.iter().filter(|p| p.label == GEOMETRY || p.label == COLOUR).flat_map(|p| p.draws.iter()) {
            let entries = scene.device.inner.bind_group(draw.bind_groups[1]).expect("group 1");
            let drawn = drawn_of(scene, draw.pipeline, entries, 0);
            if !drawn.text.contains(CARRY_CODE) {
                assert!(drawn.textures[6..].iter().all(|view| *view == drawn.textures[0]), "another draw has an atlas");
                continue;
            }
            assert!(drawn.text.contains(READ_CODE) && drawn.text.contains("@location(11) own0: vec4f"));
            of_code.push((drawn, record_end(scene, draw)));
        }
        of_code
    };
    let bound = atlases(&mut scene, &mut kinds);
    assert_eq!(bound.len(), 2, "drawn in both scene passes");
    for (drawn, record) in &bound {
        let [light, direction] = [drawn.textures[6], drawn.textures[7]];
        assert!(light != drawn.textures[0] && direction != drawn.textures[0] && light != direction);
        assert_eq!(record[4..], RECTANGLE.map(f32::to_bits));
    }

    // a flat atlas binds its light alone, and one still loading (no handle) the fallback: drawn either way
    let table = Lightmap::DESC.id;
    for (live, light, bindings) in [(lightmap_flags::LIVE, light, [true, false]), (live, 0, [false, true])] {
        scene.begin();
        column(&mut scene, table, Lightmap::flags.index(), atlas, live, ALL);
        column(&mut scene, table, Lightmap::light.index(), atlas, light, ALL);
        scene.end(&mut kinds);
        let bound = atlases(&mut scene, &mut kinds);
        assert_eq!(bound.len(), 2);
        for (drawn, _) in &bound {
            let white = drawn.textures[0];
            assert_eq!([drawn.textures[6] != white, drawn.textures[7] != white], bindings);
        }
    }
    assert_eq!(registry(&mut kinds).refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

/// A draw refused each time it comes back is said once, whatever another draw of its material row does (Q16).
#[test]
fn a_draw_the_device_refuses_is_said_once_while_another_of_its_row_is_drawn_every_frame() {
    let (mut scene, _, mut kinds) = start(material_surface::OPAQUE, |scene| [texture(scene, true), 0]);
    frames_of(&mut scene, &mut kinds, 2 * WARM);
    let said = |scene: &Scene| -> Vec<String> {
        let results = &scene.host.core.frame.results;
        let words = |id: u32| results.refused(render_core::refused::TEXT + id);
        (0..64).filter_map(words).map(String::from).collect()
    };
    assert_eq!(said(&scene), [""; 0]);
    // from here on a material group is refused when it is made: the drawn row's groups are cached, the other's is new
    let other = texture(&mut scene, true);
    scene.device.refuse_group = Some("gbuffer/material/scene");
    let mut first = None;
    for _ in 0..4 {
        kinds.0.also = [other, 0];
        scene.frame(&mut kinds);
        kinds.0.also = [0; 2];
        // (a frame's counts are given out at the next)
        scene.frame(&mut kinds);
        assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 2, "one in each scene pass");
        scene.frame(&mut kinds);
        assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
        // the same line under the same id: one repeated would have an id of its own, where the first is forgotten
        let results = &scene.host.core.frame.results;
        let ids: Vec<u32> = (0..64).filter(|id| results.refused(render_core::refused::TEXT + id).is_some()).collect();
        assert_eq!(ids, *first.get_or_insert(ids.clone()), "said once");
    }
    let lines = said(&scene);
    assert_eq!(lines.len(), 1, "{lines:?}");
    let row = gbuffer_host::common::row(scene.made.material);
    let start = format!("material row {row}, in a draw with textures {other} and 0 of its own, is not drawn: ");
    assert!(lines[0].starts_with(&start), "{lines:?}");
}

#[test]
fn a_draw_whose_own_texture_is_not_whole_is_left_out_counted_and_named_until_it_is() {
    let (mut scene, _, mut kinds) = start(material_surface::OPAQUE, |_| [0, 0]);
    frames_of(&mut scene, &mut kinds, 2 * WARM);
    let plain = frames_of(&mut scene, &mut kinds, 3);
    let scene_draws = [plain[0].len() / 3, plain[1].len() / 3];
    assert!(scene_draws[0] > 1 && scene_draws[1] > 1);

    // the second of its textures is allocated and not written yet
    let late = texture(&mut scene, false);
    kinds.0.textures = [0, late];
    let short = frames_of(&mut scene, &mut kinds, 3);
    for (at, label) in [GEOMETRY, COLOUR].iter().enumerate() {
        assert_eq!(short[at].len() / 3, scene_draws[at] - 1, "{label}: the draw is left out, the others drawn");
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 2, "one in each scene pass");
    let refusals = *registry(&mut kinds).refusals();
    assert!(refusals.count() > 0);
    assert!(
        refusals.last().contains("a draw's own texture 1 is named and not bound"),
        "{}",
        refusals.last()
    );
    assert!(refusals.last().contains("a draw of material row"), "{}", refusals.last());

    // written: drawn from the next frame, with the texture in slot 11
    fill(&mut scene, late);
    let whole = frames_of(&mut scene, &mut kinds, 3);
    for (at, label) in [GEOMETRY, COLOUR].iter().enumerate() {
        assert_eq!(whole[at].len() / 3, scene_draws[at], "{label}");
        assert!(
            whole[at].iter().any(|draw| draw.textures[7] != draw.textures[0] && draw.textures[6] == draw.textures[0]),
            "{label}: slot 11"
        );
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}
