//! Global illumination in the browser's arrangement, its kernels' text and the distance field's files that come some
//! frames after they are first asked for (`kernel_texts_beside.rs`, whose notes these are too): the picture is drawn
//! without them and lit once they are there. `cargo test -p render-core --features kernel-texts-beside --test
//! kernel_texts_beside_gi`.
//!
//! One test, for the texts are the process's.

mod fog_host;
mod gbuffer_host;
mod global_illumination_host;
mod kinds_host;
mod many_lights_host;

use fog_host::WHOLE;
use global_illumination_host as gi;
use kinds_host::COLOUR;
use render_core::kernels::texts;

const FIELD: u32 = 1;
const GI: u32 = 3;

#[test]
fn a_world_is_drawn_while_the_kernels_text_is_awaited_and_lit_when_it_is_there() {
    let mut lit = gi::lit(gi::MEDIUM, &[WHOLE]);
    lit.end();
    let mut drawn = 0;
    for _ in 0..40 {
        let frame = lit.frame(); // (one the device refuses anything of, or that fails, ends the test)
        assert_eq!((frame.computes(gi::WORLD).len(), frame.computes(gi::GATHER).len(), gi::laid(&frame)), (0, 0, 0));
        assert_eq!(gi::volumes(&lit, &frame, 0), 0);
        drawn += usize::from(frame.passes(COLOUR).iter().any(|pass| !pass.draws.is_empty()));
    }
    assert!(drawn > 30, "drawn in {drawn} frames of 40");
    assert_eq!(texts::wanted() & (1 << FIELD | 1 << GI), 1 << FIELD | 1 << GI, "both are asked for");
    // the field's first: its merges run before anything follows them
    assert!(texts::give(FIELD, Some(include_bytes!("../src/kernels/field.wgsl"))));
    (0..20).for_each(|_| drop(lit.frame()));
    assert!(texts::give(GI, Some(include_bytes!("../src/kernels/gi.wgsl"))));
    let frame = gi::until_shown(&mut lit);
    assert_eq!(gi::volumes(&lit, &frame, 0), 4);
    (0..4).for_each(|_| drop(lit.frame()));
    assert_eq!(gi::laid(&lit.frame()), 1);
}
