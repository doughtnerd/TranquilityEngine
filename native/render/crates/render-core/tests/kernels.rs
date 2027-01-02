//! The engine's own GPU modules as generated specs (CM4, seam S4; `render_core::kernels`) on the null device, which
//! compiles their texts with naga, holds each pipeline to its text and each dispatch to a browser's rules. It runs no
//! shader: what a kernel works out is not looked at here, only that a browser would take it.

mod chain_host;
mod gbuffer_host;
mod kernels_host;
mod kinds_host;

use std::collections::BTreeSet;

use chain_host::Chained;
use kernels_host::{chained, marking_to_finish, CAMERA, DESKTOP};
use kinds_host::Scene;
use render_core::graph::spec::{Bind, Link, Refusal, Source, BINDINGS_MOST};
use render_core::kernels::{field, gi, lights, vsm, Kernel, Tier};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::Status;
use render_device::BufferId;
use render_null::{DispatchRecord, DEFAULT_CAPS};

type WithChain = render_core::kinds![Chained; BuiltIn];

/// Every module by its name, with its kernels, its tiers and its order.
const MODULES: [(&str, &[Kernel], &[Tier], &[&[u8]]); 4] = [
    ("vsm", vsm::KERNELS, vsm::TIERS, vsm::ORDER),
    ("field", field::KERNELS, field::TIERS, field::ORDER),
    ("many_lights", lights::KERNELS, lights::TIERS, lights::ORDER),
    ("gi", gi::KERNELS, gi::TIERS, gi::ORDER),
];

fn scene() -> Scene {
    let mut scene = Scene::new();
    scene.restore_on(DESKTOP);
    scene.commit_meshes();
    scene
}

/// Draws frames until the chain ran, with every pipeline made.
fn until_it_ran(scene: &mut Scene, kinds: &mut WithChain) {
    assert!(kinds.reserve(&scene.host.capacities));
    for _ in 0..200 {
        scene.frame(kinds);
        assert_eq!(
            (kinds.0.declared, kinds.0.run.refusal()),
            (Status::Ok, None)
        );
        assert!(
            scene.device.inner.refusals().is_empty(),
            "{:?}",
            scene.device.inner.refusals()
        );
        if kinds.0.run.ran() {
            return;
        }
    }
    panic!("the chain never ran: {:?}", kinds.0.run.stats());
}

fn dispatches(scene: &Scene) -> Vec<Vec<DispatchRecord>> {
    let log = scene.device.inner.log();
    let of = log
        .computes
        .iter()
        .filter(|pass| pass.label == "kernels/chain/all");
    of.map(|pass| pass.dispatches.clone()).collect()
}

/// Each kernel's text compiles, its pipeline is made of its bindings alone, and it runs in a chain with every other
/// kernel of its module, each buffer and texture as large as the quality makes it.
#[test]
fn every_kernel_of_every_module_is_one_a_browser_runs() {
    for (name, kernels, ..) in MODULES {
        let mut scene = scene();
        let all: &'static [u8] = writers_first(kernels).leak();
        let links = vec![Link {
            kernels: all,
            repeat: 1,
        }];
        let chained = chained(&mut scene, kernels, "high", &[], links, &[1]);
        let mut kinds: WithChain = And(chained, BuiltIn::default());
        until_it_ran(&mut scene, &mut kinds);
        assert_eq!(dispatches(&scene)[0].len(), kernels.len(), "{name}");
        // a text several kernels share is one module of the device
        let modules: BTreeSet<_> = kernels.iter().map(|kernel| kernel.module).collect();
        let of = |(_, text): &&(_, String)| kernels.iter().any(|k| *text == composed(k));
        assert_eq!(
            scene.device.shaders.iter().filter(of).count(),
            modules.len(),
            "{name}"
        );
    }
}

