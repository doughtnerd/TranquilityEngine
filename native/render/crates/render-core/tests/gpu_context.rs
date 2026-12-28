//! The GPU context (task C3) through its own interface over the recording device: every object it makes has a
//! three-part label (ruling R24), the pools hand a freed object to the next asker of the same description and label
//! and never hand out a live one, the bind-group cache answers the same group for the same entries and a new one
//! when an entry's generation changes, and a new device's attach drops the old ids.
//!
//! What was made is read from the null device's own log (`DrawLog::made`, task C12): every object it made, with its
//! kind and label.

use render_core::gpu::{self, BindEntry, GpuContext, GpuState, Label, TextureSpec};
use render_core::{Capacities, FrameContext};
use render_device::{
    buffer_usage, shader_stage, texture_usage, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, BufferId, Device, TextureDimension,
    TextureFormat, TextureSampleType, TextureViewDimension,
};
use render_null::{MadeKind, NullDevice};

fn clock() -> u64 {
    0
}

/// The stage as `frame_begin` and `plan` drive it.
struct Stage {
    state: GpuState,
    frame: FrameContext,
    /// Objects the context reported made, over every frame.
    made: u32,
}

impl Stage {
    fn new() -> Self {
        let mut state = GpuState::default();
        assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
        let mut stage = Stage {
            state,
            frame: FrameContext::new(clock),
            made: 0,
        };
        stage.next();
        stage
    }

    fn cx(&mut self) -> &mut GpuContext {
        &mut self.state.context
    }

    /// `plan`'s call: the next frame.
    fn next(&mut self) -> gpu::GpuOut {
        gpu::run(&mut self.state, &mut self.frame);
        self.made += self.frame.gpu.made;
        self.frame.gpu
    }
}

const COPY_VERTEX: u32 = buffer_usage::VERTEX | buffer_usage::COPY_DST;
const COPY_UNIFORM: u32 = buffer_usage::UNIFORM | buffer_usage::COPY_DST;

fn label(asset: &str) -> Label<'_> {
    Label::new("test", "pool", asset)
}

fn spec(width: u32, layers: u32) -> TextureSpec {
    TextureSpec {
        width,
        height: width,
        depth_or_layers: layers,
        format: TextureFormat::Rgba16Float,
        usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
        ..TextureSpec::default()
    }
}

/// A label of the scheme: three parts, none empty, the first two with no `/`.
fn well_formed(label: &str) -> bool {
    let mut parts = label.splitn(3, '/');
    let (pass, feature, asset) = (parts.next(), parts.next(), parts.next());
    matches!((pass, feature, asset), (Some(p), Some(f), Some(a)) if !p.is_empty() && !f.is_empty() && !a.is_empty())
}

/// A uniform buffer at 0, and with a `texture` a texture of that dimension at 1.
fn layout(device: &mut NullDevice, texture: Option<TextureViewDimension>) -> BindGroupLayoutId {
    let entries = [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: shader_stage::VERTEX,
            ty: BindingType::UniformBuffer {
                dynamic_offset: false,
                min_size: 0,
            },
        },
        BindGroupLayoutEntry {
            binding: 1,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Texture {
                sample: TextureSampleType::Float { filterable: true },
                dimension: texture.unwrap_or(TextureViewDimension::D2),
                multisampled: false,
            },
        },
    ];
    device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/layout",
            entries: &entries[..1 + usize::from(texture.is_some())],
        })
        .unwrap()
}

fn buffer_entry(binding: u32, buffer: &gpu::PooledBuffer) -> BindEntry {
    BindEntry {
        binding,
        resource: BindingResource::Buffer {
            buffer: buffer.id,
            offset: 0,
            size: 0,
        },
        generation: buffer.generation,
    }
}

fn view_entry(binding: u32, texture: &gpu::PooledTexture) -> BindEntry {
    BindEntry {
        binding,
        resource: BindingResource::TextureView(texture.view),
        generation: texture.generation,
    }
}

