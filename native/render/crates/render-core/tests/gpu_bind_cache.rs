//! The bind-group cache over thousands of groups, through the GPU context's own interface: each set of entries
//! answers its own group however many the cache holds, after groups were collected and their slots filled again.

use render_core::gpu::{self, BindEntry, GpuState, Label, KEEP_FRAMES};
use render_core::{Capacities, FrameContext};
use render_device::{
    shader_stage, AddressMode, BindGroupLayoutDesc, BindGroupLayoutEntry, BindingResource,
    BindingType, Device, FilterMode, SamplerBinding, SamplerDesc, SamplerId,
};
use render_null::{MadeKind, NullDevice};

fn clock() -> u64 {
    0
}

fn sampler(device: &mut NullDevice) -> SamplerId {
    device
        .sampler_create(&SamplerDesc {
            label: "test/bind/sampler",
            address: [AddressMode::Repeat; 3],
            mag: FilterMode::Linear,
            min: FilterMode::Linear,
            mip: FilterMode::Linear,
            compare: None,
            lod_min: 0.0,
            lod_max: 32.0,
            anisotropy: 1,
        })
        .unwrap()
}

#[test]
fn a_group_the_device_refuses_and_no_pass_names_is_said_by_its_label_once() {
    let mut device = NullDevice::new();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/layout",
            entries: &[],
        })
        .unwrap();
    let bound = BindEntry {
        binding: 0,
        resource: BindingResource::Sampler(sampler(&mut device)),
        generation: 1,
    };
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    for _ in 0..3 {
        gpu::run(&mut state, &mut frame);
        // two refused in each frame, neither taken: an entry the layout does not have
        for asset in ["one", "two"] {
            let label = Label::new("test", "bind", asset);
            assert!(state
                .context
                .bind_group(&mut device, label, layout, &[bound])
                .is_err());
        }
    }
    let says = |asset: &str| {
        format!(
            "the device refused the bind group test/bind/{asset}: {}",
            render_null::Rule::GroupEntries.says()
        )
    };
    let words = |place: u32| frame.results.refused(render_core::refused::TEXT + place);
    assert_eq!(words(0), Some(says("one").as_str()));
    assert_eq!(words(1), Some(says("two").as_str()));
    assert_eq!(words(2), None, "each once, in three frames");
}

/// The words of the refusals said from the `first`th on, in order.
fn words_from(frame: &FrameContext, first: u32) -> Vec<String> {
    (first..)
        .map_while(|place| frame.results.refused(render_core::refused::TEXT + place))
        .map(String::from)
        .collect()
}

#[test]
fn a_hundred_things_refused_in_a_world_are_each_said_by_name() {
    let mut frame = FrameContext::new(clock);
    for _ in 0..2 {
        for key in 0..100 {
            frame.results.push_refused("test/pipeline/key", key, format_args!("key {key}"));
        }
    }
    let named: Vec<String> = (0..100).map(|key| format!("key {key}")).collect();
    assert_eq!(words_from(&frame, 0), named);
}

#[test]
fn another_reason_for_one_name_is_said_too_and_each_once() {
    let mut frame = FrameContext::new(clock);
    for rule in ["no room", "a missing entry", "no room", "a missing entry"] {
        frame.results.push_refused("gbuffer", 3, format_args!("material row 3: {rule}"));
    }
    assert_eq!(
        words_from(&frame, 0),
        ["material row 3: no room", "material row 3: a missing entry"]
    );
}

#[test]
fn what_is_refused_again_after_it_was_made_is_said_again_and_not_while_both_happen_a_frame() {
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    let refuse = |frame: &mut FrameContext| {
        frame.results.push_refused("gbuffer", 3, format_args!("row 3"));
    };
    // one group of the row refused and another made, in every frame, in either order: said once
    for at in 0..6 {
        gpu::run(&mut state, &mut frame);
        if at % 2 == 0 {
            frame.results.made("gbuffer", 3);
        }
        refuse(&mut frame);
        frame.results.made("gbuffer", 3);
    }
    assert_eq!(words_from(&frame, 0), ["row 3"]);
    // a frame that made it, another row's or not: over, and news when it comes back
    gpu::run(&mut state, &mut frame);
    frame.results.made("gbuffer", 4);
    gpu::run(&mut state, &mut frame);
    refuse(&mut frame);
    assert_eq!(words_from(&frame, 1), [""; 0], "row 4 made says nothing of row 3");
    gpu::run(&mut state, &mut frame);
    frame.results.made("gbuffer", 3);
    gpu::run(&mut state, &mut frame);
    refuse(&mut frame);
    refuse(&mut frame);
    assert_eq!(words_from(&frame, 1), ["row 3"]);
}