/// `kernels` by index, each after those that write the history resources it reads this frame's half of: a chain in any
/// other order reads what nothing wrote, which the graph refuses.
fn writers_first(kernels: &[Kernel]) -> Vec<u8> {
    let uses = |kernel: &Kernel, writes: bool| {
        let of = kernel
            .bindings
            .iter()
            .filter(move |binding| match binding.bind {
                Bind::StorageReadWrite => true,
                Bind::StorageWrite | Bind::StorageTexture { .. } => writes,
                _ => !writes,
            });
        let of = of.filter_map(|binding| match binding.source {
            Source::Graph(name) | Source::GraphOfView(name) => Some(name),
            _ => None,
        });
        of.collect::<BTreeSet<_>>()
    };
    let histories = kernels
        .iter()
        .flat_map(|kernel| kernel.bindings)
        .filter_map(|binding| match binding.source {
            Source::Before(name) => Some(name),
            _ => None,
        });
    let histories: BTreeSet<_> = histories.collect();
    let (mut order, mut unwritten) = (Vec::new(), histories);
    while order.len() < kernels.len() {
        let next = (0..kernels.len()).find(|&at| {
            !order.contains(&(at as u8)) && uses(&kernels[at], false).is_disjoint(&unwritten)
        });
        let next = next.expect("a kernel reads a history resource no other kernel writes");
        for name in uses(&kernels[next], true) {
            unwritten.remove(name);
        }
        order.push(next as u8);
    }
    order
}

fn composed(kernel: &Kernel) -> String {
    let parts = kernel
        .parts
        .iter()
        .map(|&[from, to]| &kernel.text[from as usize..to as usize]);
    parts.collect()
}

/// The numbers the plan's spike counted, and the limits they were raised for.
#[test]
fn the_tables_hold_what_the_engine_binds() {
    let counts = MODULES.map(|(_, kernels, ..)| kernels.len());
    // the field's one kernel is four, a clipmap each; the colour history's second is one a level
    assert_eq!(counts, [26, 4, 33, 23]);
    let every = || MODULES.into_iter().flat_map(|(_, kernels, ..)| kernels);
    let most = every().map(|kernel| kernel.bindings.len()).max();
    assert_eq!(most, Some(23));
    assert!(most <= Some(BINDINGS_MOST));
    let storage = |kernel: &Kernel| {
        kernel
            .bindings
            .iter()
            .filter(|b| b.bind.is_storage())
            .count()
    };
    assert_eq!(every().map(storage).max(), Some(10));
    for kernel in every() {
        let spec = kernel.spec(1, 1, &[]);
        assert_eq!(spec.storage_most, storage(kernel).max(8), "{}", kernel.name);
        // a name the frame before's is read by is one some kernel writes this frame
        for binding in kernel.bindings {
            let Source::Before(name) = binding.source else {
                continue;
            };
            assert!(
                every().any(|other| other.bindings.iter().any(|b| {
                    b.source == Source::GraphOfView(name)
                        && matches!(b.bind, Bind::StorageWrite | Bind::StorageTexture { .. })
                })),
                "{}: {name}",
                kernel.name
            );
        }
    }
    for (name, kernels, tiers, order) in MODULES {
        let ran = order.iter().flat_map(|pass| pass.iter());
        assert!(
            ran.clone().all(|&at| usize::from(at) < kernels.len()),
            "{name}"
        );
        assert!(ran.count() > 0);
        assert!(
            Tier::of(tiers, "high").is_some_and(|tier| !tier.buffers.is_empty()),
            "{name}"
        );
    }
    // sizes of the TypeScript's own rule at a camera's size: 12 bytes at most a pixel and level, whole tiles
    let high = Tier::of(lights::TIERS, "high").unwrap();
    let raw = high.buffer("many_lights.raw_lighting").unwrap();
    assert_eq!(raw.bytes(CAMERA), u64::from(CAMERA[0] * CAMERA[1]) * 16);
    let chain = high.buffer("many_lights.depth_chain").unwrap();
    assert_eq!(chain.bytes([1707, 960]), 17_690_400);
}

