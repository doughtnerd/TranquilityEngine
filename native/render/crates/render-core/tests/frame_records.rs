//! The frame records (layout revision 15; `scene/records.rs`): what a frame carries behind its settings reaches the
//! frame that reads it, on the page's core and through the worker's packet, and records a frame cannot have refuse it
//! by name. Through the calls the two hosts make.

mod common;

use render_abi::{
    AmbientOcclusion, CloudValues, CookieRect, FrameSettings, GlobalIllumination, IesProfile, MeshField,
    SkyValues, VirtualShadows, WireRecord, FAMILY,
};
use render_core::scene::{packet, records};
use render_core::{frame, Capacities, Core, Status};

/// `record`'s bytes behind `out`'s, on the next multiple of 8.
fn add(out: &mut Vec<u8>, record: &impl WireRecord) {
    out.resize(out.len().next_multiple_of(8), 0);
    out.extend(record.encode());
}

fn capacities() -> Capacities {
    Capacities {
        drawables: 4,
        log_rows: 8,
        views: 2,
        ..Capacities::default()
    }
}

/// Frame `number`'s settings, followed by `records`.
fn settings(number: u32, records: &[u8]) -> FrameSettings {
    FrameSettings {
        frame: number,
        frame_record_bytes: records.len() as u32,
        ..FrameSettings::default()
    }
}

fn occlusion(view: u32) -> AmbientOcclusion {
    AmbientOcclusion {
        view,
        intensity: 2.0,
        ..AmbientOcclusion::default()
    }
}

/// One of each kind (two views' occlusion), each naming `mark`, in an order that is not the kinds'.
fn one_of_each(mark: u32) -> Vec<u8> {
    let mut out = Vec::new();
    // (28 and 188 bytes: the record after each starts past a gap)
    add(&mut out, &CookieRect { row: 3, image: mark, ..CookieRect::default() });
    add(&mut out, &occlusion(7));
    add(&mut out, &SkyValues { bake_version: mark, exposure: 1.5, ..SkyValues::default() });
    add(&mut out, &GlobalIllumination { field_atlas_bytes: mark, ..GlobalIllumination::default() });
    add(&mut out, &IesProfile { row: mark, ..IesProfile::default() });
    add(&mut out, &VirtualShadows { static_pages: mark as u16, ..VirtualShadows::default() });
    add(&mut out, &CloudValues { view_steps: 64, ..CloudValues::default() });
    add(&mut out, &occlusion(9));
    out
}

fn holds(core: &Core, mark: u32) {
    let records = &core.frame.records;
    assert_eq!(records.one::<SkyValues>().map(|sky| (sky.bake_version, sky.exposure)), Some((mark, 1.5)));
    assert_eq!(records.one::<CloudValues>().map(|clouds| clouds.view_steps), Some(64));
    let views: Vec<u32> = records.each::<AmbientOcclusion>().map(|it| it.view).collect();
    assert_eq!(views, [7, 9], "a view's each, in the order they were written");
    assert_eq!(records.one::<VirtualShadows>().map(|it| u32::from(it.static_pages)), Some(mark));
    assert_eq!(records.one::<GlobalIllumination>().map(|it| it.field_atlas_bytes), Some(mark));
    assert_eq!(records.one::<CookieRect>().map(|it| (it.row, it.image)), Some((3, mark)));
    assert_eq!(records.one::<IesProfile>().map(|it| it.row), Some(mark));
}

fn begin(core: &mut Core, number: u32, bytes: &[u8]) -> Status {
    frame::frame_begin_records(core, &capacities(), &settings(number, bytes), bytes)
}

fn pack(core: &mut Core) -> Vec<u8> {
    let mut out = vec![0u8; 1 << 16];
    let length = packet::pack(core, &mut out) as usize;
    assert_ne!(length, 0, "the packet did not fit");
    out.truncate(length);
    out
}

/// The worker's frame: what the packet's frame section holds, then its rows.
fn worker_frame(core: &mut Core, bytes: &[u8]) -> bool {
    let (capacities, settings) = packet::frame_records(bytes).expect("frame records");
    let records = packet::settings_records(bytes).expect("the settings' records");
    assert_eq!(frame::frame_begin_records(core, &capacities, &settings, records), Status::Ok);
    let applied = packet::apply(core, bytes);
    frame::plan(core);
    applied
}

#[test]
fn a_frame_reads_one_of_each_kind_and_the_next_frame_without_them_none() {
    let mut core = common::core();
    assert_eq!(begin(&mut core, 1, &one_of_each(41)), Status::Ok);
    holds(&core, 41);
    frame::plan(&mut core);
    holds(&core, 41);
    assert_eq!(frame::frame_begin(&mut core, &capacities(), &settings(2, &[])), Status::Ok);
    assert!(core.frame.records.one::<SkyValues>().is_none(), "off");
    assert_eq!(core.frame.records.each::<AmbientOcclusion>().count(), 0);
}

