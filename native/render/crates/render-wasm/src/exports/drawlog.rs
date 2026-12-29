//! The null device's draw log, for the host (ADR 0834; task F10, gap G8; seam T11 of
//! `docs/plans/2026-12-core-frame.md`): in the null build (the `null-device` feature, seam T15) the device records
//! every pass and draw (`render_null::DrawLog`), and TypeScript unit tests read it through this export, as
//! `diagnostics().draws` (`src/engine/render/core/DrawLog.ts`, F10), instead of NullEngine's.
//!
//! **The record** is layout revision 9's `DrawLogEntry` (80 bytes, the core's ids, not labels). What each field is
//! made of, from the null device's log:
//!
//! - `frame`: the core's frame number the pass was drawn in, read from the pass's timing tag
//!   (`render_core::passes::timing_frame`, against the frame now); a pass with no tag takes the frame of the pass
//!   before it (the frame now for the first). Every pass of the core frame is tagged.
//! - `pass_name`: the tag's name (`PASS_NAME_*`); a pass with no tag is named by its label's first part
//!   (`geometry` or `gbuffer`, `colour`, `tonemap`, `present`), else 0.
//! - `pipeline_key`: the key the pipeline manager made the draw's pipeline under (`Pipelines::key_of`, layout
//!   revision 9): the pass's range and its own local bits, so two variants of one pass log two keys. A pipeline the
//!   manager did not make falls back to the range of the pass that labelled it (the first part of the pipeline's
//!   label, a `render_core::pipeline::keys::Pass` name) with every local bit set ([`UNKNOWN_LOCAL`]): which pass's
//!   pipeline it was, not which of them; and 0 when no pass labelled it, or the pipeline is gone. The texture table's
//!   mip pipelines are such (made by `gpu/textures.rs` outside the manager, labelled `frame/mips/<format>`): their
//!   draws, one a level in render passes labelled `frame/mips/level` with no timing tag, log key 0 and pass name 0.
//! - `first`, `count`, `base_vertex`, `first_instance`, `instance_count`: the draw as recorded; `flags`: `INDEXED`,
//!   and `INDEX_U32` for 32-bit indices; `INDIRECT` for an indirect draw (layout revision 12), whose five numbers are
//!   then zeros and say nothing: its arguments are in a buffer the GPU reads; `VIEWPORT_SET` and `SCISSOR_SET` when
//!   the pass had set a viewport or a scissor before the draw.
//! - `viewport` (x, y, width, height in pixels from the top left, min and max depth) and `scissor` (x, y, width,
//!   height): those in force at the draw, as the null device recorded them (`render_null::DrawRecord`); zeros, with
//!   the flag clear, when the pass set none (the whole target).
//! - `pass_index`: the pass's place among the passes recorded in its frame, from 0, counting the passes that drew
//!   nothing.
//!
//! **Drained, so bounded by reading.** The export copies the records after those it copied last time, oldest first,
//! and once every pass the device recorded has been copied it hands the device's log back (`take_log`), so what the
//! device holds is what was drawn since the last read that copied everything. A host that wants the last frame reads
//! until a call answers fewer than `cap` records. Nothing is allocated here; a host that never reads lets the null
//! device's own log grow, as it does in the core's native tests (`render-null` keeps every pass it is given).
//!
//! In the default build there is no draw log, and the export answers 0.

use crate::with;

/// The local bits of a [`pipeline_key`] whose own value is not known: every bit of `keys::LOCAL_MASK`.
#[cfg_attr(not(feature = "null-device"), allow(dead_code))]
pub const UNKNOWN_LOCAL: u32 = render_core::pipeline::keys::LOCAL_MASK;

