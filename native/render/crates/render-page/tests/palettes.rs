//! The page's skin palette arena (task W12b) as the host's writer (`Palettes.ts`) finds it: none before a frame asks for
//! joints, then the header and the bind pose, and a growth that keeps what was written.

use render_abi::{Capacities, FrameSettings, Status};
use render_page::Page;

fn begin(page: &mut Page, joints: u32) -> Status {
    page.frame_begin(
        &Capacities {
            palette_joints: joints,
            ..Capacities::default()
        },
        &FrameSettings::default(),
    )
}

fn floats(page: &mut Page, joints: usize) -> &mut [f32] {
    // SAFETY: the block holds the joints the last frame began with.
    unsafe { std::slice::from_raw_parts_mut(page.palette_ptr(), joints * 12) }
}

const IDENTITY: [f32; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

#[test]
fn the_arena_holds_the_header_and_the_palettes_and_a_growth_keeps_them() {
    let mut page = Page::new();
    assert_eq!(begin(&mut page, 0), Status::Ok);
    assert!(page.palette_ptr().is_null());

    assert_eq!(begin(&mut page, 3), Status::Ok);
    let block = floats(&mut page, 3);
    assert_eq!(block[0].to_bits(), 3, "the header names the joints");
    assert_eq!(block[12..24], IDENTITY);
    block[24..36].copy_from_slice(&[7.0; 12]);

    assert_eq!(begin(&mut page, 90), Status::Ok);
    let block = floats(&mut page, 90);
    assert_eq!(block[0].to_bits(), 90);
    assert_eq!(block[24..36], [7.0; 12], "what the host wrote stays");
    assert_eq!(block[89 * 12..], IDENTITY);

    assert_eq!(begin(&mut page, 2), Status::Ok);
    assert_eq!(floats(&mut page, 1)[0].to_bits(), 90, "it never shrinks");
}

#[test]
fn more_joints_than_an_address_space_holds_are_refused_and_the_arena_is_as_it_was() {
    let mut page = Page::new();
    assert_eq!(begin(&mut page, 4), Status::Ok);
    assert_eq!(begin(&mut page, u32::MAX), Status::MemoryRefused);
    assert_eq!(floats(&mut page, 1)[0].to_bits(), 4);
}
