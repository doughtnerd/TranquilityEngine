//! The geometry pass binds a material's textures (C7b × C15's texture half, `render-core/src/passes/gbuffer.rs`), on
//! the null device through the interface `render-wasm` uses, over `gbuffer_host`'s World-less scene, with textures made
//! through the texture table's own interface (`GpuContext::texture_alloc`, `texture_write`, `texture_free`, the
//! exports' bodies): a material row's group binds its texture's view and the sampler its bits name, and its draw asks
//! for the textured variant; before the texture is whole the row binds the fallback and draws the untextured variant,
//! and the frame it is whole it binds it with no draw skipped; a texture freed and its slot reused (a new generation)
//! is bound again, and a steady frame keeps its group. A cutout reads its alpha from its base texture: until that is
//! whole its draw is skipped and counted (never a solid card with the white fallback), then drawn textured; an opaque
//! surface draws with the fallback meanwhile.
//!
//! What was bound is read from the null device's records (`DrawRecord::bind_groups`, `NullDevice::bind_group`); which
//! variant a draw asked for from its pipeline's key (`Pipelines::key_of`) and the template's variant bits.

mod gbuffer_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched, PASS_LABEL};
use render_abi::tables::{material_sampler, material_surface};
use render_abi::Status;
use render_core::gpu::texture_format;
use render_core::pipeline::keys;
use render_device::{BindGroupId, BindingResource};
use render_null::DrawRecord;
use render_shader::geometry::{bind, GeometryVariant};

/// The base colour texture's sampler bits: clamped along u, read at the nearest texel.
const BASE_SAMPLER: u16 = (material_sampler::CLAMP_U | material_sampler::NEAREST) as u16;

/// A host over one whole-canvas view in its first frame (begun, not planned) with one opaque cube drawn, and the
/// cube's material.
fn scene(device: &mut Watched) -> (Host, u32) {
    let mut host = Host::new();
    host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    host.material_sampler(material, BASE_SAMPLER);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    (host, material)
}

/// Ends the first frame and runs two more, as `gbuffer_pass.rs` settles: the layouts, then the keys, then the draws.
fn settle(host: &mut Host, device: &mut Watched) {
    host.plan();
    host.execute(device);
    for _ in 0..2 {
        host.frame(device);
    }
    device.inner.take_log();
}

/// A colour texture of 4 × 4 with `mips` levels, allocated in the table.
fn texture(host: &mut Host, device: &mut Watched, mips: u32) -> u32 {
    let handle = host.core.gpu.context.texture_alloc(
        Some(device),
        [4, 4, 1],
        texture_format::RGBA8_SRGB,
        mips,
    );
    assert_ne!(handle, 0, "allocated");
    handle
}

/// Writes level `mip` of 4 × 4 texture `handle`.
fn write(host: &mut Host, device: &mut Watched, handle: u32, mip: u32) {
    let side = 4usize >> mip;
    let bytes = vec![200u8; side * side * 4];
    assert_eq!(
        host.core
            .gpu
            .context
            .texture_write(device, handle, mip, &bytes),
        Status::Ok
    );
}

/// One frame; the geometry pass's draws in it, from the null device's log.
fn frame(host: &mut Host, device: &mut Watched) -> Vec<DrawRecord> {
    host.frame(device);
    device
        .inner
        .take_log()
        .passes
        .into_iter()
        .filter(|pass| pass.label == PASS_LABEL)
        .flat_map(|pass| pass.draws)
        .collect()
}

/// Whether `group` binds anything at `binding`.
fn binds(device: &Watched, group: BindGroupId, binding: u32) -> bool {
    let entries = device.inner.bind_group(group).expect("a live group");
    entries.iter().any(|entry| entry.binding == binding)
}

/// What `group` binds at `binding`.
fn bound(device: &Watched, group: BindGroupId, binding: u32) -> BindingResource {
    device
        .inner
        .bind_group(group)
        .expect("a live group")
        .iter()
        .find(|entry| entry.binding == binding)
        .expect("the binding")
        .resource
}

/// The variant a draw's pipeline was made for: its key's variant bits, through the manager.
fn variant(host: &Host, draw: &DrawRecord) -> GeometryVariant {
    let key = host
        .core
        .pipeline
        .pipelines
        .key_of(draw.pipeline)
        .expect("a pipeline the manager made");
    GeometryVariant::new((keys::local(key) & 0x3ff) as u16)
}

