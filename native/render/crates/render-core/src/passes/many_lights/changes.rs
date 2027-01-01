//! Which lights went and which came since the views were last lit (`src/engine/render/manyLights/lightChanges.ts`): what
//! the filter takes out of a pixel's history and puts into it, so that a light the host took away is gone from the
//! picture in the frame it goes, and one that did not change keeps its history.
//!
//! A light that changed is one that went and one that came. Rows are matched by what they say of the light's light,
//! wherever they stand in the table: a light's row moves when one before it goes. Its shadow maps' row and how strongly
//! it lights the fog are not part of it.

use alloc::vec::Vec;

use render_device::{Device, DeviceResult};

use super::table::WORDS;
use crate::gpu::PooledBuffer;
use crate::kernels::lights::layout::{light, light_flags, MAX_CHANGES, NONE};
use crate::passes::scene::{bytes_of, room};

const MOST: usize = MAX_CHANGES as usize;
/// The chains' heads are a power of two of them, and this many at least.
const HEADS: usize = 64;

/// Word `word` of `row`, as far as it is of the light's light.
fn lit(row: &[u32], word: usize) -> u32 {
    const FLAGS: u32 = ((1 << light_flags::FOG_SHIFT) - 1) & !light_flags::VIRTUAL_MAP;
    match word as u32 {
        light::FLAGS => row[word] & FLAGS,
        light::VIRTUAL_MAP => NONE,
        _ => row[word],
    }
}

fn same(a: &[u32], b: &[u32]) -> bool {
    (0..WORDS).all(|word| lit(a, word) == lit(b, word))
}

fn hash(row: &[u32]) -> usize {
    (0..WORDS).fold(0x811c_9dc5u32, |hash, word| (hash ^ lit(row, word)).wrapping_mul(0x0100_0193) ^ hash >> 15) as usize
}

/// How many lights went and how many came.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Told {
    pub gone: u32,
    pub came: u32,
}

/// The lights of the last frame that was lit, and what changed since.
#[derive(Debug, Default)]
pub struct Changes {
    before: Vec<u32>,
    gone: Vec<u32>,
    came: Vec<u32>,
    /// The rows before by their hash: each chain's first row and each row's next, plus one (0: none).
    heads: Vec<u32>,
    nexts: Vec<u32>,
}

impl Changes {
    /// Room for `lights` lights; false when memory was refused.
    pub fn reserve(&mut self, lights: usize) -> bool {
        room(&mut self.before, lights * WORDS)
            && room(&mut self.gone, MOST * WORDS)
            && room(&mut self.came, MOST * WORDS)
            && room(&mut self.heads, lights.next_power_of_two().max(HEADS))
            && room(&mut self.nexts, lights)
    }

    /// Finds what changed since the call before to `now`, the rows of a frame's table. Allocates nothing past the room.
    pub fn find(&mut self, now: &[u32]) -> Told {
        self.gone.clear();
        self.came.clear();
        if now != self.before {
            self.compare(now);
            self.before.clear();
            self.before.extend_from_slice(now);
        }
        Told { gone: (self.gone.len() / WORDS) as u32, came: (self.came.len() / WORDS) as u32 }
    }

    fn compare(&mut self, now: &[u32]) {
        let before = &self.before;
        let of = |rows: &[u32]| rows.len() / WORDS;
        let old = |row: usize| &before[row * WORDS..][..WORDS];
        let new = |row: usize| &now[row * WORDS..][..WORDS];
        // what both begin with and what both end with did not change
        let least = of(before).min(of(now));
        let first = (0..least).take_while(|&row| same(old(row), new(row))).count();
        let (olds, news) = (of(before), of(now));
        let last = (1..=least - first).take_while(|&row| same(old(olds - row), new(news - row))).count();
        let heads = olds.next_power_of_two().max(HEADS);
        let head = |row: &[u32]| hash(row) & (heads - 1);
        self.heads.clear();
        self.heads.resize(heads, 0);
        self.nexts.clear();
        self.nexts.resize(olds, 0);
        for row in first..olds - last {
            let head = &mut self.heads[head(old(row))];
            self.nexts[row] = core::mem::replace(head, row as u32 + 1);
        }
        let put = |rows: &mut Vec<u32>, row: &[u32]| {
            if rows.len() < MOST * WORDS {
                rows.extend_from_slice(row);
            }
        };
        // a light that is still there is taken out of its chain: what stays in them went
        for row in first..news - last {
            let row = new(row);
            let head = head(row);
            let (mut from, mut at) = (0, self.heads[head] as usize);
            while at != 0 && !same(old(at - 1), row) {
                (from, at) = (at, self.nexts[at - 1] as usize);
            }
            if at == 0 {
                put(&mut self.came, row);
            } else if from == 0 {
                self.heads[head] = self.nexts[at - 1];
            } else {
                self.nexts[from - 1] = self.nexts[at - 1];
            }
        }
        for &head in &self.heads {
            let mut at = head as usize;
            while at != 0 {
                put(&mut self.gone, old(at - 1));
                at = self.nexts[at - 1] as usize;
            }
        }
    }