/// `draw_log(out_ptr, cap) -> u32` (A0; F10): copies the null device's draw records since the last call, oldest
/// first, into `cap` `DrawLogEntry` records at `out_ptr`, and returns how many it wrote: fewer than `cap` when it
/// copied every record there was. 0 without a core, without a device, without a null device (the default build),
/// for a null address or `cap` 0. Allocates nothing.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn draw_log(out_ptr: u32, cap: u32) -> u32 {
    if out_ptr == 0 || cap == 0 {
        return 0;
    }
    with(0, |instance| copy_out(instance, out_ptr, cap))
}

#[cfg(not(feature = "null-device"))]
fn copy_out(_instance: &mut crate::Instance, _out_ptr: u32, _cap: u32) -> u32 {
    0
}

#[cfg(feature = "null-device")]
fn copy_out(instance: &mut crate::Instance, out_ptr: u32, cap: u32) -> u32 {
    use render_abi::DrawLogEntry;
    let now = instance.core.frame.settings.frame;
    let Some(device) = instance.device.device_mut() else {
        return 0;
    };
    let len = cap.saturating_mul(DrawLogEntry::STRIDE);
    // SAFETY: the boundary's contract: `cap` records of room at `out_ptr`, which nothing else touches during the call.
    let out = unsafe { crate::bytes_mut(out_ptr, len) };
    let pipelines = &instance.core.pipeline.pipelines;
    CURSOR.with(|cursor| {
        let mut at = cursor.get();
        let written = null::copy(device, now, &mut at, out, |id| pipelines.key_of(id));
        cursor.set(at);
        written
    })
}

#[cfg(feature = "null-device")]
std::thread_local! {
    /// Where the last call stopped in the device's log.
    static CURSOR: core::cell::Cell<null::Cursor> = const { core::cell::Cell::new(null::Cursor::NEW) };
}

/// The key of a pipeline the manager did not make, from the label the null device keeps for it (see the file's header).
#[cfg(feature = "null-device")]
fn pipeline_key(label: &str) -> u32 {
    use render_core::pipeline::keys;
    let pass = label.split('/').next().unwrap_or("");
    keys::PASSES
        .iter()
        .find(|p| p.name() == pass)
        .and_then(|&p| keys::key(p, UNKNOWN_LOCAL))
        .unwrap_or(0)
}

/// The `PASS_NAME_*` of a pass with no timing tag, from its label's first part.
#[cfg(feature = "null-device")]
fn pass_name_of(label: &str) -> u32 {
    use render_abi::tables::pass_name;
    match label.split('/').next().unwrap_or("") {
        "geometry" | "gbuffer" => pass_name::GEOMETRY,
        "colour" => pass_name::COLOUR,
        "tonemap" => pass_name::TONEMAP,
        "present" => pass_name::PRESENT,
        _ => 0,
    }
}

#[cfg(feature = "null-device")]
mod null {
    use render_abi::tables::draw_log_flags;
    use render_abi::{DrawLogEntry, WireRecord};
    use render_core::passes::{timing_frame, timing_name};
    use render_device::{Device, IndexFormat, PipelineId};
    use render_null::NullDevice;

