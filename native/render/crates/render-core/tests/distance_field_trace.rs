//! The rays through the distance field as a piece of WGSL (CM4, task D8c1): a pass of a text of its own, made of the
//! chunk and its bindings alone, on the null device, which compiles it with naga and holds its bindings to its text.
//! What the functions answer is `src/engine/render/distanceField/traceShader.test.ts`'.

mod chain_host;
mod gbuffer_host;
mod kernels_host;
mod kinds_host;

use chain_host::Chained;
use kernels_host::{chained, DESKTOP};
use kinds_host::Scene;
use render_core::graph::spec::{Bind, Link, Source};
use render_core::kernels::Kernel;
use render_core::passes::distance_field::trace::Read;
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::Status;

type WithChain = render_core::kinds![Chained; BuiltIn];

/// Every function a caller may use, each answer read.
const VIEW: &str = "
@compute @workgroup_size(8, 8)
fn view(@builtin(global_invocation_id) id: vec3u) {
  let at = vec3f(id);
  let near = fieldDistance(at) + fieldVoxelSize(at) + fieldNormal(at).y;
  let shadow = fieldMarchShadow(at, at + vec3f(0.0, 9.0, 0.0), 0.01, FIELD_SHADOW_EXPAND);
  let ray = fieldMarchHit(at, vec3f(0.0, -1.0, 0.0), 50.0, FIELD_RAY_EXPAND);
  if (near + shadow.x + ray.x > 1.0) { atomicAdd(&fieldCounters.raysShadow, 1u); }
}
";
const ANSWERS: &str = "
@compute @workgroup_size(8, 8)
fn view(@builtin(global_invocation_id) id: vec3u) {
  let shadow = traceDistanceField(vec3f(id), vec3f(0.0, 9.0, 0.0), 0.01);
  let ray = traceFieldHit(vec3f(id), vec3f(0.0, -1.0, 0.0), 50.0, FIELD_RAY_EXPAND);
  if (shadow.known && ray.hit && ray.t > shadow.blocked) { atomicAdd(&fieldCounters.raysShadow, ray.steps); }
}
";

fn runs(read: Read, first: u32, own: &str) {
    let text: &'static str = Box::leak((read.text(first) + own).into_boxed_str());
    let bindings = Box::leak(read.bindings(first).into_boxed_slice());
    let kernel = Kernel {
        name: "field.view",
        label: "field/view/kernel",
        entry: "view",
        workgroup: [8, 8, 1],
        sized_by: None,
        text,
        parts: Box::leak(Box::new([[0, text.len() as u32]])),
        module: 0,
        bindings,
    };
    let mut scene = Scene::new();
    scene.restore_on(DESKTOP);
    scene.commit_meshes();
    let chain = chained(&mut scene, &[kernel], "high", &[], vec![Link { kernels: &[0], repeat: 1 }], &[1]);
    let mut kinds: WithChain = And(chain, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    for _ in 0..200 {
        scene.frame(&mut kinds);
        assert_eq!((kinds.0.declared, kinds.0.run.refusal()), (Status::Ok, None));
        assert!(scene.device.inner.refusals().is_empty(), "{:?}\n{text}", scene.device.inner.refusals());
        if kinds.0.run.ran() {
            assert!(scene.device.shaders.iter().any(|(_, made)| made.contains(own)), "{:?}", own);
            return;
        }
    }
    panic!("the view never ran");
}

#[test]
fn a_pass_of_its_own_text_reads_the_field_with_the_chunk() {
    runs(Read::Filtered, 3, VIEW);
    runs(Read::Filtered, 0, ANSWERS);
    runs(Read::Loaded, 20, VIEW);
}

#[test]
fn the_chunk_is_the_field_alone_and_binds_what_the_field_makes() {
    for (read, count) in [(Read::Filtered, 7), (Read::Loaded, 6)] {
        let (text, bindings) = (read.text(5), read.bindings(5));
        assert_eq!(bindings.iter().map(|b| b.binding).collect::<Vec<_>>(), (5..5 + count).collect::<Vec<_>>());
        let made = bindings.iter().filter(|b| !matches!(b.bind, Bind::Sampler { .. })).map(|b| match b.source {
            Source::Graph(name) => name,
            _ => "of no graph",
        });
        let names = ["field.clipmap0", "field.clipmap1", "field.clipmap2", "field.clipmap3", "field.uniforms", "field.counters"];
        assert_eq!(made.collect::<Vec<_>>(), names);
        assert_eq!(text.matches("@group").count(), count as usize);
        for other in ["@compute", "gi", "ml"] {
            assert!(!text.lines().any(|line| line.starts_with(&format!("fn {other}")) || line.starts_with(other)), "{other}:\n{text}");
        }
    }
}