#[test]
fn every_object_the_context_makes_has_a_three_part_label() {
    let mut device = NullDevice::new();
    // the layouts of the textures below, in their order: 2D and arrays in turn, the last 3D
    let [flat, array, volume] = [
        TextureViewDimension::D2,
        TextureViewDimension::D2Array,
        TextureViewDimension::D3,
    ]
    .map(|dimension| layout(&mut device, Some(dimension)));
    let group_layouts = [flat, array, flat, array, flat, volume];
    device.take_log();
    let mut stage = Stage::new();

    // Every path that makes something: new buffers and textures (2D, array, 3D), an eviction when the room is
    // full, groups, a group made again for a new generation, a collect, and a second device's attach.
    for frame in 0..4u32 {
        let mut buffers = Vec::new();
        let mut textures = Vec::new();
        for i in 0..(gpu::BUFFER_SLOTS as u32 + 3) {
            let size = 256 * u64::from(1 + (i + frame) % 5);
            buffers.push(
                stage
                    .cx()
                    .buffer(&mut device, label("instances"), size, COPY_UNIFORM)
                    .unwrap(),
            );
        }
        for i in 0..6u32 {
            let mut s = spec(64 << (i % 3), 1 + i % 2);
            if i == 5 {
                s.dimension = TextureDimension::D3;
                s.depth_or_layers = 4;
            }
            textures.push(
                stage
                    .cx()
                    .texture(
                        &mut device,
                        Label::new("cascades", "shadow", "atlas/layer"),
                        &s,
                    )
                    .unwrap(),
            );
        }
        for (i, (b, t)) in buffers.iter().zip(&textures).enumerate() {
            stage
                .cx()
                .bind_group(
                    &mut device,
                    Label::new("geometry", "draw", "main"),
                    group_layouts[i],
                    &[buffer_entry(0, b), view_entry(1, t)],
                )
                .unwrap();
        }
        for b in buffers {
            assert!(stage.cx().buffer_release(b));
        }
        for t in textures {
            assert!(stage.cx().texture_release(t));
        }
        stage.cx().collect(&mut device, 1);
        stage.next();
    }
    let mut second = NullDevice::new();
    let b = stage
        .cx()
        .buffer(&mut second, label("after-loss"), 64, COPY_VERTEX)
        .unwrap();
    assert!(!b.id.is_null());
    stage.next();

    let made: Vec<_> = device.log().made.iter().chain(&second.log().made).collect();
    for kind in [
        MadeKind::Buffer,
        MadeKind::Texture,
        MadeKind::View,
        MadeKind::BindGroup,
    ] {
        assert!(made.iter().any(|m| m.kind == kind), "no {kind:?} made");
    }
    for m in &made {
        assert!(
            well_formed(&m.label),
            "a {:?} labelled {:?}",
            m.kind,
            m.label
        );
    }
    // and nothing was made that the context did not count
    assert_eq!(made.len() as u32, stage.made);
}

#[test]
fn a_label_that_is_not_three_parts_makes_nothing() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let long = "x".repeat(gpu::LABEL_BYTES);
    for bad in [
        Label::new("", "pool", "a"),
        Label::new("test", "", "a"),
        Label::new("test", "pool", ""),
        Label::new("te/st", "pool", "a"),
        Label::new("test", "po/ol", "a"),
        Label::new("test", "pool", &long),
    ] {
        assert!(stage
            .cx()
            .buffer(&mut device, bad, 64, COPY_VERTEX)
            .is_err());
        assert!(stage.cx().texture(&mut device, bad, &spec(8, 1)).is_err());
    }
    assert!(device.log().made.is_empty());
    assert_eq!(stage.next().made, 0);
    // an asset's path may hold `/`
    let ok = stage
        .cx()
        .buffer(
            &mut device,
            Label::new("test", "pool", "meshes/rock.glb"),
            64,
            COPY_VERTEX,
        )
        .unwrap();
    assert!(!ok.id.is_null());
    let made: Vec<_> = device
        .log()
        .made
        .iter()
        .map(|m| (m.kind, m.label.as_str()))
        .collect();
    assert_eq!(made, [(MadeKind::Buffer, "test/pool/meshes/rock.glb")]);
}