#[test]
fn a_packet_carries_the_frames_records_and_a_merged_one_the_newer_frames() {
    let (mut page, mut worker) = (common::core(), common::core());
    assert_eq!(begin(&mut page, 1, &one_of_each(41)), Status::Ok);
    let first = pack(&mut page);
    assert!(worker_frame(&mut worker, &first));
    holds(&worker, 41);

    assert_eq!(begin(&mut page, 2, &one_of_each(42)), Status::Ok);
    let older = pack(&mut page);
    assert_eq!(begin(&mut page, 3, &one_of_each(43)), Status::Ok);
    let newer = pack(&mut page);
    let mut merged = vec![0u8; 1 << 16];
    let length = packet::merge(&mut page, &older, &newer, &mut merged) as usize;
    assert_ne!(length, 0, "the merge failed");
    merged.truncate(length);
    assert!(worker_frame(&mut worker, &merged));
    holds(&worker, 43);

    // a frame without them, whose packet is as long as it was before there were any
    assert_eq!(begin(&mut page, 4, &[]), Status::Ok);
    let none = pack(&mut page);
    assert_eq!(first.len() - none.len(), one_of_each(41).len());
    assert!(worker_frame(&mut worker, &none));
    assert!(worker.frame.records.one::<SkyValues>().is_none());
}

#[test]
fn a_packet_whose_records_are_not_sound_is_dropped_whole() {
    let (mut page, mut worker) = (common::core(), common::core());
    assert_eq!(begin(&mut page, 1, &one_of_each(41)), Status::Ok);
    let good = pack(&mut page);
    let (capacities, settings) = packet::frame_records(&good).unwrap();
    let mut bad = good.clone();
    let at = packet::SETTINGS_AT + FrameSettings::STRIDE as usize;
    bad[at] = 0xee; // the first record's kind
    assert_eq!(frame::frame_begin(&mut worker, &capacities, &FrameSettings { frame_record_bytes: 0, ..settings }), Status::Ok);
    assert!(!packet::apply(&mut worker, &bad));
    assert_eq!(packet::counts(&worker.scene).dropped, 1);
    assert!(packet::apply(&mut worker, &good));
}

/// The words the core says when a frame with `bytes` behind settings that say `said` bytes is refused.
fn refused(said: u32, bytes: &[u8]) -> String {
    let mut core = common::core();
    let settings = FrameSettings {
        frame_record_bytes: said,
        ..settings(1, bytes)
    };
    assert_eq!(frame::frame_begin_records(&mut core, &capacities(), &settings, bytes), Status::BadArgument);
    assert!(core.frame.records.one::<SkyValues>().is_none(), "none of a refused frame's is kept");
    assert_ne!(frame::plan(&mut core).flags & render_core::plan_flags::MEMORY_REFUSED, 0, "the frame is skipped");
    let words = core.frame.results.refused(render_core::refused::TEXT).expect("said by name").to_owned();
    // and once: the next frame's same refusal is the one already said
    frame::frame_begin_records(&mut core, &capacities(), &settings, bytes);
    assert!(core.frame.results.refused(render_core::refused::TEXT + 1).is_none());
    // a sound frame after it is begun
    assert_eq!(begin(&mut core, 3, &one_of_each(1)), Status::Ok);
    words
}

#[test]
fn records_a_frame_cannot_have_refuse_it_by_name() {
    let length = |bytes: &[u8]| bytes.len() as u32;
    let mut unknown = one_of_each(1);
    let at = unknown.len().next_multiple_of(8);
    add(&mut unknown, &occlusion(1));
    unknown[at..at + 2].copy_from_slice(&0x203fu16.to_le_bytes());
    let words = refused(length(&unknown), &unknown);
    assert!(words.contains("of kind 0x203f") && words.contains(&format!("byte {at}")), "{words}");
    // a record that is no frame record: the settings themselves
    let settings = FrameSettings::default().encode();
    assert!(refused(length(&settings), &settings).contains("of kind 0x2001"));

    let mut old = SkyValues::default().encode();
    old[2] = 0xff;
    assert!(refused(length(&old), &old).contains("SkyValues is of layout version 255"));

    let sky = SkyValues::default().encode();
    for cut in [4, sky.len() - 4] {
        assert!(refused(cut as u32, &sky[..cut]).contains("SkyValues at byte 0 ends past"), "{cut}");
    }
    assert!(refused(2, &sky[..2]).contains("ends past"));

    let mut twice = sky.clone();
    add(&mut twice, &SkyValues::default());
    assert!(refused(length(&twice), &twice).contains("a second SkyValues"));

    // the settings and the bytes disagree, either way; and more than there is room for
    assert!(refused(0, &sky).contains("say 0 bytes of records, and there are 280"));
    assert!(refused(280, &[]).contains("say 280 bytes of records, and there are 0"));
    let mut many = Vec::new();
    while many.len() <= records::MOST {
        add(&mut many, &occlusion(1));
    }
    assert!(refused(length(&many), &many).contains(&format!("at most {}", records::MOST)));
}

#[test]
fn every_record_from_the_first_frame_record_on_is_one_a_frame_can_carry() {
    // 26 to 32; 33, a mesh's distance field, is an upload's and no frame's
    let kinds = FAMILY.records.iter().filter(|record| (26..33).contains(&(record.opcode & 0xff)));
    assert_eq!(kinds.count(), 7, "one of each is in `one_of_each`");
    let mut field = Vec::new();
    add(&mut field, &MeshField::default());
    assert!(refused(field.len() as u32, &field).contains("which no frame record has"));
    // the longest frame the plan of S2 counts: the five features, with 32 views' occlusion
    let mut most = one_of_each(1);
    for view in 0..30 {
        add(&mut most, &occlusion(view));
    }
    assert!(most.len() <= records::MOST, "{}", most.len());
    assert_eq!(records::check(most.len() as u32, &most), Ok(()));
}
