//! A material's own block and textures in the four record-drawing passes (seam S0h; layout revision 12's
//! `Material.values`, `textures` and `texture_samplers`): group 1 of the geometry pass, the colour pass, the cascade
//! pass and the local maps' pass holds, beside the pass's own entries, a uniform block at binding 9 and the textures
//! of slots 4 to 11 at 10, 12, … 24, each with its sampler after it. On the null device, through
//! `frame::execute_frame_with`, with the engine's kinds and one registered shader (a caster carries its row's own
//! bindings when the row names a shader of its own).
//!
//! The device keeps each layout's entries and each group's, and each draw names its groups, so what a draw binds is
//! read back: a row that names nothing binds the zeroes and the white fallback; a row that names a block of a host
//! buffer given for the frame and a texture in slot 5 binds them in every pass; a row that names what is not there is
//! not drawn, its draws counted skipped and the row named in the registry's refusals; and the counts a stage are
//! inside WebGPU's default limits (16 sampled textures and 16 samplers).

mod gbuffer_host;
mod kinds_host;

use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{shading_model, texture_format};
use render_core::graph::spec::Given;
use render_core::passes::kinds::{And, BuiltIn, HostBuffer, Kind, Kinds, Shaders};
use render_core::Status;
use render_device::{
    buffer_usage, shader_stage, BindGroupEntry, BindingResource, BindingType, BufferDesc, BufferId,
    Device, TextureViewId,
};
use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Shader};
use render_shader::geometry::bind;

/// Frames before the one asserted on: the pipelines are ready.
const WARM: usize = 8;

/// The four passes that draw records, by the label of their draws' device passes (the local maps' twice).
const PASSES: [&str; 5] = [GEOMETRY, COLOUR, CASCADE, SPOT, POINT];

/// The textures and samplers each pass's fragment stage reads, over its pipeline's layouts: the surface's four and a
/// material's own eight in the scene passes (the colour pass with the environment's table and the shadow maps
/// besides, and three samplers of theirs); a caster's alpha texture and the material's own eight (a local map's
/// mover drawn over a kept face reads that face too, one texture more: the point light's faces here).
const FRAGMENT: [(usize, usize); 5] = [(12, 12), (14, 15), (9, 9), (9, 9), (10, 9)];

/// The stand-in shader's id.
const STAND_IN: u32 = 0x7374_616e;

static CODE: [Code<'static>; 1] = [Code::new(Contribution::new(
    "standIn",
    "fragment.definitions",
    "const STAND_IN_TINT: f32 = 2.0;",
    &[],
))];

static SHADERS: [Shader<'static>; 1] = [Shader {
    id: STAND_IN,
    name: "shaders/standIn",
    model: ShadingModel::Default,
    keywords: &[],
    code: &CODE,
}];

/// The kind that holds one registered shader. It draws nothing.
#[derive(Default)]
struct Registered;

impl Kind for Registered {
    const NAME: &'static str = "registered";

    fn shaders(&self) -> Option<Shaders<'_>> {
        Some(Shaders {
            shaders: &SHADERS,
            features: &[],
            plugins: &[],
        })
    }
}

type Table = render_core::kinds![Registered; BuiltIn];

/// The host buffer's handle, as the boundary's `buffer_alloc` would name it.
const HANDLE: u32 = (3 << 16) | 5;
/// Its bytes, and the block the row names in it.
const BUFFER_BYTES: u64 = 2048;
const BLOCK: (u32, u32) = (512, 96);

/// What a draw binds in group 1 of a material's own.
#[derive(Clone, Debug, PartialEq)]
struct Own {
    /// The block: its buffer, offset and bytes.
    values: (BufferId, u64, u64),
    /// The views of slots 4 to 11.
    textures: [TextureViewId; 8],
}

fn own_of(entries: &[BindGroupEntry]) -> Own {
    let at = |binding: u32| {
        entries
            .iter()
            .find(|entry| entry.binding == binding)
            .unwrap_or_else(|| panic!("binding {binding} of group 1"))
            .resource
    };
    let BindingResource::Buffer { buffer, offset, size } = at(bind::MATERIAL_VALUES) else {
        panic!("binding 9 is the block");
    };
    let mut textures = [TextureViewId::NULL; 8];
    for (n, view) in textures.iter_mut().enumerate() {
        let slot = bind::OWN_TEXTURE_FIRST + n as u32;
        let BindingResource::TextureView(texture) = at(bind::own_texture(slot)) else {
            panic!("slot {slot}'s texture");
        };
        assert!(
            matches!(at(bind::own_sampler(slot)), BindingResource::Sampler(sampler) if !sampler.is_null()),
            "slot {slot}'s sampler"
        );
        *view = texture;
    }
    Own {
        values: (buffer, offset, size),
        textures,
    }
}

