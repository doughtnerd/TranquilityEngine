//! A generated module whose text is a file (CM4, task KT; `render_core::kernels::texts`): the browser's module links a
//! marker in the text's place, which these tests put in a real kernel's, on the null device. The state is the
//! process's, so each module is one test's alone.

mod chain_host;
mod gbuffer_host;
mod kernels_host;
mod kinds_host;

use chain_host::Chained;
use kernels_host::{chained, DESKTOP};
use kinds_host::Scene;
use render_core::graph::spec::Link;
use render_core::kernels::texts::{self, Module};
use render_core::kernels::{field, lights, vsm, Kernel};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::Status;

type WithChain = render_core::kinds![Chained; BuiltIn];

/// Frames enough for the layouts, the keys and the pipelines.
const WARM: usize = 40;

/// A scene with a chain of `kernel` alone, as the browser's module has it: its text a marker.
fn beside(
    mut kernel: Kernel,
    module: Module,
    uploads: &'static [&'static str],
) -> (Scene, WithChain) {
    let mut scene = Scene::new();
    scene.restore_on(DESKTOP);
    scene.commit_meshes();
    kernel.text = module.marker();
    let links = vec![Link {
        kernels: &[0],
        repeat: 1,
    }];
    // one camera: some modules' resources are a camera's own
    let mut chain = chained(&mut scene, &[kernel], "high", uploads, links, &[1]);
    if let [name] = uploads {
        chain.params = (name, vec![0; 2 * 512]);
    }
    let mut kinds: WithChain = And(chain, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    (scene, kinds)
}

/// Frames in which the chain's pass ran; every one is drawn, with the scene's meshes and nothing refused.
fn frames(scene: &mut Scene, kinds: &mut WithChain) -> usize {
    let mut ran = 0;
    for _ in 0..WARM {
        scene.device.inner.take_log();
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
        let log = scene.device.inner.log();
        assert!(!log.passes.is_empty(), "the rest of the frame is drawn");
        let of = log
            .computes
            .iter()
            .filter(|pass| pass.label == "kernels/chain/all");
        let dispatched = of.count();
        assert_eq!(dispatched, usize::from(kinds.0.run.ran()));
        ran += dispatched;
    }
    ran
}

fn wanted(module: Module) -> bool {
    texts::wanted() & 1 << module as u32 != 0
}

#[test]
fn a_pass_waits_for_its_text_runs_once_it_is_given_and_keeps_it_over_a_device_loss() {
    let (mut scene, mut kinds) = beside(vsm::RESET, Module::Vsm, &["vsm.params"]);
    assert!(!wanted(Module::Vsm), "nothing asked for it yet");
    assert_eq!(frames(&mut scene, &mut kinds), 0);
    assert!(wanted(Module::Vsm));

    let file = include_bytes!("../src/kernels/vsm.wgsl");
    assert!(texts::give(Module::Vsm as u32, Some(file)));
    assert!(!wanted(Module::Vsm));
    assert!(
        frames(&mut scene, &mut kinds) > 0,
        "no key of it had failed"
    );

    scene.restore_on(DESKTOP);
    scene.commit_meshes();
    assert!(frames(&mut scene, &mut kinds) > 0);
    assert!(!wanted(Module::Vsm), "the text outlives the device");
}

#[test]
fn a_file_that_did_not_load_leaves_the_module_off_and_unwanted() {
    let (mut scene, mut kinds) = beside(field::KERNELS[0], Module::Field, &[]);
    assert_eq!(frames(&mut scene, &mut kinds), 0);
    assert!(wanted(Module::Field));
    assert!(!texts::give(Module::Field as u32, None));
    assert!(!wanted(Module::Field));
    assert_eq!(frames(&mut scene, &mut kinds), 0);
    assert!(!wanted(Module::Field), "not asked for again");
}

#[test]
fn a_file_of_another_build_is_refused_and_not_cut() {
    let (mut scene, mut kinds) = beside(lights::KERNELS[0], Module::Lights, &[]);
    assert_eq!(frames(&mut scene, &mut kinds), 0);
    let mut file = include_bytes!("../src/kernels/lights.wgsl").to_vec();
    // one byte changed, the length kept
    *file.last_mut().unwrap() ^= 1;
    assert!(!texts::give(Module::Lights as u32, Some(&file)));
    assert!(!wanted(Module::Lights));
    assert_eq!(frames(&mut scene, &mut kinds), 0);
}

#[test]
fn a_file_whose_lines_a_windows_checkout_ended_its_own_way_is_the_same_text() {
    let text = include_str!("../src/kernels/gi.wgsl").replace('\r', "");
    let file = text.replace('\n', "\r\n");
    assert!(texts::give(Module::Gi as u32, Some(file.as_bytes())));
    assert!(texts::read(Module::Gi.marker()) == Some(text.as_str()));
}

#[test]
fn there_is_no_module_past_the_fourth() {
    assert!(!texts::give(4, Some(b"")));
    assert_eq!(texts::read("fn main() {}"), Some("fn main() {}"));
}
