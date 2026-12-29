//! What the skin kernel's twin answers, for render-shader's `kernels_skin.rs` to hold the WGSL to (task K27;
//! `kernel_cases/mod.rs` says how). The meshes, palettes and morph weights are those of `skin_vectors.txt`, which
//! `skin_twin.rs` holds the twin to; here each is laid out as the kernel's buffers by hand and every thread of a
//! workgroup that could write is run, then the runs that take the kernel's other ways: no palette, a joint past it,
//! no normals, a weight the frame has not, weights too small to divide by, a thread and a workgroup past the end.

mod kernel_cases;

use kernel_cases::{bits, Vectors};
use render_abi::tables::{mesh_streams, mesh_vertex_layout};
use render_core::skin::layout::*;
use render_core::skin::twin;

const MESHES: &str = include_str!("skin_vectors.txt");
/// The run's first output vertex: the two before it are another's.
const OUT: u32 = 2;

/// The kernel's buffers. The run is the second of two, and the mesh's words start at 3.
#[derive(Clone)]
struct Bound {
    name: String,
    sources: Vec<u32>,
    palette: Vec<f32>,
    weights: Vec<f32>,
    run: [u32; RUN_WORDS],
    work: Vec<u32>,
    vertices: u32,
}

fn meshes() -> Vec<Bound> {
    let blocks = MESHES.split("case ").skip(1);
    blocks
        .map(|block| {
            let name = block.lines().next().expect("a name").trim().to_string();
            let field = |key: &str| {
                let line = block.lines().find(|line| line.split(' ').next() == Some(key));
                line.unwrap_or_else(|| panic!("{name}: no {key}"))[key.len()..].trim()
            };
            let hex = |text: &str| u32::from_str_radix(text, 16).expect("a hex word");
            let floats = |key: &str| field(key).split_whitespace().map(|word| f32::from_bits(hex(word)));
            let layout = hex(field("layout"));
            assert_eq!(layout as u16, mesh_vertex_layout::POSITION_NORMAL, "{name}: position and normal, six words");
            let streams = (layout >> 16 & 0xFF) as u16;
            let has = |stream: u16| streams & stream != 0;
            let vertices: u32 = field("vertices").parse().expect("a count");
            let mut sources = vec![0; 3];
            sources.extend(field("mesh").split_whitespace().map(hex));

            let mut run = [0u32; RUN_WORDS];
            run[RUN_VERTICES] = vertices;
            run[RUN_AT] = 3;
            run[RUN_STRIDE] = 6;
            run[RUN_NORMAL] = 3;
            let mut at = 3 + vertices * 6;
            let mut stream = |there: bool, words: u32| {
                let first = if there { at } else { NONE };
                at += if there { vertices * words } else { 0 };
                first
            };
            run[RUN_TANGENT] = stream(has(mesh_streams::TANGENT), 4);
            let influences = if has(mesh_streams::JOINTS_8) { 8 } else { 4 };
            run[RUN_JOINTS] = stream(has(mesh_streams::JOINTS), influences / 2 + influences);
            run[RUN_INFLUENCES] = if has(mesh_streams::JOINTS) { influences } else { 0 };
            run[RUN_TARGETS] = layout >> 24;
            run[RUN_MORPHS] = stream(has(mesh_streams::MORPHS), run[RUN_TARGETS] * MORPH_WORDS as u32);
            assert_eq!(at as usize, sources.len(), "{name}: the mesh's words");
            // joint 0 of the palette is its header, and weight 0 another instance's
            run[RUN_PALETTE] = 1;
            run[RUN_PALETTE_JOINTS] = field("joints").parse().expect("a count");
            run[RUN_WEIGHTS] = 1;
            run[RUN_OUT] = OUT;
            let mut palette = vec![0.0; PALETTE_FLOATS];
            palette.extend(floats("palette"));
            let mut weights = vec![9.0];
            weights.extend(floats("weights"));
            // the workgroup that is run is the second
            Bound { name, sources, palette, weights, run, work: vec![0, 0, 1, 0], vertices }
        })
        .collect()
}