/// One more frame, and for each of the five device passes what each of its draws binds of a material's own.
fn frame_of(scene: &mut Scene, kinds: &mut Table) -> Vec<Vec<Own>> {
    scene.device.inner.take_log();
    scene.frame(kinds);
    let log = scene.device.inner.log();
    PASSES
        .iter()
        .map(|label| {
            log.passes
                .iter()
                .filter(|pass| pass.label == *label)
                .flat_map(|pass| pass.draws.iter())
                .map(|draw| {
                    own_of(
                        scene
                            .device
                            .inner
                            .bind_group(draw.bind_groups[1])
                            .expect("the draw's group 1"),
                    )
                })
                .collect()
        })
        .collect()
}

/// The sampled textures and the samplers the stage `stage` reads, over the layouts of each pass's pipelines in the
/// frame before: the most of any pipeline of the pass.
fn stage_counts(scene: &Scene, stage: u32) -> Vec<(usize, usize)> {
    let log = scene.device.inner.log();
    PASSES
        .iter()
        .map(|label| {
            let mut most = (0, 0);
            for draw in log
                .passes
                .iter()
                .filter(|pass| pass.label == *label)
                .flat_map(|pass| pass.draws.iter())
            {
                let pipeline = scene.device.inner.pipeline(draw.pipeline).expect("a pipeline");
                let (mut textures, mut samplers) = (0, 0);
                for layout in &pipeline.layouts {
                    for entry in scene.device.layout(*layout).1 {
                        if entry.visibility & stage == 0 {
                            continue;
                        }
                        match entry.ty {
                            BindingType::Texture { .. } => textures += 1,
                            BindingType::Sampler(_) => samplers += 1,
                            _ => {}
                        }
                    }
                }
                most = (most.0.max(textures), most.1.max(samplers));
            }
            most
        })
        .collect()
}

/// A whole 4 × 4 colour texture in the core's table.
fn texture(scene: &mut Scene) -> u32 {
    let handle = scene.host.core.gpu.context.texture_alloc(
        Some(&mut scene.device),
        [4, 4, 1],
        texture_format::RGBA8,
        1,
    );
    assert_ne!(handle, 0);
    assert_eq!(
        scene
            .host
            .core
            .gpu
            .context
            .texture_write(&mut scene.device, handle, 0, &[200u8; 64]),
        Status::Ok
    );
    handle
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
    let registry = &mut kinds.1 .0;
    registry.give(core::iter::once(HostBuffer {
        handle: HANDLE,
        given: Given {
            buffer,
            generation: 1,
            size: BUFFER_BYTES,
        },
    }));
    buffer
}

/// Writes what the row names of its own in a frame of its own, then draws until the pipelines are ready.
fn with_own(
    scene: &mut Scene,
    kinds: &mut Table,
    row: usize,
    values: [u32; 4],
    textures: [u32; 8],
) -> Vec<Vec<Own>> {
    scene.begin();
    scene.material_shader(row, STAND_IN, [0, 0], shading_model::DEFAULT);
    scene.material_own(row, values, textures, 0, [0, 0]);
    scene.end(kinds);
    for _ in 0..WARM {
        scene.frame(kinds);
    }
    frame_of(scene, kinds)
}