/// What the table binds for texture `which` of a row holding `handle` with the scene's sampler bits.
fn binding(
    host: &mut Host,
    device: &mut Watched,
    which: u32,
    handle: u32,
) -> render_core::gpu::MaterialBinding {
    host.core
        .gpu
        .context
        .material_binding(device, which, handle, u32::from(BASE_SAMPLER))
        .expect("bound")
}

#[test]
fn a_material_with_a_base_texture_binds_its_view_and_sampler_and_asks_for_the_textured_variant() {
    let mut device = Watched::new();
    let (mut host, material) = scene(&mut device);
    let base = texture(&mut host, &mut device, 1);
    write(&mut host, &mut device, base, 0);
    host.material_texture(material, 0, base);
    settle(&mut host, &mut device);

    let draws = frame(&mut host, &mut device);
    assert_eq!(draws.len(), 1, "{draws:?}");
    let group = draws[0].bind_groups[bind::GROUP_MATERIAL as usize];
    let own = binding(&mut host, &mut device, 0, base);
    assert!(own.textured, "the texture is whole");
    assert_eq!(
        bound(&device, group, bind::BASE_COLOUR_TEXTURE),
        BindingResource::TextureView(own.view)
    );
    assert_eq!(
        bound(&device, group, bind::BASE_COLOUR_SAMPLER),
        BindingResource::Sampler(own.sampler)
    );
    // the sampler its bits name: clamped along u, nearest, no mips
    let sampler = binding(&mut host, &mut device, 0, 0).sampler;
    assert_eq!(sampler, own.sampler, "one sampler a combination of bits");
    // the textures it does not name are not in its group: the material's block and the one map's two bindings are all
    for absent in [bind::NORMAL_TEXTURE, bind::METAL_ROUGHNESS_TEXTURE, bind::EMISSIVE_TEXTURE] {
        assert!(!binds(&device, group, absent), "binding {absent}");
    }
    assert_eq!(device.inner.bind_group(group).unwrap().len(), 3);
    let drawn = variant(&host, &draws[0]);
    assert!(drawn.has(GeometryVariant::BASE_COLOUR_MAP), "{drawn:?}");
    assert!(!drawn.has(GeometryVariant::NORMAL_MAP), "{drawn:?}");
}

#[test]
fn a_texture_not_whole_is_not_bound_and_switches_the_frame_it_is_whole_with_no_draw_skipped(
) {
    let mut device = Watched::new();
    let (mut host, material) = scene(&mut device);
    // two levels the host sends: whole only once both are written
    let base = texture(&mut host, &mut device, 2);
    write(&mut host, &mut device, base, 0);
    host.material_texture(material, 0, base);
    settle(&mut host, &mut device);

    let draws = frame(&mut host, &mut device);
    assert_eq!(draws.len(), 1);
    let group = draws[0].bind_groups[bind::GROUP_MATERIAL as usize];
    let white = binding(&mut host, &mut device, 0, base);
    assert!(!white.textured, "not whole yet");
    assert!(!binds(&device, group, bind::BASE_COLOUR_TEXTURE), "drawn untextured, with no texture bound");
    assert!(!variant(&host, &draws[0]).has(GeometryVariant::BASE_COLOUR_MAP));

    write(&mut host, &mut device, base, 1);
    let own = binding(&mut host, &mut device, 0, base);
    assert!(own.textured, "whole");
    let mut seen = Vec::new();
    for _ in 0..4 {
        host.begin();
        host.plan();
        // the plan publishes the frame before's count
        let skipped = host.core.frame.pipeline.skipped_draws;
        host.execute(&mut device);
        let draws: Vec<_> = device
            .inner
            .take_log()
            .passes
            .into_iter()
            .filter(|pass| pass.label == PASS_LABEL)
            .flat_map(|pass| pass.draws)
            .collect();
        assert_eq!(draws.len(), 1, "drawn every frame");
        let group = draws[0].bind_groups[bind::GROUP_MATERIAL as usize];
        seen.push((
            binds(&device, group, bind::BASE_COLOUR_TEXTURE)
                && bound(&device, group, bind::BASE_COLOUR_TEXTURE) == BindingResource::TextureView(own.view),
            variant(&host, &draws[0]).has(GeometryVariant::BASE_COLOUR_MAP),
            skipped,
        ));
    }
    // its variant is asked for the first frame it is whole, with the untextured one drawing in its place until its
    // pipeline is ready: each binds what its own key declares, so the texture is bound exactly where it is read;
    // nothing is skipped
    assert_eq!(seen[0], (false, false, 0), "{seen:?}");
    assert!(
        seen.iter()
            .all(|&(texture, read, skipped)| texture == read && skipped == 0),
        "{seen:?}"
    );
    assert_eq!(seen[3], (true, true, 0), "{seen:?}");
}