    /// Writes into `buffer` the rows of the lights that went, then from row `MAX_CHANGES` on those of the ones that came.
    pub fn write<D: Device>(&self, device: &mut D, buffer: PooledBuffer) -> DeviceResult<()> {
        for (first, rows) in [(0, &self.gone), (MOST, &self.came)] {
            if !rows.is_empty() {
                device.buffer_write(buffer.id, (first * WORDS * 4) as u64, bytes_of(rows))?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec;

    use super::*;

    /// A light at each of `at`, each word of its row another.
    fn rows(at: &[u32]) -> Vec<u32> {
        at.iter().flat_map(|&at| (0..WORDS as u32).map(move |word| at * 100 + word)).collect()
    }

    fn changes(room: usize) -> Changes {
        let mut changes = Changes::default();
        assert!(changes.reserve(room));
        changes
    }

    /// The lights that went and came from `was` to `now`.
    fn told(was: &[u32], now: &[u32]) -> [Vec<u32>; 2] {
        let mut changes = changes(was.len().max(now.len()));
        changes.find(&rows(was));
        let told = changes.find(&rows(now));
        let places = [&changes.gone, &changes.came].map(|rows| {
            let mut places: Vec<_> = rows.chunks_exact(WORDS).map(|row| row[0] / 100).collect();
            places.sort_unstable();
            places
        });
        assert_eq!([told.gone, told.came], [0, 1].map(|at| places[at].len() as u32));
        places
    }

    #[test]
    fn lights_that_went_and_came_are_told_wherever_they_stood() {
        assert_eq!(told(&[1, 2, 3, 4], &[1, 3]), [vec![2, 4], vec![]]);
        assert_eq!(told(&[2], &[1, 2, 3, 4]), [vec![], vec![1, 3, 4]]);
        assert_eq!(told(&[1, 2, 3], &[]), [vec![1, 2, 3], vec![]]);
        assert_eq!(told(&[1, 2, 3, 4], &[4, 2, 1, 3]), [vec![], vec![]]);
        assert_eq!(told(&[1, 2, 3, 4], &[1, 7, 8, 4]), [vec![2, 3], vec![7, 8]]);
        assert_eq!(told(&[5, 5, 6], &[5, 6]), [vec![5], vec![]]);
    }

    #[test]
    fn a_lights_maps_and_its_share_of_the_fog_are_no_change_of_it() {
        let was = rows(&[1, 2]);
        let mut now = was.clone();
        now[light::VIRTUAL_MAP as usize] += 1;
        now[light::FLAGS as usize] ^= light_flags::VIRTUAL_MAP | 5 << light_flags::FOG_SHIFT;
        let mut changes = changes(2);
        changes.find(&was);
        assert_eq!(changes.find(&now), Told::default());
        now[light::FLAGS as usize] ^= light_flags::CASTS_SHADOWS;
        assert_eq!(changes.find(&now), Told { gone: 1, came: 1 });
        assert_eq!(changes.find(&now), Told::default(), "once");
    }

    #[test]
    fn no_more_are_told_than_there_is_room_for() {
        let (was, now): (Vec<_>, Vec<_>) = ((0..400).collect(), (400..800).collect());
        assert_eq!(told(&was, &now).map(|rows| rows.len()), [MOST; 2]);
    }
}