#[test]
fn a_freed_buffer_goes_to_the_next_frame_s_asker_of_the_same_description_and_label() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let a = stage
        .cx()
        .buffer(&mut device, label("a"), 1024, COPY_VERTEX)
        .unwrap();
    assert!(stage.cx().buffer_release(a));
    // not in the frame it was freed in: a pass recorded this frame may still read it
    let same_frame = stage
        .cx()
        .buffer(&mut device, label("a"), 1024, COPY_VERTEX)
        .unwrap();
    assert_ne!(same_frame.id, a.id);
    assert!(stage.cx().buffer_release(same_frame));
    stage.next();

    let made = device.log().made.len();
    // another size, usage or label is another buffer
    let bigger = stage
        .cx()
        .buffer(&mut device, label("a"), 2048, COPY_VERTEX)
        .unwrap();
    let other_use = stage
        .cx()
        .buffer(&mut device, label("a"), 1024, buffer_usage::UNIFORM)
        .unwrap();
    let other_name = stage
        .cx()
        .buffer(&mut device, label("b"), 1024, COPY_VERTEX)
        .unwrap();
    assert_eq!(device.log().made.len(), made + 3);
    for b in [bigger, other_use, other_name] {
        assert!(b.id != a.id && b.id != same_frame.id);
    }
    // the same is the one freed, with no new buffer
    let again = stage
        .cx()
        .buffer(&mut device, label("a"), 1024, COPY_VERTEX)
        .unwrap();
    let again2 = stage
        .cx()
        .buffer(&mut device, label("a"), 1024, COPY_VERTEX)
        .unwrap();
    assert_eq!(device.log().made.len(), made + 3);
    let mut reused = [again.id, again2.id];
    reused.sort_by_key(|id| id.0);
    let mut freed = [a.id, same_frame.id];
    freed.sort_by_key(|id| id.0);
    assert_eq!(reused, freed);
    // the same buffer keeps its generation
    let original = if again.id == a.id { again } else { again2 };
    assert_eq!(original.generation, a.generation);
}

#[test]
fn a_freed_texture_goes_to_the_next_frame_s_asker_of_the_same_spec_and_label() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let a = stage
        .cx()
        .texture(&mut device, label("rt"), &spec(256, 4))
        .unwrap();
    assert!(device.view(a.view).is_some_and(|v| v.texture == a.texture));
    assert!(stage.cx().texture_release(a));
    stage.next();
    let made = device.log().made.len();
    let other = stage
        .cx()
        .texture(&mut device, label("rt"), &spec(512, 4))
        .unwrap();
    assert_eq!(device.log().made.len(), made + 2, "a texture and its view");
    let again = stage
        .cx()
        .texture(&mut device, label("rt"), &spec(256, 4))
        .unwrap();
    assert_eq!(device.log().made.len(), made + 2);
    assert_eq!((again.texture, again.view), (a.texture, a.view));
    assert_ne!(other.texture, a.texture);
}

#[test]
fn a_full_room_gives_up_the_free_buffer_freed_longest_ago_rather_than_grow() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let slots = gpu::BUFFER_SLOTS as u64;
    let old: Vec<_> = (1..=slots)
        .map(|i| {
            stage
                .cx()
                .buffer(&mut device, label("old"), 16 * i, COPY_VERTEX)
                .unwrap()
        })
        .collect();
    // the oldest first: freed a frame before the rest
    assert!(stage.cx().buffer_release(old[0]));
    stage.next();
    for b in &old[1..] {
        assert!(stage.cx().buffer_release(*b));
    }
    stage.next();
    let first_new = stage
        .cx()
        .buffer(&mut device, label("new"), 8, COPY_VERTEX)
        .unwrap();
    assert!(
        !device.buffer_alive(old[0].id),
        "the one freed longest ago gave way"
    );
    assert_eq!(first_new.slot, old[0].slot);
    for i in 2..=slots {
        stage
            .cx()
            .buffer(&mut device, label("new"), 8 * i + 1, COPY_VERTEX)
            .unwrap();
    }
    assert!(old.iter().all(|b| !device.buffer_alive(b.id)));
    assert_eq!(stage.next().buffers_live, gpu::BUFFER_SLOTS as u32);
    for m in &device.log().made {
        assert!(
            well_formed(&m.label),
            "a {:?} labelled {:?}",
            m.kind,
            m.label
        );
    }
}

