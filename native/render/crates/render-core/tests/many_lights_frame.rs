//! The many lights in a frame (CM4, task D8c2; `passes/many_lights`), on the null device through the engine's own frame.

mod fog_host;
mod gbuffer_host;
mod kinds_host;
mod many_lights_host;

use fog_host::WHOLE;
use many_lights_host::*;

#[test]
fn smoke() {
    let mut lit = Lit::new(&[WHOLE]);
    lit.point(1.0);
    let frame = lit.warm();
        println!("--- {:?}", frame.log.computes.iter().map(|p| (&p.label, p.dispatches.len())).collect::<Vec<_>>());
        println!("{:?}", frame.log.passes.iter().map(|p| (&p.label, p.draws.len())).collect::<Vec<_>>());
    let device = &lit.world.scene.device.inner;
    for pass in &frame.log.computes { for run in &pass.dispatches { println!("{} {:?}", device.compute_pipeline(run.pipeline).unwrap().label, run.groups); } }
    println!("{:?}", lit.params(&frame));
    println!("{:?} {:?} {:?}", lit.marks(&frame), lit.layers(&frame, 1), lit.blocks(&frame));
    println!("{:?}", frame.writes.iter().map(|w| (w.0, w.1, w.2.len())).collect::<Vec<_>>());
    panic!();
}