/// Runs `threads` of workgroup `group` over what `bound` binds, outputs of `room` vertices holding the frame
/// before's, and writes the buffers, the calls and the outputs. The outputs.
fn threads(out: &mut Vectors, name: &str, bound: &Bound, room: usize, group: u32, threads: &[u32]) -> Vec<f32> {
    let runs = [[0; RUN_WORDS], bound.run].concat();
    let mut now: Vec<f32> = (0..room * OUT_VECTORS * 4).map(|k| k as f32 * 0.125 - 3.0).collect();
    let mut previous = vec![7.0f32; room * 4];
    out.case(&format!("{}: {name}", bound.name));
    out.bind("sources", &bound.sources);
    out.bind("palette", &bits(&bound.palette));
    out.bind("weights", &bits(&bound.weights));
    out.bind("runs", &runs);
    out.bind("work", &bound.work);
    out.bind("now", &bits(&now));
    out.bind("previous", &bits(&previous));
    for &thread in threads {
        twin::thread(
            group,
            thread,
            &bound.work,
            &runs,
            &bound.sources,
            &bound.palette,
            &bound.weights,
            &mut now,
            &mut previous,
        );
        out.call("skin", &[group, 0, 0, thread], &[]);
    }
    out.after("now", &bits(&now));
    out.after("previous", &bits(&previous));
    now
}

#[test]
fn the_file_holds_what_the_twin_answers() {
    let mut out = Vectors::new("the skin kernel");
    let meshes = meshes();
    let room = OUT as usize + 4;
    for mesh in &meshes {
        // every vertex, and a thread past the last
        let every: Vec<u32> = (0..=mesh.vertices).collect();
        let whole = threads(&mut out, "a frame after the first", mesh, room, 1, &every);
        let mut other = mesh.clone();
        other.run[RUN_FLAGS] = RUN_SEED;
        threads(&mut out, "a seeded run", &other, room, 1, &every);

        // a run that names less than the mesh has: its answer is not the whole one's
        let mut differs = |name: &str, change: &dyn Fn(&mut Bound)| {
            let mut other = mesh.clone();
            change(&mut other);
            let now = threads(&mut out, name, &other, room, 1, &every);
            assert_ne!(now, whole, "{}: {name}", mesh.name);
        };
        differs("no normals", &|b| b.run[RUN_NORMAL] = NONE);
        if mesh.run[RUN_JOINTS] != NONE {
            differs("no palette", &|b| b.run[RUN_PALETTE] = 0);
            differs("a palette of two joints", &|b| b.run[RUN_PALETTE_JOINTS] = 2);
            differs("a palette cut short", &|b| b.palette.truncate(3 * PALETTE_FLOATS));
            differs("no joints", &|b| b.run[RUN_JOINTS] = NONE);
            // the weights scaled down until their sum is under the least that is divided by, and to just over it
            let scaled = |b: &mut Bound, scale: f32| {
                let influences = b.run[RUN_INFLUENCES];
                for vertex in 0..b.vertices {
                    let first = b.run[RUN_JOINTS] + vertex * (influences / 2 + influences) + influences / 2;
                    for word in &mut b.sources[first as usize..][..influences as usize] {
                        *word = (f32::from_bits(*word) * scale).to_bits();
                    }
                }
            };
            differs("weights of nothing", &|b| scaled(b, 1e-7));
            differs("the least weights", &|b| scaled(b, 1.3e-6));
        }
        if mesh.run[RUN_MORPHS] != NONE {
            differs("no morphs", &|b| b.run[RUN_MORPHS] = NONE);
            differs("a target of weight 0", &|b| b.weights[1] = 0.0);
            differs("a weight the frame has not", &|b| b.weights.truncate(1));
        }
    }

    // the threads that write nothing, and a workgroup that starts within the run
    let mesh = &meshes[0];
    let mut later = mesh.clone();
    later.work[3] = 2;
    threads(&mut out, "a workgroup from vertex 2", &later, room, 1, &[0, 1, 2, 63]);
    let untouched: Vec<f32> = (0..room * OUT_VECTORS * 4).map(|k| k as f32 * 0.125 - 3.0).collect();
    assert_eq!(threads(&mut out, "a workgroup past the work", mesh, room, 2, &[0]), untouched);
    later.work[2] = 2;
    assert_eq!(threads(&mut out, "a run past the runs", &later, room, 1, &[0]), untouched);
    threads(&mut out, "outputs with room for one vertex", mesh, OUT as usize + 1, 1, &[0, 1, 2, 3]);
    out.hold("skin.txt");
}