/// The virtual maps' longest chain, marking to finish, of two cameras: 49 dispatches of 21 kernels in one pass, eleven
/// of them sized by a buffer the kernel before wrote.
#[test]
fn the_virtual_maps_marking_to_finish_is_one_pass_for_two_cameras() {
    let mut scene = scene();
    let mut kinds: WithChain = And(marking_to_finish(&mut scene), BuiltIn::default());
    until_it_ran(&mut scene, &mut kinds);
    let vsm_buffers = |scene: &Scene| -> Vec<BufferId> {
        let log = scene.device.inner.log();
        let of = log.made.iter().filter(|made| made.label.contains("/vsm."));
        of.map(|made| BufferId(made.id)).collect()
    };
    let made = vsm_buffers(&scene);
    assert!(made.len() > 15);
    scene.device.inner.take_log();
    scene.device.take_writes();
    scene.frame(&mut kinds);
    let passes = dispatches(&scene);
    assert_eq!(passes.len(), 1);
    let ran = &passes[0];
    assert_eq!(ran.len(), 3 + 2 * 23);
    // a camera's kernels bind its own slot of the parameters: the frame's is slot 0
    let slots: Vec<u32> = ran.iter().map(|one| one.offsets[0]).collect();
    assert_eq!((slots[0], slots[3], slots[26]), (0, 512, 1024));
    let sized: Vec<u64> = ran
        .iter()
        .filter_map(|one| one.indirect.map(|(_, at)| at))
        .collect();
    assert_eq!(sized, [[4, 36, 36, 68, 260, 292, 164]; 2].concat());
    // a steady frame writes the parameters and nothing else of the chain's
    assert!(vsm_buffers(&scene).is_empty(), "nothing is made in it");
    let to_chain: Vec<usize> = scene
        .device
        .writes
        .iter()
        .filter(|(id, ..)| made.contains(id))
        .map(|(.., bytes)| bytes.len())
        .collect();
    assert_eq!(to_chain, [3 * 512]);
    assert!(
        scene.device.inner.refusals().is_empty(),
        "{:?}",
        scene.device.inner.refusals()
    );
}

/// On a device of WebGPU's floor the modules that need more are refused by name, and the frame is drawn (R171).
#[test]
fn a_device_of_webgpus_floor_refuses_what_needs_more_by_name() {
    for (kernel, needs) in [
        (
            &lights::TRACE_MAPS_FIELD,
            "10 storage buffers a stage, and the device allows 8",
        ),
        (
            &gi::VOXEL_LIGHT,
            "9 storage buffers a stage, and the device allows 8",
        ),
        (
            &field::MERGE_0,
            "a storage texture of R8Unorm, and the device has no texture-formats-tier1",
        ),
    ] {
        let refused = kernel.spec(1, 1, &[]).check_on(&DEFAULT_CAPS);
        let Err(Refusal::Lacks { pass, needs: said }) = refused else {
            panic!("{}: {refused:?}", kernel.name);
        };
        assert_eq!((pass, said.to_string().as_str()), (kernel.name, needs));
        assert_eq!(kernel.spec(1, 1, &[]).check_on(&DESKTOP), Ok(()));
        let mut scene = Scene::new();
        let links = vec![Link {
            kernels: &[0],
            repeat: 1,
        }];
        let chained = chained(&mut scene, &[*kernel], "high", &[], links, &[1]);
        let mut kinds: WithChain = And(chained, BuiltIn::default());
        assert!(kinds.reserve(&scene.host.capacities));
        for _ in 0..8 {
            scene.frame(&mut kinds);
        }
        assert_eq!(
            kinds.0.run.refusal(),
            Some(Refusal::Lacks { pass, needs: said })
        );
        assert!(dispatches(&scene).is_empty());
        assert!(!scene.device.inner.log().presents.is_empty());
        assert!(
            scene.device.inner.refusals().is_empty(),
            "nothing was asked of the device"
        );
    }
    let mut every = vsm::KERNELS.iter();
    assert!(
        every.all(|kernel| kernel.spec(1, 1, &[]).check_on(&DEFAULT_CAPS).is_ok()),
        "the virtual maps run anywhere"
    );
}
