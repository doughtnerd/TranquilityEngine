//! The bind-group cache over thousands of groups, through the GPU context's own interface: each set of entries
//! answers its own group however many the cache holds, after groups were collected and their slots filled again.

use render_core::gpu::{self, BindEntry, GpuState, Label, KEEP_FRAMES};
use render_core::{Capacities, FrameContext};
use render_device::{BindGroupLayoutDesc, BindingResource, Device, SamplerId};
use render_null::{MadeKind, NullDevice};

fn clock() -> u64 {
    0
}

fn entries(n: u32) -> [BindEntry; 2] {
    [
        BindEntry {
            binding: 0,
            resource: BindingResource::Sampler(SamplerId(n + 1)),
            generation: n,
        },
        BindEntry {
            binding: 1,
            resource: BindingResource::Sampler(SamplerId(1)),
            generation: 0,
        },
    ]
}

#[test]
fn thousands_of_groups_each_answer_their_own_after_collects_and_refills() {
    let mut device = NullDevice::new();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/bind/layout",
            entries: &[],
        })
        .unwrap();
    let mut state = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    gpu::run(&mut state, &mut frame);
    let label = Label::new("test", "bind", "group");
    let made = |device: &NullDevice| device.log().made_of(MadeKind::BindGroup).count();

    const N: u32 = 3000;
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