fn start() -> (Scene, usize, Table) {
    let mut scene = Scene::new();
    let row = scene.shaded();
    let mut kinds: Table = And(Registered, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    (scene, row, kinds)
}

#[test]
fn a_row_that_names_nothing_binds_the_zeroes_and_the_white_fallback_inside_a_stages_limits() {
    let (mut scene, _, mut kinds) = start();
    let plain = frame_of(&mut scene, &mut kinds);
    for (label, draws) in PASSES.iter().zip(&plain) {
        assert!(!draws.is_empty(), "{label} drew nothing");
        for own in draws {
            // the zeroes, whole; one view (the white fallback) in all eight slots
            assert_eq!(
                (own.values.1, own.values.2),
                (0, u64::from(bind::OWN_VALUES_BYTES_MOST)),
                "{label}"
            );
            assert!(own.textures.iter().all(|view| *view == own.textures[0]), "{label}");
        }
        // one buffer of zeroes a pass
        assert!(draws.iter().all(|own| own.values.0 == draws[0].values.0), "{label}");
    }

    // the counts a stage, over each pipeline's layouts: inside WebGPU's default limits, and as stated
    let fragment = stage_counts(&scene, shader_stage::FRAGMENT);
    let vertex = stage_counts(&scene, shader_stage::VERTEX);
    for (at, label) in PASSES.iter().enumerate() {
        assert_eq!(fragment[at], FRAGMENT[at], "{label}: the fragment stage");
        assert_eq!(vertex[at], (8, 8), "{label}: the vertex stage");
        assert!(fragment[at].0 <= 16 && fragment[at].1 <= 16, "{label}");
    }
    assert_eq!(kinds.1 .0.refusals().count(), 0);
}

#[test]
fn a_rows_block_and_its_texture_in_slot_5_are_bound_in_all_four_passes() {
    let (mut scene, row, mut kinds) = start();
    let plain = frame_of(&mut scene, &mut kinds);
    let buffer = give(&mut scene, &mut kinds);
    let handle = texture(&mut scene);
    let mut textures = [0u32; 8];
    textures[1] = handle;
    let named = with_own(&mut scene, &mut kinds, row, [HANDLE, BLOCK.0, BLOCK.1, 0], textures);
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&named) {
        assert_eq!(now.len(), was.len(), "{label}: the row is drawn as often");
        let white = was[0].textures[0];
        let of_row: Vec<_> = now.iter().filter(|own| own.values.0 == buffer).collect();
        assert!(!of_row.is_empty(), "{label}: no draw binds the row's block");
        for own in &of_row {
            assert_eq!(
                (own.values.1, own.values.2),
                (u64::from(BLOCK.0), u64::from(BLOCK.1)),
                "{label}: the block's place in the host's buffer"
            );
            for (n, view) in own.textures.iter().enumerate() {
                // slot 5 is the row's texture; every other slot the white fallback
                assert_eq!(*view == white, n != 1, "{label}: slot {}", 4 + n);
            }
        }
        if *label == GEOMETRY || *label == COLOUR {
            // every other row's draws: what they bound before
            let others = now.iter().filter(|own| own.values.0 != buffer).count();
            assert!(others > 0, "{label}");
            assert!(
                now.iter()
                    .filter(|own| own.values.0 != buffer)
                    .all(|own| *own == was[0]),
                "{label}: another row's draw binds the zeroes and the fallback"
            );
        }
    }
    assert_eq!(kinds.1 .0.refusals().count(), 0);
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}

/// What the core has put on the error ring since the last call, each acknowledged: its `text_id`, its argument, and
/// the words of it.
fn said(scene: &mut Scene) -> Vec<(u32, u32, String)> {
    use render_abi::{Error, RingHeader, WireRecord};
    let results = &mut scene.host.core.frame.results;
    let ring = render_core::results::errors_ptr(results);
    // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header.
    let header = unsafe { std::slice::from_raw_parts(ring, RingHeader::STRIDE as usize) };
    let header = RingHeader::decode(header).unwrap();
    assert_eq!(header.lost, 0);
    assert!(header.head >= header.tail, "the test's few errors never wrap the ring");
    // SAFETY: as above; the ring holds its records from the tail to the head.
    let data = unsafe {
        std::slice::from_raw_parts(
            ring.add(render_core::results::RING_DATA as usize + header.tail as usize),
            (header.head - header.tail) as usize,
        )
    };
    let errors: Vec<Error> = data
        .chunks(Error::STRIDE as usize)
        .map(|record| Error::decode(record).unwrap())
        .collect();
    render_core::results::errors_ack(results, errors.len() as u32);
    errors
        .iter()
        .map(|error| {
            assert_eq!((error.severity, error.code), (1, Status::Device as u16));
            let words = results.refused(error.text_id).unwrap_or("(no words)");
            (error.text_id, error.arg, String::from(words))
        })
        .collect()
}

#[test]
fn a_row_whose_group_the_device_refuses_is_said_once_by_row_and_rule_and_its_draws_counted() {
    let (mut scene, row, mut kinds) = start();
    let plain = frame_of(&mut scene, &mut kinds);
    give(&mut scene, &mut kinds);
    assert_eq!(said(&mut scene), []);
    // from here on the device is given every material group without its last entry, and refuses it; the groups made
    // before are cached, so only the row that names something new asks for one
    for (label, pass, who) in [
        ("gbuffer/material/scene", 0, "is not drawn"),
        ("shadows/solid/cascades", 2, "casts no shadow"),
        ("localShadows/solid/maps", 3, "casts no shadow"),
    ] {
        scene.device.refuse_group = Some(label);
        // a block of its own a pass: a group no pass has made yet
        let refused = with_own(&mut scene, &mut kinds, row, [HANDLE, pass as u32 * 256, 64, 0], [0; 8]);
        assert!(refused[pass].len() < plain[pass].len(), "{label}: the row's draws are left out");
        scene.frame(&mut kinds);
        assert!(scene.host.core.frame.pipeline.skipped_draws > 0, "{label}: and counted");
        // nine frames refused it: one line, by its row, with what the null device's rule says
        let lines = said(&mut scene);
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert_eq!(lines[0].1, row as u32, "{lines:?}");
        assert_eq!(
            lines[0].2,
            format!(
                "material row {row} {who}: the device refused the bind group {label}: {}",
                render_null::Rule::GroupEntries.says()
            )
        );
        scene.device.refuse_group = None;
        scene.frame(&mut kinds);
        scene.frame(&mut kinds);
        assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0, "{label}: drawn again");
        assert_eq!(said(&mut scene), []);

        // it drew: refused after that, for the same reason, is news (Q5), under an id of its own
        scene.device.refuse_group = Some(label);
        with_own(&mut scene, &mut kinds, row, [HANDLE, 1024 + pass as u32 * 256, 64, 0], [0; 8]);
        scene.frame(&mut kinds);
        let again = said(&mut scene);
        assert_eq!(again.len(), 1, "{again:?}");
        assert_eq!((again[0].1, &again[0].2), (lines[0].1, &lines[0].2));
        assert_ne!(again[0].0, lines[0].0);
        scene.device.refuse_group = None;
        scene.frame(&mut kinds);
        scene.frame(&mut kinds);
        assert_eq!(said(&mut scene), []);
    }
}