#[test]
fn past_the_most_kept_the_oldest_gives_its_place_and_more_at_once_is_said_once() {
    use render_core::refused::{MOST, TEXT};
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    let refuse = |frame: &mut FrameContext, keys: std::ops::Range<u32>| {
        for key in keys {
            frame.results.push_refused("test/pipeline/key", key, format_args!("key {key}"));
        }
    };
    let most = MOST as u32;
    refuse(&mut frame, 0..most);
    // the frames after no longer ask for them: another gives the first's place, under the next id
    for _ in 0..2 {
        gpu::run(&mut state, &mut frame);
    }
    refuse(&mut frame, most..most + 1);
    assert_eq!(frame.results.refused(TEXT + most), Some(format!("key {most}").as_str()));
    let kept = (0..most).filter(|&id| frame.results.refused(TEXT + id).is_some());
    assert_eq!(kept.count(), MOST - 1);
    // more in one frame than are kept: every place goes to one of them, and the rest is said not to be
    for _ in 0..2 {
        gpu::run(&mut state, &mut frame);
    }
    refuse(&mut frame, 5000..5000 + most + 40);
    gpu::run(&mut state, &mut frame);
    refuse(&mut frame, 5000..5000 + most + 40);
    let said = words_from(&frame, most + 1);
    assert_eq!(said.len(), MOST + 1);
    assert_eq!(said[MOST], format!("more is refused at once than the {MOST} named: the rest is not"));
}

#[test]
fn thousands_of_groups_each_answer_their_own_after_collects_and_refills() {
    let mut device = NullDevice::new();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/layout",
            entries: &[0, 1].map(|binding| BindGroupLayoutEntry {
                binding,
                visibility: shader_stage::FRAGMENT,
                ty: BindingType::Sampler(SamplerBinding::Filtering),
            }),
        })
        .unwrap();
    const N: u32 = 3000;
    let samplers: Vec<SamplerId> = (0..N + N / 2).map(|_| sampler(&mut device)).collect();
    let entries = |n: u32| {
        [(0, samplers[n as usize], n), (1, samplers[0], 0)].map(|(binding, sampler, generation)| {
            BindEntry {
                binding,
                resource: BindingResource::Sampler(sampler),
                generation,
            }
        })
    };
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    gpu::run(&mut state, &mut frame);
    let label = Label::new("test", "bind", "group");
    let made = |device: &NullDevice| device.log().made_of(MadeKind::BindGroup).count();

    let mut ids = Vec::new();
    for n in 0..N {
        let group = state
            .context
            .bind_group(&mut device, label, layout, &entries(n))
            .unwrap();
        ids.push(group);
    }
    assert_eq!(made(&device), N as usize);
    // asked again, in another order: the same groups, nothing made
    for n in (0..N).rev() {
        let group = state
            .context
            .bind_group(&mut device, label, layout, &entries(n))
            .unwrap();
        assert_eq!(group, ids[n as usize], "group {n}");
        assert_eq!(
            device.bind_group(group).unwrap()[0].resource,
            entries(n)[0].resource
        );
    }
    assert_eq!(made(&device), N as usize);

    // keep the even groups asked for; the odd ones wait out `KEEP_FRAMES` and are collected
    for _ in 0..KEEP_FRAMES {
        gpu::run(&mut state, &mut frame);
        for n in (0..N).step_by(2) {
            state
                .context
                .bind_group(&mut device, label, layout, &entries(n))
                .unwrap();
        }
        state.context.collect(&mut device, KEEP_FRAMES);
    }
    assert_eq!(
        frame.gpu.bind_groups, N,
        "nothing collected before the frame it may be"
    );
    gpu::run(&mut state, &mut frame);
    for n in (0..N).step_by(2) {
        state
            .context
            .bind_group(&mut device, label, layout, &entries(n))
            .unwrap();
    }
    state.context.collect(&mut device, KEEP_FRAMES);
    gpu::run(&mut state, &mut frame);
    assert_eq!(
        frame.gpu.bind_groups,
        N / 2,
        "the odd groups were collected"
    );

    // new groups take the collected slots; every group answers its own
    for n in N..N + N / 2 {
        ids.push(
            state
                .context
                .bind_group(&mut device, label, layout, &entries(n))
                .unwrap(),
        );
    }
    let before = made(&device);
    for n in (0..N + N / 2).filter(|n| *n >= N || n % 2 == 0) {
        let group = state
            .context
            .bind_group(&mut device, label, layout, &entries(n))
            .unwrap();
        assert_eq!(group, ids[n as usize], "group {n}");
    }
    assert_eq!(made(&device), before, "every one was found");
    // an odd group of before is made again, as a new group
    let again = state
        .context
        .bind_group(&mut device, label, layout, &entries(1))
        .unwrap();
    assert_ne!(again, ids[1]);
    assert_eq!(made(&device), before + 1);
}

