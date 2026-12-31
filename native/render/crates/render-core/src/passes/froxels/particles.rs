//! The fog's particles (ADR 0675's volumetric particle output; CM4, task D12a), and which a froxel has to ask: each
//! square of eight by eight columns lists the ones it may meet, the nearest first (`binSpheres` of
//! `src/engine/render/volumetricGrid.ts`). Pure functions over the caller's lists.

use alloc::vec::Vec;

use crate::passes::kinds::screen_pass::Lens;

/// The columns a tile covers each way, the most particles it lists, and the most a view draws: the nearest.
const TILE_COLUMNS: u32 = 8;
const TILE_MOST: usize = 32;
const VIEW_MOST: usize = 1024;
/// The words of a tile's list and of a particle's record (`fog/media.wgsl`).
const TILE_WORDS: usize = TILE_MOST;
const PARTICLE_WORDS: usize = 12;

/// A ball of fog: `density * (1 - (r / radius)²) ^ falloff` a metre at `r` from its centre.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Particle {
    /// Origin-relative, metres.
    pub centre: [f32; 3],
    pub radius: f32,
    /// Linear; what tints the fog's own colour.
    pub colour: [f32; 3],
    pub density: f32,
    pub falloff: f32,
}

/// The grid of a view, for its particles: how it sees, the depths the slices begin and end at, and the columns and rows
/// its rectangle is wide and high, with their shares.
#[derive(Clone, Copy, Debug)]
pub struct Seen<'a> {
    pub lens: &'a Lens,
    pub range: [f32; 2],
    pub across: [f32; 2],
}

/// Adds the lists of the view's tiles to `words` and then a record for each particle some tile lists, and says how many
/// words the lists are. `None`, and nothing added, where no particle is in the grid or memory was refused. `order` is
/// scratch.
pub fn bin(particles: &[Particle], seen: Seen<'_>, order: &mut Vec<(f32, u32)>, words: &mut Vec<u32>) -> Option<usize> {
    let tiles = seen.across.map(|side| (libm::ceilf(side).max(1.0) as u32).div_ceil(TILE_COLUMNS) as usize);
    let lists = tiles[0] * tiles[1] * TILE_WORDS;
    let first = words.len();
    let most = lists + particles.len().min(VIEW_MOST) * PARTICLE_WORDS;
    order.clear();
    if particles.is_empty() || order.try_reserve(particles.len()).is_err() || words.try_reserve(most).is_err() {
        return None;
    }
    let view = &seen.lens.view;
    let placed = |p: &Particle| -> [f32; 3] {
        let [x, y, z] = p.centre;
        core::array::from_fn(|row| view[row] * x + view[4 + row] * y + view[8 + row] * z + view[12 + row])
    };
    for (at, particle) in particles.iter().enumerate() {
        let [x, y, z] = placed(particle);
        let radius = particle.radius;
        let there = radius > 0.0 && particle.density > 0.0;
        if there && z + radius >= seen.range[0] && z - radius <= seen.range[1] {
            order.push(((libm::sqrtf(x * x + y * y + z * z) - radius).max(0.0), at as u32));
        }
    }
    order.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    words.resize(first + lists, 0);
    let mut kept = 0;
    for &(_, at) in order.iter() {
        if kept == VIEW_MOST {
            break;
        }
        let particle = &particles[at as usize];
        let Some([from, to]) = columns(placed(particle), particle.radius, &seen) else {
            continue;
        };
        let tile = |column: f32, axis: usize| ((column / TILE_COLUMNS as f32) as usize).min(tiles[axis] - 1);
        let mut listed = false;
        for y in tile(from[1], 1)..=tile(to[1], 1) {
            for x in tile(from[0], 0)..=tile(to[0], 0) {
                let list = first + (y * tiles[0] + x) * TILE_WORDS;
                let list = &mut words[list..list + TILE_WORDS];
                if let Some(free) = list.iter_mut().find(|named| **named == 0) {
                    *free = kept as u32 + 1;
                    listed = true;
                }
            }
        }
        if listed {
            let ([x, y, z], [r, g, b]) = (particle.centre, particle.colour);
            let falloff = particle.falloff.max(0.0);
            let record = [x, y, z, particle.radius, r, g, b, particle.density, falloff, 0.0, 0.0, 0.0];
            words.extend(record.map(f32::to_bits));
            kept += 1;
        }
    }
    if kept == 0 {
        words.truncate(first);
        return None;
    }
    Some(lists)
}

/// The columns and rows a ball at `centre` in view space may cover, from and to; `None` off the screen. A ball that
/// reaches the camera's plane may cover them all; of another, the corners of its box hold its picture.
fn columns(centre: [f32; 3], radius: f32, seen: &Seen<'_>) -> Option<[[f32; 2]; 2]> {
    let p = &seen.lens.projection;
    let (mut from, mut to) = ([0.0f32; 2], [1.0f32; 2]);
    if seen.lens.is_orthographic() || centre[2] - radius > 1e-3 {
        (from, to) = ([f32::INFINITY; 2], [f32::NEG_INFINITY; 2]);
        for corner in 0..8 {
            let at: [f32; 3] =
                core::array::from_fn(|axis| centre[axis] + if corner >> axis & 1 == 1 { radius } else { -radius });
            let clip = |row: usize| p[row] * at[0] + p[4 + row] * at[1] + p[8 + row] * at[2] + p[12 + row];
            let share = [0.5 + 0.5 * clip(0) / clip(3), 0.5 - 0.5 * clip(1) / clip(3)];
            for axis in 0..2 {
                from[axis] = from[axis].min(share[axis]);
                to[axis] = to[axis].max(share[axis]);
            }
        }
    }
    if (0..2).any(|axis| to[axis] < 0.0 || from[axis] > 1.0) {
        return None;
    }
    let column = |share: [f32; 2]| core::array::from_fn(|axis| share[axis].clamp(0.0, 1.0) * seen.across[axis]);
    Some([column(from), column(to)])
}