#[test]
fn a_pipeline_the_device_refuses_is_said_once_by_label_and_rule() {
    let mut scene = Scene::new();
    let mut kinds: Table = And(Registered, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    // the colour pass's pipelines are asked for without their layouts: each fails, at a poll of a later frame
    scene.device.bare_pipelines = Some("colour/");
    scene.end(&mut kinds);
    for _ in 0..WARM * 2 {
        scene.frame(&mut kinds);
    }
    let lines = said(&mut scene);
    assert!(!lines.is_empty());
    for (_, key, words) in &lines {
        assert!(words.starts_with("the pipeline colour/"), "{words}");
        assert!(words.contains(render_null::Rule::BindingMissing.says()), "{words}");
        assert_eq!(lines.iter().filter(|line| line.1 == *key).count(), 1, "{lines:?}");
    }
    let ids: std::collections::BTreeSet<u32> = lines.iter().map(|line| line.0).collect();
    assert_eq!(ids.len(), lines.len(), "each by an id of its own");
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert_eq!(said(&mut scene), [], "and not again");
}

#[test]
fn a_row_that_names_what_is_not_there_is_not_drawn_and_is_named_and_counted() {
    let (mut scene, row, mut kinds) = start();
    let plain = frame_of(&mut scene, &mut kinds);
    let buffer = give(&mut scene, &mut kinds);

    // a block in a buffer nobody gave: the row's draws are left out of the scene passes, counted, and no caster of
    // the row is drawn with it
    let absent = with_own(&mut scene, &mut kinds, row, [HANDLE + 1, 0, 64, 0], [0; 8]);
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&absent) {
        assert!(now.len() < was.len(), "{label}: the row's draws are left out");
        assert!(now.iter().all(|own| own.values.0 != buffer), "{label}");
    }
    assert!(scene.host.core.frame.pipeline.skipped_draws > 0);
    let refusals = *kinds.1 .0.refusals();
    assert!(refusals.count() > 0);
    let words = refusals.last();
    assert!(words.contains(&format!("material row {row}")), "{words}");
    assert!(words.contains("Material.values"), "{words}");

    // a block past the buffer's end, one at no multiple of 256 and one of more bytes than a block may have: the same
    for values in [
        [HANDLE, 1792, 512, 0],
        [HANDLE, 100, 64, 0],
        [HANDLE, 0, bind::OWN_VALUES_BYTES_MOST + 16, 0],
    ] {
        let short = with_own(&mut scene, &mut kinds, row, values, [0; 8]);
        assert!(short[0].len() < plain[0].len(), "{values:?}");
        assert!(short[0].iter().all(|own| own.values.0 != buffer), "{values:?}");
    }

    // a texture named in slot 9 that holds no pixels yet: left out, the slot named
    let before = kinds.1 .0.refusals().count();
    let empty = scene.host.core.gpu.context.texture_alloc(
        Some(&mut scene.device),
        [4, 4, 1],
        texture_format::RGBA8,
        1,
    );
    assert_ne!(empty, 0);
    let mut textures = [0u32; 8];
    textures[5] = empty;
    let waiting = with_own(&mut scene, &mut kinds, row, [HANDLE, 0, 64, 0], textures);
    assert!(waiting[0].len() < plain[0].len());
    assert!(waiting[1].len() < plain[1].len());
    let refusals = *kinds.1 .0.refusals();
    assert!(refusals.count() > before);
    assert!(refusals.last().contains("texture slot 9"), "{}", refusals.last());

    // what it names is there: drawn again, in every pass
    let whole = with_own(&mut scene, &mut kinds, row, [HANDLE, 0, 64, 0], [0; 8]);
    for ((label, was), now) in PASSES.iter().zip(&plain).zip(&whole) {
        assert_eq!(now.len(), was.len(), "{label}");
        assert!(now.iter().any(|own| own.values == (buffer, 0, 64)), "{label}");
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
}