#[test]
fn a_handle_given_back_releases_nothing_a_second_time() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let a = stage
        .cx()
        .buffer(&mut device, label("a"), 64, COPY_VERTEX)
        .unwrap();
    assert!(stage.cx().buffer_release(a));
    assert!(!stage.cx().buffer_release(a));
    stage.next();
    let b = stage
        .cx()
        .buffer(&mut device, label("a"), 64, COPY_VERTEX)
        .unwrap();
    assert_eq!(b.id, a.id);
    // the first holder's old handle does not take it from the second
    assert!(!stage.cx().buffer_release(a));
    stage.next();
    let c = stage
        .cx()
        .buffer(&mut device, label("a"), 64, COPY_VERTEX)
        .unwrap();
    assert_ne!(c.id, b.id, "b is still live");
    assert_eq!(stage.next().buffers_live, 2);
}

/// A small generator for the property test; seeds vary the run.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % u64::from(n)) as u32
    }
}

#[test]
fn the_pool_never_hands_out_a_live_buffer_and_reuses_what_it_can_over_seeds() {
    for seed in [1u64, 7, 42, 1234, 0x9e37_79b9_7f4a_7c15] {
        let mut rng = Rng(seed);
        let mut device = NullDevice::new();
        let mut stage = Stage::new();
        let names = ["a", "b", "c"];
        // (handle, key) live; (id, key, frame freed) free
        let mut live: Vec<(gpu::PooledBuffer, (u64, u32))> = Vec::new();
        let mut free: Vec<(BufferId, (u64, u32), u32)> = Vec::new();
        let mut frame = 0u32;
        for _ in 0..2000 {
            match rng.below(10) {
                0 => {
                    stage.next();
                    frame += 1;
                    stage.cx().collect(&mut device, 1_000_000);
                }
                1..=5 => {
                    let key = (64 * u64::from(1 + rng.below(3)), rng.below(3));
                    let made = device.log().made.len();
                    let b = stage
                        .cx()
                        .buffer(
                            &mut device,
                            label(names[key.1 as usize]),
                            key.0,
                            COPY_VERTEX,
                        )
                        .unwrap();
                    assert!(
                        live.iter().all(|(held, _)| held.id != b.id),
                        "seed {seed}: a live buffer handed out again"
                    );
                    let reusable = free.iter().position(|&(_, k, f)| k == key && f != frame);
                    match free.iter().position(|&(id, _, _)| id == b.id) {
                        Some(at) => {
                            let (_, k, f) = free.swap_remove(at);
                            assert_eq!(k, key, "seed {seed}: reused under another key");
                            assert_ne!(f, frame, "seed {seed}: reused in the frame it was freed");
                            assert_eq!(device.log().made.len(), made);
                        }
                        None => {
                            assert!(
                                reusable.is_none(),
                                "seed {seed}: made one where one was free"
                            );
                            assert_eq!(device.log().made.len(), made + 1);
                            // with no empty slot, the free buffer freed longest ago made room
                            free.retain(|&(id, _, _)| device.buffer_alive(id));
                        }
                    }
                    live.push((b, key));
                }
                _ => {
                    if !live.is_empty() {
                        let (b, key) = live.swap_remove(rng.below(live.len() as u32) as usize);
                        assert!(stage.cx().buffer_release(b));
                        free.push((b.id, key, frame));
                    }
                }
            }
            for (held, _) in &live {
                assert!(device.buffer_alive(held.id), "seed {seed}");
            }
        }
    }
}

#[test]
fn the_cache_answers_the_same_group_until_an_entry_s_generation_changes() {
    let mut device = NullDevice::new();
    let group_layout = layout(&mut device, Some(TextureViewDimension::D2));
    let mut stage = Stage::new();
    let b = stage
        .cx()
        .buffer(&mut device, label("u"), 256, buffer_usage::UNIFORM)
        .unwrap();
    let t = stage
        .cx()
        .texture(&mut device, label("t"), &spec(16, 1))
        .unwrap();
    let entries = [buffer_entry(0, &b), view_entry(1, &t)];
    let bind = Label::new("test", "bind", "main");
    let first = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &entries)
        .unwrap();
    let made = device.log().made.len();
    let second = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &entries)
        .unwrap();
    assert_eq!(first, second);
    assert_eq!(device.log().made.len(), made, "a hit makes nothing");

    // the same ids, another generation: a new group
    let mut stepped = entries;
    stepped[0].generation += 1;
    let third = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &stepped)
        .unwrap();
    assert_ne!(third, first);
    assert_eq!(device.log().made.len(), made + 1);

    // another layout or binding: another group
    let other_layout = layout(&mut device, Some(TextureViewDimension::D2));
    let fourth = stage
        .cx()
        .bind_group(&mut device, bind, other_layout, &entries)
        .unwrap();
    assert!(fourth != first && fourth != third);

    // a buffer given back and handed out again is the same object: the same group
    assert!(stage.cx().buffer_release(b));
    stage.next();
    let b2 = stage
        .cx()
        .buffer(&mut device, label("u"), 256, buffer_usage::UNIFORM)
        .unwrap();
    assert_eq!((b2.id, b2.generation), (b.id, b.generation));
    let again = stage
        .cx()
        .bind_group(
            &mut device,
            bind,
            group_layout,
            &[buffer_entry(0, &b2), view_entry(1, &t)],
        )
        .unwrap();
    assert_eq!(again, first);
}