#[test]
fn a_texture_freed_and_its_slot_reused_is_bound_again_and_a_steady_frame_keeps_its_group() {
    let mut device = Watched::new();
    let (mut host, material) = scene(&mut device);
    let first = texture(&mut host, &mut device, 1);
    write(&mut host, &mut device, first, 0);
    host.material_texture(material, 0, first);
    settle(&mut host, &mut device);
    let before = frame(&mut host, &mut device)[0].bind_groups[bind::GROUP_MATERIAL as usize];
    let first_view = binding(&mut host, &mut device, 0, first).view;
    assert_eq!(
        frame(&mut host, &mut device)[0].bind_groups[bind::GROUP_MATERIAL as usize],
        before,
        "a steady frame binds the group it made"
    );

    // freed, and its slot given to another texture with the next generation
    assert_eq!(
        host.core.gpu.context.texture_free(Some(&mut device), first),
        Status::Ok
    );
    let second = texture(&mut host, &mut device, 1);
    assert_ne!(second, first);
    assert_eq!(second & 0xffff, first & 0xffff, "the same slot");
    write(&mut host, &mut device, second, 0);
    host.material_texture(material, 0, second);
    let after = frame(&mut host, &mut device)[0].bind_groups[bind::GROUP_MATERIAL as usize];
    let own = binding(&mut host, &mut device, 0, second);
    assert!(own.textured);
    assert_ne!(own.view, first_view);
    assert_ne!(after, before, "a new group");
    assert_eq!(
        bound(&device, after, bind::BASE_COLOUR_TEXTURE),
        BindingResource::TextureView(own.view)
    );
}

/// One frame: its geometry draws, and the draws the frame before skipped (the plan publishes them).
fn frame_counted(host: &mut Host, device: &mut Watched) -> (Vec<DrawRecord>, u32) {
    host.begin();
    host.plan();
    let skipped = host.core.frame.pipeline.skipped_draws;
    host.execute(device);
    let draws = device
        .inner
        .take_log()
        .passes
        .into_iter()
        .filter(|pass| pass.label == PASS_LABEL)
        .flat_map(|pass| pass.draws)
        .collect();
    (draws, skipped)
}

#[test]
fn a_cutout_whose_base_texture_is_not_whole_draws_nothing_and_is_counted_then_draws_textured() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
    host.begin();
    let mesh = host.cube(&mut device);
    let material = host.material(material_surface::CUTOUT, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    // two levels the host sends: whole only once both are written
    let base = texture(&mut host, &mut device, 2);
    write(&mut host, &mut device, base, 0);
    host.material_texture(material, 0, base);
    settle(&mut host, &mut device);

    // not whole: the white fallback would make its alpha 1 (a solid card): not drawn, one skipped a frame
    for _ in 0..2 {
        let (draws, _) = frame_counted(&mut host, &mut device);
        assert!(draws.is_empty(), "{draws:?}");
    }
    let (draws, skipped) = frame_counted(&mut host, &mut device);
    assert!(draws.is_empty());
    // counted by each scene pass: the colour pass draws the same plan and skips the cutout by the same rule (F5)
    assert_eq!(skipped, 2, "the frame before's cutout, counted by both passes");

    // whole: drawn with the textured cutout variant from the first frame (its pipeline was asked for meanwhile)
    write(&mut host, &mut device, base, 1);
    for _ in 0..3 {
        let (draws, _) = frame_counted(&mut host, &mut device);
        assert_eq!(draws.len(), 1, "drawn");
        let drawn = variant(&host, &draws[0]);
        assert!(
            drawn.has(GeometryVariant::CUTOUT | GeometryVariant::BASE_COLOUR_MAP),
            "{drawn:?}"
        );
    }
    let (_, skipped) = frame_counted(&mut host, &mut device);
    assert_eq!(skipped, 0);
}

#[test]
fn an_opaque_surface_whose_base_texture_is_not_whole_still_draws_with_the_fallback() {
    let mut device = Watched::new();
    let (mut host, material) = scene(&mut device);
    let base = texture(&mut host, &mut device, 2);
    write(&mut host, &mut device, base, 0);
    host.material_texture(material, 0, base);
    settle(&mut host, &mut device);
    let (draws, _) = frame_counted(&mut host, &mut device);
    assert_eq!(draws.len(), 1);
    assert!(!variant(&host, &draws[0]).has(GeometryVariant::BASE_COLOUR_MAP));
    let (_, skipped) = frame_counted(&mut host, &mut device);
    assert_eq!(skipped, 0);
}