#[test]
fn a_group_to_keep_lives_while_its_buffer_does_and_goes_with_it() {
    use render_device::buffer_usage;
    let mut device = NullDevice::new();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/parts",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: shader_stage::VERTEX,
                ty: BindingType::StorageBuffer {
                    read_only: true,
                    dynamic_offset: false,
                    min_size: 0,
                },
            }],
        })
        .unwrap();
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    gpu::run(&mut state, &mut frame);
    let label = Label::new("test", "bind", "part");
    let usage = buffer_usage::STORAGE | buffer_usage::COPY_DST;
    let buffer = state
        .context
        .buffer(&mut device, Label::new("test", "bind", "buffer"), 4096, usage)
        .unwrap();
    // two parts of the one buffer, each to its end: one asked for as a group to keep, one as any group
    let part = |offset: u64| {
        [BindEntry {
            binding: 0,
            resource: BindingResource::Buffer {
                buffer: buffer.id,
                offset,
                size: 0,
            },
            generation: buffer.generation,
        }]
    };
    let made = |device: &NullDevice| device.log().made_of(MadeKind::BindGroup).count();
    let kept = state
        .context
        .bind_group_kept(&mut device, label, layout, &part(256))
        .unwrap();
    let plain = state
        .context
        .bind_group(&mut device, label, layout, &part(512))
        .unwrap();
    assert_eq!(made(&device), 2);

    // neither is asked for, for many times the frames a group is kept: the plain one is collected, the kept one not
    for _ in 0..KEEP_FRAMES * 8 {
        gpu::run(&mut state, &mut frame);
        state.context.collect(&mut device, KEEP_FRAMES);
    }
    gpu::run(&mut state, &mut frame);
    assert_eq!(frame.gpu.bind_groups, 1, "the group to keep is the one left");
    assert!(device.bind_group(kept).is_some());
    assert!(device.bind_group(plain).is_none(), "any other group goes unasked");
    // asked for again, either way: the same group, nothing made; the plain one is made anew
    for _ in 0..2 {
        let found = state
            .context
            .bind_group_kept(&mut device, label, layout, &part(256))
            .unwrap();
        assert_eq!(found, kept);
        let found = state
            .context
            .bind_group(&mut device, label, layout, &part(256))
            .unwrap();
        assert_eq!(found, kept);
    }
    assert_eq!(made(&device), 2);
    assert_ne!(
        state
            .context
            .bind_group(&mut device, label, layout, &part(512))
            .unwrap(),
        plain
    );
    assert_eq!(made(&device), 3);

    // the buffer given back and collected: the group goes with it, kept or not
    assert!(state.context.buffer_release(buffer));
    for _ in 0..KEEP_FRAMES + 2 {
        gpu::run(&mut state, &mut frame);
        state.context.collect(&mut device, KEEP_FRAMES);
    }
    gpu::run(&mut state, &mut frame);
    assert_eq!(frame.gpu.bind_groups, 0);
    assert!(device.bind_group(kept).is_none(), "destroyed before its buffer");
}

#[test]
fn the_cache_has_room_for_a_group_a_place_a_culled_region_can_start_at() {
    // 4,096 instances in 256 ranges: 4,096 + 256 × 15 records at most, a place each 16
    let capacities = Capacities {
        instances: 4096,
        ranges: 256,
        ..Capacities::default()
    };
    assert_eq!(gpu::region_groups(&capacities), (4096 + 256 * 15) / 16);
    // no more regions than the cull's most, however many ranges
    let many = Capacities {
        instances: 65_536,
        ranges: 1 << 20,
        ..Capacities::default()
    };
    assert_eq!(gpu::region_groups(&many), (65_536 + 4096 * 15) / 16);
    assert_eq!(gpu::region_groups(&Capacities::default()), 0);
}