#[test]
fn a_destroyed_pool_object_takes_its_groups_and_its_slot_s_generation_steps() {
    let mut device = NullDevice::new();
    let group_layout = layout(&mut device, None);
    let mut stage = Stage::new();
    let b = stage
        .cx()
        .buffer(&mut device, label("u"), 256, buffer_usage::UNIFORM)
        .unwrap();
    let keep = stage
        .cx()
        .buffer(&mut device, label("k"), 256, buffer_usage::UNIFORM)
        .unwrap();
    let bind = Label::new("test", "bind", "main");
    let group = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &[buffer_entry(0, &b)])
        .unwrap();
    let kept_group = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &[buffer_entry(0, &keep)])
        .unwrap();
    assert!(stage.cx().buffer_release(b));
    for _ in 0..3 {
        stage.next();
        // the kept group is asked for every frame
        stage
            .cx()
            .bind_group(&mut device, bind, group_layout, &[buffer_entry(0, &keep)])
            .unwrap();
        stage.cx().collect(&mut device, 1);
    }
    assert!(
        !device.buffer_alive(b.id),
        "freed two frames ago: destroyed"
    );
    assert!(device.bind_group(group).is_none(), "its group went with it");
    assert!(
        device.buffer_alive(keep.id),
        "a live buffer is never collected"
    );
    assert!(device.bind_group(kept_group).is_some());
    // the slot's next buffer is another object of another generation
    let next = stage
        .cx()
        .buffer(&mut device, label("u"), 256, buffer_usage::UNIFORM)
        .unwrap();
    assert_eq!(next.slot, b.slot);
    assert_ne!(next.generation, b.generation);
    let made = device.log().made.len();
    let regrouped = stage
        .cx()
        .bind_group(&mut device, bind, group_layout, &[buffer_entry(0, &next)])
        .unwrap();
    assert_ne!(regrouped, group);
    assert_eq!(device.log().made.len(), made + 1);
}

#[test]
fn a_new_device_s_attach_drops_the_old_ids_and_counts_it() {
    let mut first = NullDevice::new();
    let mut stage = Stage::new();
    let b = stage
        .cx()
        .buffer(&mut first, label("a"), 64, COPY_VERTEX)
        .unwrap();
    assert!(stage.cx().buffer_release(b));
    let live = stage
        .cx()
        .buffer(&mut first, label("a"), 128, COPY_VERTEX)
        .unwrap();
    assert_eq!(stage.next().attaches, 0);

    let mut second = NullDevice::new();
    let made = stage
        .cx()
        .buffer(&mut second, label("a"), 64, COPY_VERTEX)
        .unwrap();
    assert_eq!(
        second.log().made.len(),
        1,
        "made on the new device, not handed the old id"
    );
    assert!(second.buffer_alive(made.id));
    assert!(
        !stage.cx().buffer_release(live),
        "a handle from the old device is dead"
    );
    let out = stage.next();
    assert_eq!((out.attaches, out.buffers_live), (1, 1));
}

#[test]
fn run_counts_frames_and_what_was_made() {
    let mut device = NullDevice::new();
    let mut stage = Stage::new();
    let start = stage.frame.gpu.frame;
    stage
        .cx()
        .texture(&mut device, label("t"), &spec(8, 1))
        .unwrap();
    let out = stage.next();
    assert_eq!(out.frame, start + 1);
    assert_eq!((out.made, out.textures_live), (2, 1));
    assert_eq!(stage.next().made, 0);
}