#[cfg(test)]
mod tests {
    //! The cases of `src/engine/tests/volumetricGrid.test.ts`, "binning fog particle spheres".
    use super::*;
    use alloc::vec;

    const COLUMNS: [f32; 2] = [32.0, 16.0];

    /// A camera at the origin that looks along +Z: 90 degrees high and 16 to 9 wide, or 20 metres each way.
    fn lens(orthographic: bool) -> Lens {
        let mut view = [0.0; 16];
        for axis in 0..4 {
            view[axis * 5] = 1.0;
        }
        let mut projection = [0.0; 16];
        if orthographic {
            (projection[0], projection[5], projection[10], projection[15]) = (0.1, 0.1, 0.01, 1.0);
        } else {
            (projection[0], projection[5], projection[10], projection[11]) = (9.0 / 16.0, 1.0, 1.0, 1.0);
        }
        Lens { view, projection, near: 0.1, far: 100.0 }
    }

    fn ball(x: f32, y: f32, z: f32, radius: f32) -> Particle {
        Particle { centre: [x, y, z], radius, colour: [1.0, 0.5, 0.25], density: 2.0, falloff: 1.5 }
    }

    /// The names on each of the eight tiles' lists, and the kept particles' depths.
    fn binned(particles: &[Particle], orthographic: bool) -> Option<(Vec<Vec<u32>>, Vec<f32>)> {
        let lens = lens(orthographic);
        let seen = Seen { lens: &lens, range: [0.1, 50.0], across: COLUMNS };
        let mut words = vec![7; 4];
        let lists = bin(particles, seen, &mut Vec::new(), &mut words)?;
        assert_eq!((lists, &words[..4]), (8 * 32, &[7; 4][..]));
        let (lists, records) = words[4..].split_at(lists);
        let lists = lists.chunks(32).map(|list| list.iter().copied().take_while(|&named| named != 0).collect());
        let depths = records.chunks(12).map(|record| f32::from_bits(record[2]));
        Some((lists.collect(), depths.collect()))
    }

    #[test]
    fn a_ball_is_listed_where_its_picture_is_and_its_record_is_whole() {
        let (lists, _) = binned(&[ball(0.0, 0.0, 20.0, 0.5)], false).unwrap();
        let on: Vec<usize> = (0..8).filter(|&tile| !lists[tile].is_empty()).collect();
        assert_eq!(on, [1, 2, 5, 6], "the middle of four across and two down");
        // up and to the right: the first row's last tile
        let (lists, _) = binned(&[ball(28.0, 14.0, 20.0, 0.5)], false).unwrap();
        let on: Vec<usize> = (0..8).filter(|&tile| !lists[tile].is_empty()).collect();
        assert_eq!(on, [3]);

        let lens = lens(false);
        let seen = Seen { lens: &lens, range: [0.1, 50.0], across: COLUMNS };
        let mut words = Vec::new();
        let lists = bin(&[ball(1.0, 2.0, 20.0, 3.0)], seen, &mut Vec::new(), &mut words).unwrap();
        let record: Vec<f32> = words[lists..].iter().map(|&word| f32::from_bits(word)).collect();
        assert_eq!(record, [1.0, 2.0, 20.0, 3.0, 1.0, 0.5, 0.25, 2.0, 1.5, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn a_ball_before_the_slices_past_them_or_off_the_screen_is_not_kept() {
        for (x, z) in [(0.0, -5.0), (0.0, 60.0), (100.0, 20.0), (-100.0, 20.0)] {
            assert_eq!(binned(&[ball(x, 0.0, z, 1.0)], false), None, "{x} {z}");
        }
        assert_eq!(binned(&[], false), None);
        assert_eq!(binned(&[ball(0.0, 0.0, 20.0, 0.0)], false), None);
        assert!(binned(&[ball(0.0, 0.0, 50.5, 1.0)], false).is_some());
    }

    #[test]
    fn a_ball_about_the_camera_is_on_every_list() {
        let (lists, _) = binned(&[ball(0.0, 0.0, 0.0, 3.0)], false).unwrap();
        assert!(lists.iter().all(|list| list == &[1]));
    }

    #[test]
    fn a_full_list_keeps_the_nearest_and_what_no_list_has_is_not_kept() {
        let stacked: Vec<Particle> = (0..40).map(|at| ball(3.0, 3.0, 45.0 - at as f32, 0.1)).collect();
        let (lists, depths) = binned(&stacked, false).unwrap();
        assert!(lists.iter().all(|list| list.len() <= 32));
        assert!(depths.windows(2).all(|two| two[0] < two[1]), "the nearest first: {depths:?}");
        assert_eq!(depths[0], 6.0);
        let many: Vec<Particle> = (0..1500).map(|at| ball(0.0, 0.0, 10.0 + at as f32 * 0.01, 9.0)).collect();
        assert_eq!(binned(&many, false).unwrap().1.len(), 32);
    }

    #[test]
    fn an_orthographic_view_lists_by_place_alone() {
        let (lists, _) = binned(&[ball(9.5, 0.0, 20.0, 0.2)], true).unwrap();
        let on: Vec<usize> = (0..8).filter(|&tile| !lists[tile].is_empty()).collect();
        assert_eq!(on, [3, 7]);
        // it does not grow as it nears
        assert_eq!(binned(&[ball(9.5, 0.0, 0.3, 0.2)], true).unwrap().0, lists);
    }
}
