use vis_cull::{Casters, Size};

fn place(c: &mut Casters, n: usize, i: usize, at: [f32; 3], half: f32, owner: u32) {
    for a in 0..3 {
        c.boxes[a * n + i] = at[a] - half;
        c.boxes[(a + 3) * n + i] = at[a] + half;
    }
    c.owners[i] = owner;
}

/// Points with x from -5 to 5.
const SLAB: [f32; 8] = [1.0, 0.0, 0.0, 5.0, -1.0, 0.0, 0.0, 5.0];

#[test]
fn keeps_the_boxes_that_reach_inside_every_plane() {
    let mut c = Casters::default();
    c.reserve(9, 9);
    for i in 0..9 {
        place(&mut c, 9, i, [i as f32 * 2.0 - 8.0, 0.0, 0.0], 0.5, 0);
    }
    c.cull(0, 9, &SLAB, None);
    assert_eq!(c.inside(0), [0, 0, 1, 1, 1, 1, 1, 0, 0]);
}

#[test]
fn leaves_out_casters_too_small_to_see() {
    let mut c = Casters::default();
    c.reserve(2, 2);
    place(&mut c, 2, 0, [0.0, 0.0, 100.0], 0.1, 0);
    place(&mut c, 2, 1, [0.0, 0.0, 100.0], 10.0, 0);
    let size = Size {
        eye: [0.0; 3],
        threshold: 0.01,
    };
    c.cull(0, 2, &SLAB, Some(size));
    assert_eq!(c.inside(0), [0, 1]);
}

#[test]
fn numbers_only_the_owners_whose_casters_came_or_went() {
    let mut c = Casters::default();
    c.reserve(3, 3);
    for i in 0..3 {
        place(&mut c, 3, i, [0.0; 3], 0.5, i as u32);
    }
    c.cull(0, 3, &SLAB, None);
    let first = c.versions(0).to_vec();
    c.cull(0, 3, &SLAB, None);
    assert_eq!(c.versions(0), first);
    place(&mut c, 3, 1, [20.0, 0.0, 0.0], 0.5, 1);
    c.cull(0, 3, &SLAB, None);
    let changed: Vec<bool> = c
        .versions(0)
        .iter()
        .zip(&first)
        .map(|(a, b)| a != b)
        .collect();
    assert_eq!(changed, [false, true, false]);
    // Another query has its own answer.
    c.cull(1, 3, &[1.0, 0.0, 0.0, -10.0], None);
    assert_eq!(c.inside(1), [0, 1, 0]);
    assert_eq!(c.inside(0), [1, 0, 1]);
    assert_eq!((c.counts(0), c.counts(1)), (&[1, 0, 1][..], &[0, 1, 0][..]));
}
