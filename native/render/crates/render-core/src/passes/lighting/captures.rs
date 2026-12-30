//! The captures' part of the row: how many records of each kind the buffer `captures` holds this frame, and where each
//! kind starts. The records are the maker's of the buffer (`graph::names::CAPTURES`): the probes' and the probe
//! volumes' task D13b's, the planar ones' D13c's, the cookies' D9b's. They stand in the order of [`Captures`]' members,
//! each kind's together.

use render_shader::lighting::{flag, LightingRow};

/// Records in `captures` this frame. [`Default`]: none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Captures {
    pub probes: u32,
    pub planar: u32,
    pub volumes: u32,
    pub cookies: u32,
}

/// Writes the counts, the first record of each kind, and the flags of the kinds there are.
pub(super) fn pack(row: &mut LightingRow, captures: &Captures) {
    let Captures { probes, planar, volumes, cookies } = *captures;
    row.captures = [probes, planar, volumes, cookies];
    let mut first = 0;
    for (out, count) in row.capture_first.iter_mut().zip(row.captures) {
        *out = first;
        first += count;
    }
    for (count, bit) in
        [(probes, flag::CAPTURES), (volumes, flag::PROBE_VOLUMES), (cookies, flag::COOKIES)]
    {
        if count != 0 {
            row.counts[0] |= bit;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kinds_records_follow_the_kinds_before_it_and_a_kind_with_none_has_no_flag() {
        let mut row = LightingRow::NONE;
        pack(&mut row, &Captures::default());
        assert_eq!(row, LightingRow::NONE);
        pack(&mut row, &Captures { probes: 3, planar: 2, volumes: 0, cookies: 5 });
        assert_eq!(row.captures, [3, 2, 0, 5]);
        assert_eq!(row.capture_first, [0, 3, 5, 5]);
        assert_eq!(row.counts[0], flag::CAPTURES | flag::COOKIES);
    }
}