    /// Where a copy stopped: the device (its epoch), the pass and the draw within it to copy next, and the frame and
    /// place of the last pass met (so a pass after a drain continues its frame's count).
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) struct Cursor {
        pub(super) epoch: u32,
        pub(super) pass: usize,
        pub(super) draw: usize,
        /// The frame of the last pass met, and whether a pass was met at all.
        pub(super) frame: u32,
        pub(super) met: bool,
        /// The last pass met's place in its frame.
        pub(super) index: u16,
    }

    impl Cursor {
        pub(super) const NEW: Cursor = Cursor {
            epoch: 0,
            pass: 0,
            draw: 0,
            frame: 0,
            met: false,
            index: 0,
        };
    }

    /// Copies `device`'s records after `at` into `out` (whole records only), moves `at` past them, and hands the
    /// device's log back once every pass is copied. `now` is the core's frame number; `key_of` answers the key the
    /// pipeline manager made a pipeline under (`Pipelines::key_of`), `None` for one it did not make. Returns the
    /// records written.
    pub(super) fn copy(
        device: &mut NullDevice,
        now: u32,
        at: &mut Cursor,
        out: &mut [u8],
        key_of: impl Fn(PipelineId) -> Option<u32>,
    ) -> u32 {
        let stride = DrawLogEntry::STRIDE as usize;
        let cap = out.len() / stride;
        if at.epoch != device.epoch() {
            // another device: its log starts afresh
            *at = Cursor {
                epoch: device.epoch(),
                ..Cursor::NEW
            };
        }
        let mut written = 0usize;
        let passes = &device.log().passes;
        while at.pass < passes.len() {
            let pass = &passes[at.pass];
            let (frame, name) = match pass.timestamp {
                Some(tag) => (timing_frame(tag, now), timing_name(tag)),
                None => (
                    if at.met { at.frame } else { now },
                    super::pass_name_of(&pass.label),
                ),
            };
            // the pass's place in its frame: met when its first draw is copied or it is passed over
            let index = if !at.met || frame != at.frame {
                0
            } else if at.draw == 0 {
                at.index.saturating_add(1)
            } else {
                at.index
            };
            while at.draw < pass.draws.len() {
                if written == cap {
                    return written as u32;
                }
                let draw = &pass.draws[at.draw];
                let pipeline = key_of(draw.pipeline).unwrap_or_else(|| {
                    device
                        .pipeline(draw.pipeline)
                        .map_or(0, |record| super::pipeline_key(&record.label))
                });
                let mut flags = match draw.index_format {
                    Some(IndexFormat::Uint32) => {
                        draw_log_flags::INDEXED | draw_log_flags::INDEX_U32
                    }
                    Some(_) => draw_log_flags::INDEXED,
                    None => 0,
                };
                if draw.indirect.is_some() {
                    flags |= draw_log_flags::INDIRECT;
                }
                if draw.viewport.is_some() {
                    flags |= draw_log_flags::VIEWPORT_SET;
                }
                if draw.scissor.is_some() {
                    flags |= draw_log_flags::SCISSOR_SET;
                }
                let entry = DrawLogEntry {
                    frame,
                    pass_name: name,
                    pipeline_key: pipeline,
                    first: draw.first,
                    count: draw.count,
                    base_vertex: draw.base_vertex,
                    first_instance: draw.first_instance,
                    instance_count: draw.instance_count,
                    flags,
                    pass_index: index,
                    viewport: draw.viewport.unwrap_or_default(),
                    scissor: draw.scissor.unwrap_or_default(),
                };
                // a whole stride of room: cannot fail
                let _ = entry.encode_into(&mut out[written * stride..(written + 1) * stride]);
                written += 1;
                at.draw += 1;
                (at.frame, at.met, at.index) = (frame, true, index);
            }
            (at.frame, at.met, at.index) = (frame, true, index);
            at.pass += 1;
            at.draw = 0;
        }
        // every pass copied: what the device holds is no longer needed
        drop(device.take_log());
        at.pass = 0;
        written as u32
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use render_abi::tables::pass_name;
        use render_device::{buffer_usage, texture_usage, BufferDesc, ColorTarget};
        use render_device::{
            ColorAttachment, ColorLoad, CullMode, FrontFace, PassCommand, PipelineId,
            RenderPassDesc, RenderPipelineDesc, ShaderDesc, TextureDesc, TextureDimension,
            TextureFormat, TextureViewDesc, TextureViewId, Topology,
        };

        const STRIDE: usize = DrawLogEntry::STRIDE as usize;

        fn target(device: &mut NullDevice) -> TextureViewId {
            let texture = device
                .texture_create(&TextureDesc {
                    label: "frame/test/target",
                    width: 4,
                    height: 4,
                    depth_or_layers: 1,
                    mip_levels: 1,
                    samples: 1,
                    dimension: TextureDimension::D2,
                    format: TextureFormat::Rgba8Unorm,
                    usage: texture_usage::RENDER_ATTACHMENT,
                })
                .unwrap();
            device
                .texture_view_create(texture, &TextureViewDesc::layer("frame/test/target", 0))
                .unwrap()
        }

        fn pipeline(device: &mut NullDevice, label: &str) -> PipelineId {
            let shader = device
                .shader_create(&ShaderDesc {
                    label,
                    wgsl: "// a shader",
                })
                .unwrap();
            let targets = [ColorTarget {
                format: TextureFormat::Rgba8Unorm,
                blend: None,
                write_mask: 0xf,
            }];
            let pipeline = device
                .render_pipeline_request(&RenderPipelineDesc {
                    label,
                    shader,
                    vertex_entry: "vs",
                    fragment_entry: Some("fs"),
                    layouts: &[],
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &targets,
                    samples: 1,
                })
                .unwrap();
            device.poll();
            pipeline
        }

        /// One pass of `draws` (vertex count, instances) drawn with `pipeline` into `view`, tagged `tag`.
        fn pass(
            device: &mut NullDevice,
            label: &str,
            tag: Option<u32>,
            view: TextureViewId,
            pipeline: PipelineId,
            draws: &[(u32, u32)],
        ) {
            let mut commands = vec![PassCommand::SetPipeline(pipeline)];
            for &(count, instances) in draws {
                commands.push(PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: count,
                    first_instance: 2,
                    instance_count: instances,
                });
            }
            let encoder = device.encoder_begin(label).unwrap();
            let colour = [ColorAttachment {
                view,
                load: ColorLoad::Clear([0.0; 4]),
                store: true,
            }];
            device
                .render_pass(
                    encoder,
                    &RenderPassDesc {
                        label,
                        color: &colour,
                        depth: None,
                        timestamp: tag,
                    },
                    &commands,
                    &[],
                )
                .unwrap();
            device.submit(encoder).unwrap();
        }

        fn entries(out: &[u8], n: u32) -> Vec<DrawLogEntry> {
            (0..n as usize)
                .map(|i| DrawLogEntry::decode(&out[i * STRIDE..]).unwrap())
                .collect()
        }

        /// A manager that made none of the pipelines.
        fn unmanaged(_: PipelineId) -> Option<u32> {
            None
        }

        /// Records one untagged pass labelled `label` of `commands` into `view`.
        fn record(
            device: &mut NullDevice,
            label: &str,
            view: TextureViewId,
            commands: &[PassCommand],
        ) {
            let encoder = device.encoder_begin(label).unwrap();
            let colour = [ColorAttachment {
                view,
                load: ColorLoad::Clear([0.0; 4]),
                store: true,
            }];
            device
                .render_pass(
                    encoder,
                    &RenderPassDesc {
                        label,
                        color: &colour,
                        depth: None,
                        timestamp: None,
                    },
                    commands,
                    &[],
                )
                .unwrap();
            device.submit(encoder).unwrap();
        }

        const TRIANGLE: PassCommand = PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        };

        #[test]
        fn a_draw_carries_the_viewport_and_scissor_in_force_and_says_which_were_set() {
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let tonemap = pipeline(&mut device, "tonemap/agx/finish");
            record(
                &mut device,
                "tonemap/draw/finish",
                view,
                &[
                    PassCommand::SetPipeline(tonemap),
                    // before any viewport: the whole target
                    TRIANGLE,
                    PassCommand::SetViewport {
                        x: 2.0,
                        y: 0.0,
                        width: 2.0,
                        height: 4.0,
                        min_depth: 0.0,
                        max_depth: 1.0,
                    },
                    TRIANGLE,
                    PassCommand::SetScissor {
                        x: 2,
                        y: 1,
                        width: 2,
                        height: 3,
                    },
                    TRIANGLE,
                ],
            );
            let mut at = Cursor::NEW;
            let mut out = vec![0u8; 4 * STRIDE];
            let n = copy(&mut device, 1, &mut at, &mut out, unmanaged);
            let got: Vec<_> = entries(&out, n)
                .iter()
                .map(|e| (e.flags, e.viewport, e.scissor))
                .collect();
            let set = draw_log_flags::VIEWPORT_SET;
            let both = draw_log_flags::VIEWPORT_SET | draw_log_flags::SCISSOR_SET;
            let viewport = [2.0, 0.0, 2.0, 4.0, 0.0, 1.0];
            assert_eq!(
                got,
                vec![
                    (0, [0.0; 6], [0; 4]),
                    (set, viewport, [0; 4]),
                    (both, viewport, [2, 1, 2, 3]),
                ]
            );
        }

        /// A pass's pipelines as the manager asks for them: one key's, labelled by the geometry pass, drawn into an
        /// `rgba8unorm` target.
        struct Source;

        impl render_core::pipeline::PipelineSource for Source {
            fn module_key(&self, key: u32) -> u64 {
                u64::from(key)
            }
            fn module_text(&self, _key: u32, text: &mut String) -> bool {
                text.push_str("// a shader");
                true
            }
            fn label(&self, _key: u32) -> render_core::gpu::Label<'_> {
                render_core::gpu::Label::new("gbuffer", "all", "scene")
            }
            fn describe<R>(
                &self,
                _key: u32,
                shader: render_device::ShaderId,
                make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
            ) -> R {
                let targets = [ColorTarget {
                    format: TextureFormat::Rgba8Unorm,
                    blend: None,
                    write_mask: 0xf,
                }];
                make(&RenderPipelineDesc {
                    label: "",
                    shader,
                    vertex_entry: "vs",
                    fragment_entry: Some("fs"),
                    layouts: &[],
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &targets,
                    samples: 1,
                })
            }
        }

        fn clock() -> u64 {
            0
        }

        #[test]
        fn a_pipeline_the_manager_made_logs_its_own_key_and_any_other_its_pass_range_or_none() {
            use render_core::pipeline::{keys, Pipelines, NO_SLOT};
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let mut gpu = render_core::gpu::GpuContext::default();
            let mut frame = render_core::FrameContext::new(clock);
            let mut pipelines = Pipelines::default();
            assert_eq!(pipelines.reserve(), render_abi::Status::Ok);
            let key = keys::key(keys::Pass::Gbuffer, 0x2a).unwrap();
            let slot = pipelines.request(key, NO_SLOT);
            let mut made = PipelineId::NULL;
            for _ in 0..4 {
                pipelines.begin_frame(2);
                device.poll();
                pipelines
                    .service(&mut device, &mut gpu, &mut frame, &Source)
                    .unwrap();
                made = pipelines.resolve(slot);
            }
            assert!(!made.is_null(), "the manager's pipeline is ready");
            // made outside the manager: the texture table's mip pipelines are labelled so; and one a pass labelled
            let mips = pipeline(&mut device, "frame/mips/rgba8unorm");
            let tonemap = pipeline(&mut device, "tonemap/agx/finish");
            record(
                &mut device,
                "gbuffer/draw/scene",
                view,
                &[
                    PassCommand::SetPipeline(made),
                    TRIANGLE,
                    PassCommand::SetPipeline(mips),
                    TRIANGLE,
                    PassCommand::SetPipeline(tonemap),
                    TRIANGLE,
                ],
            );
            let mut at = Cursor::NEW;
            let mut out = vec![0u8; 4 * STRIDE];
            let n = copy(&mut device, 1, &mut at, &mut out, |id| pipelines.key_of(id));
            let got: Vec<_> = entries(&out, n).iter().map(|e| e.pipeline_key).collect();
            let range = keys::key(keys::Pass::Tonemap, super::super::UNKNOWN_LOCAL).unwrap();
            assert_eq!(got, vec![key, 0, range]);
        }

        fn tag(frame: u32, name: u32) -> Option<u32> {
            Some(render_core::passes::timing_tag(frame, name))
        }

        #[test]
        fn a_frames_draws_come_back_in_call_order_with_their_pass_and_pipeline() {
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let tonemap = pipeline(&mut device, "tonemap/agx/finish");
            let present = pipeline(&mut device, "present/canvas/bgra8unorm");
            pass(
                &mut device,
                "colour/clear/scene",
                tag(7, pass_name::COLOUR),
                view,
                tonemap,
                &[],
            );
            pass(
                &mut device,
                "tonemap/draw/finish",
                tag(7, pass_name::TONEMAP),
                view,
                tonemap,
                &[(3, 1), (3, 1)],
            );
            pass(
                &mut device,
                "present/canvas/surface",
                tag(7, pass_name::PRESENT),
                view,
                present,
                &[(3, 1)],
            );
            device.frame_end().unwrap();

            let mut at = Cursor::NEW;
            let mut out = vec![0u8; 8 * STRIDE];
            let n = copy(&mut device, 7, &mut at, &mut out, unmanaged);
            let got = entries(&out, n);
            let key = |pass: u32| (pass << 24) | super::super::UNKNOWN_LOCAL;
            assert_eq!(
                got.iter()
                    .map(|e| (
                        e.frame,
                        e.pass_name,
                        e.pipeline_key,
                        e.count,
                        e.first_instance,
                        e.instance_count,
                        e.pass_index
                    ))
                    .collect::<Vec<_>>(),
                vec![
                    (7, pass_name::TONEMAP, key(3), 3, 2, 1, 1),
                    (7, pass_name::TONEMAP, key(3), 3, 2, 1, 1),
                    (7, pass_name::PRESENT, key(4), 3, 2, 1, 2),
                ]
            );
            assert_eq!(got[0].flags, 0);
            // every pass copied: the device's log was handed back, and a second read has nothing
            assert!(device.log().passes.is_empty());
            assert_eq!(copy(&mut device, 7, &mut at, &mut out, unmanaged), 0);
        }

        #[test]
        fn a_read_with_little_room_goes_on_where_it_stopped_and_frames_restart_the_pass_count() {
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let tonemap = pipeline(&mut device, "tonemap/agx/finish");
            for frame in 1..=2 {
                pass(
                    &mut device,
                    "tonemap/draw/finish",
                    tag(frame, pass_name::TONEMAP),
                    view,
                    tonemap,
                    &[(3, 1), (3, 4)],
                );
                pass(
                    &mut device,
                    "present/canvas/surface",
                    None,
                    view,
                    tonemap,
                    &[(6, 1)],
                );
                device.frame_end().unwrap();
            }
            let mut at = Cursor::NEW;
            let mut out = vec![0u8; 2 * STRIDE];
            let mut got = Vec::new();
            loop {
                let n = copy(&mut device, 2, &mut at, &mut out, unmanaged);
                got.extend(entries(&out, n));
                if (n as usize) < 2 {
                    break;
                }
            }
            assert_eq!(
                got.iter()
                    .map(|e| (
                        e.frame,
                        e.pass_name,
                        e.count,
                        e.instance_count,
                        e.pass_index
                    ))
                    .collect::<Vec<_>>(),
                vec![
                    (1, pass_name::TONEMAP, 3, 1, 0),
                    (1, pass_name::TONEMAP, 3, 4, 0),
                    (1, pass_name::PRESENT, 6, 1, 1), // untagged: its frame is the pass before it's, its name its label's
                    (2, pass_name::TONEMAP, 3, 1, 0),
                    (2, pass_name::TONEMAP, 3, 4, 0),
                    (2, pass_name::PRESENT, 6, 1, 1),
                ]
            );
            assert!(device.log().passes.is_empty());
        }

        #[test]
        fn an_indirect_draw_is_flagged_and_its_counts_are_zeros() {
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let colour = pipeline(&mut device, "colour/clusters/scene");
            let mut buffer = |label, usage| {
                device
                    .buffer_create(&BufferDesc {
                        label,
                        size: 256,
                        usage,
                    })
                    .unwrap()
            };
            let indices = buffer("mesh/indices", buffer_usage::INDEX);
            let arguments = buffer("mesh/arguments", buffer_usage::INDIRECT);
            record(
                &mut device,
                "colour/draw/scene",
                view,
                &[
                    PassCommand::SetPipeline(colour),
                    TRIANGLE,
                    PassCommand::DrawIndirect {
                        buffer: arguments,
                        offset: 16,
                    },
                    PassCommand::SetIndexBuffer {
                        buffer: indices,
                        format: IndexFormat::Uint32,
                        offset: 0,
                        size: 0,
                    },
                    PassCommand::DrawIndexedIndirect {
                        buffer: arguments,
                        offset: 32,
                    },
                    PassCommand::DrawIndexed {
                        first_index: 0,
                        index_count: 6,
                        base_vertex: 0,
                        first_instance: 0,
                        instance_count: 1,
                    },
                ],
            );
            let mut at = Cursor::NEW;
            let mut out = vec![0u8; 5 * STRIDE];
            let n = copy(&mut device, 1, &mut at, &mut out, unmanaged);
            let got: Vec<_> = entries(&out, n)
                .iter()
                .map(|e| (e.flags, e.count, e.instance_count))
                .collect();
            let indexed = draw_log_flags::INDEXED | draw_log_flags::INDEX_U32;
            assert_eq!(
                got,
                vec![
                    (0, 3, 1),
                    (draw_log_flags::INDIRECT, 0, 0),
                    (draw_log_flags::INDIRECT | indexed, 0, 0),
                    (indexed, 6, 1),
                ]
            );
        }

        #[test]
        fn an_indexed_draw_is_flagged_and_a_pipeline_no_pass_labelled_has_no_key() {
            let mut device = NullDevice::new();
            let view = target(&mut device);
            let other = pipeline(&mut device, "frame/test/other");
            let indices = device
                .buffer_create(&BufferDesc {
                    label: "mesh/indices",
                    size: 42 * 4,
                    usage: buffer_usage::INDEX,
                })
                .unwrap();
            let encoder = device.encoder_begin("geometry").unwrap();
            let colour = [ColorAttachment {
                view,
                load: ColorLoad::Clear([0.0; 4]),
                store: true,
            }];
            device
                .render_pass(
                    encoder,
                    &RenderPassDesc {
                        label: "geometry/draw/main",
                        color: &colour,
                        depth: None,
                        timestamp: None,
                    },
                    &[
                        PassCommand::SetPipeline(other),
                        PassCommand::SetIndexBuffer {
                            buffer: indices,
                            format: IndexFormat::Uint32,
                            offset: 0,
                            size: 0,
                        },
                        PassCommand::DrawIndexed {
                            first_index: 6,
                            index_count: 36,
                            base_vertex: -2,
                            first_instance: 0,
                            instance_count: 3,
                        },
                    ],
                    &[],
                )
                .unwrap();
            let mut at = Cursor::NEW;
            let mut out = vec![0u8; STRIDE];
            assert_eq!(copy(&mut device, 9, &mut at, &mut out, unmanaged), 1);
            let e = DrawLogEntry::decode(&out).unwrap();
            assert_eq!(
                (
                    e.frame,
                    e.pass_name,
                    e.pipeline_key,
                    e.first,
                    e.count,
                    e.base_vertex,
                    e.flags
                ),
                (
                    9,
                    pass_name::GEOMETRY,
                    0,
                    6,
                    36,
                    -2,
                    draw_log_flags::INDEXED | draw_log_flags::INDEX_U32
                )
            );
        }
    }
}
