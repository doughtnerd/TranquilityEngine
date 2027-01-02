//! `plan_views` equals the engine's `planFrame()` and `cameraView()` (task B16's acceptance): every case of
//! `native/render/testdata/views/vectors.txt`, written by `generate.mjs` from the real TypeScript, is planned through the
//! export's body (`plan_block`) into a view table, and each row must hold what the vectors say, the matrices and planes
//! to the bit. Also: the view ids the planner keeps from call to call, and what it never writes.

use render_abi::tables::view_request_flags;
use render_abi::{FrameSettings, Status, View, ViewRequest, WireRecord};
use render_plan::views::{block_bytes, plan_block, ViewPlanner, OUTCOME_BYTES};

const VECTORS: &str = include_str!("../../../testdata/views/vectors.txt");

/// The tokens of one line, read label by label.
struct Line<'a> {
    tokens: Vec<&'a str>,
    at: usize,
}

impl<'a> Line<'a> {
    fn new(line: &'a str) -> Self {
        Line {
            tokens: line.split_whitespace().collect(),
            at: 1,
        }
    }

    /// The `n` tokens after `label`, which must come next.
    fn take(&mut self, label: &str, n: usize) -> &[&'a str] {
        assert_eq!(
            self.tokens.get(self.at),
            Some(&label),
            "expected `{label}` in {:?}",
            self.tokens
        );
        let from = self.at + 1;
        self.at = from + n;
        &self.tokens[from..from + n]
    }

    fn word(&mut self, label: &str) -> &'a str {
        self.take(label, 1)[0]
    }

    fn int(&mut self, label: &str) -> u32 {
        self.word(label)
            .parse()
            .unwrap_or_else(|_| panic!("`{label}` is not a number"))
    }

    fn f32s<const N: usize>(&mut self, label: &str) -> [f32; N] {
        let mut out = [0.0; N];
        for (o, t) in out.iter_mut().zip(self.take(label, N)) {
            *o = f32::from_bits(u32::from_str_radix(t, 16).unwrap());
        }
        out
    }

    fn f32(&mut self, label: &str) -> f32 {
        self.f32s::<1>(label)[0]
    }
}

struct Expected {
    key: u32,
    kind: u8,
    flags: u16,
    width: u16,
    height: u16,
    near: f32,
    far: f32,
    fov: f32,
    rect: [f32; 4],
    clear: [f32; 4],
    backdrop: [f32; 4],
    post: u32,
    layer: u32,
    vp: [f32; 16],
    planes: [f32; 24],
}

struct Case {
    name: String,
    capacity: u32,
    settings: FrameSettings,
    requests: Vec<(bool, ViewRequest)>,
    status: Status,
    counts: [u32; 3],
    views: Vec<Expected>,
}

fn cases() -> Vec<Case> {
    let mut out = Vec::new();
    let mut case: Option<Case> = None;
    for line in VECTORS.lines() {
        let head = line.split_whitespace().next().unwrap_or("");
        let mut l = Line::new(line);
        match head {
            "case" => {
                case = Some(Case {
                    name: l.tokens[1].to_string(),
                    capacity: 0,
                    settings: FrameSettings::default(),
                    requests: Vec::new(),
                    status: Status::Ok,
                    counts: [0; 3],
                    views: Vec::new(),
                })
            }
            "capacity" => case.as_mut().unwrap().capacity = l.tokens[1].parse().unwrap(),
            "frame" => {
                let s = &mut case.as_mut().unwrap().settings;
                s.flags = l.int("flags");
                s.clear_color = l.f32s("clear");
                s.fog_flags = l.int("fog_flags") as u8;
                s.fog_color = l.f32s("fog_color");
                s.fog_distance[3] = l.f32("fog_amount");
            }
            "request" => {
                l.at = 2;
                let ok = l.tokens[1] == "ok";
                let r = ViewRequest {
                    key_hash: l.int("key"),
                    owner: l.int("owner"),
                    target: l.int("target"),
                    post: l.int("post"),
                    layer_mask: l.int("layer"),
                    kind: l.int("kind") as u8,
                    projection: l.int("projection") as u8,
                    flags: l.int("flags") as u16,
                    target_width: l.int("tw") as u16,
                    target_height: l.int("th") as u16,
                    depth: l.f32("depth"),
                    aspect: l.f32("aspect"),
                    fov_y: l.f32("fov"),
                    ortho_size: l.f32("ortho"),
                    near: l.f32("near"),
                    far: l.f32("far"),
                    rect: l.f32s("rect"),
                    background: l.f32s("background"),
                    world: l.f32s("world"),
                    // revision 8's fields: planFrame() has no such inputs, the vectors none
                    ..ViewRequest::default()
                };
                case.as_mut().unwrap().requests.push((ok, r));
            }
            "expect" => {
                let c = case.as_mut().unwrap();
                match l.word("status") {
                    "ok" => {
                        c.status = Status::Ok;
                        c.counts = [l.int("views"), l.int("left_out"), l.int("refused")];
                    }
                    "bad_argument" => c.status = Status::BadArgument,
                    other => panic!("status {other}"),
                }
            }
            "view" => {
                let v = Expected {
                    key: l.int("key"),
                    kind: l.int("kind") as u8,
                    flags: l.int("flags") as u16,
                    width: l.int("width") as u16,
                    height: l.int("height") as u16,
                    near: l.f32("near"),
                    far: l.f32("far"),
                    fov: l.f32("fov"),
                    rect: l.f32s("rect"),
                    clear: l.f32s("clear"),
                    backdrop: l.f32s("backdrop"),
                    post: l.int("post"),
                    layer: l.int("layer"),
                    vp: l.f32s("vp"),
                    planes: l.f32s("planes"),
                };
                case.as_mut().unwrap().views.push(v);
            }
            "end" => out.push(case.take().unwrap()),
            _ => {}
        }
    }
    assert!(case.is_none(), "a case without its end");
    out
}

/// A view table of `capacity` rows over memory of its own, every byte set to `fill` first.
struct Table {
    _block: Vec<Align>,
    views: View,
}

#[repr(C, align(64))]
#[derive(Clone, Copy)]
struct Align([u8; 64]);

fn table(capacity: u32, fill: u8) -> Table {
    let bytes = View::block_bytes(capacity) as usize;
    let mut block = vec![Align([fill; 64]); bytes / 64 + 1];
    // SAFETY: the block holds `block_bytes(capacity)` bytes on a 64-byte boundary and lives as long as the accessor.
    let views = unsafe { View::from_block(block.as_mut_ptr().cast(), capacity) };
    Table {
        _block: block,
        views,
    }
}

fn requests_block(requests: &[(bool, ViewRequest)]) -> Vec<u8> {
    let mut block = vec![0xcd; block_bytes(requests.len() as u32).unwrap()];
    for (i, (ok, r)) in requests.iter().enumerate() {
        let at = i * ViewRequest::STRIDE as usize;
        r.encode_into(&mut block[at..at + ViewRequest::STRIDE as usize])
            .unwrap();
        if !ok {
            // another record's opcode: not a ViewRequest
            block[at] ^= 0x7f;
        }
    }
    block
}

fn bits<const N: usize>(a: &[f32; N]) -> [u32; N] {
    a.map(f32::to_bits)
}

fn read_u32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

#[test]
fn every_case_equals_plan_frame_and_camera_view() {
    let cases = cases();
    assert_eq!(cases.len(), 20, "the vectors hold every case");
    let mut rows_checked = 0;
    for case in &cases {
        let name = &case.name;
        let t = table(case.capacity, 0xab);
        let mut block = requests_block(&case.requests);
        let n = case.requests.len() as u32;
        let mut planner = ViewPlanner::default();
        let status = plan_block(&mut planner, &mut block, n, &case.settings, &[], &t.views);
        assert_eq!(status, case.status, "{name}: status");
        let outcome = n as usize * ViewRequest::STRIDE as usize;
        let counts = [
            read_u32(&block, outcome),
            read_u32(&block, outcome + 4),
            read_u32(&block, outcome + 8),
        ];
        assert_eq!(
            counts, case.counts,
            "{name}: views, left out, refused (after the requests in the block)"
        );
        assert_eq!(
            case.views.len() as u32,
            case.counts[0],
            "{name}: the vectors list every row"
        );

        let v = &t.views;
        // SAFETY: the table's own columns, read after the call that wrote them.
        unsafe {
            let ids = v.column(View::view_id);
            for (row, want) in case.views.iter().enumerate() {
                let at = format!("{name}: row {row}");
                assert_eq!(
                    v.column(View::key_hash)[row],
                    want.key,
                    "{at}: key_hash (the view's order)"
                );
                assert_eq!(v.column(View::kind)[row], want.kind, "{at}: kind");
                assert_eq!(v.column(View::flags)[row], want.flags, "{at}: flags");
                assert_eq!(
                    (v.column(View::width)[row], v.column(View::height)[row]),
                    (want.width, want.height),
                    "{at}: drawn size"
                );
                assert_eq!(
                    v.column(View::near)[row].to_bits(),
                    want.near.to_bits(),
                    "{at}: near"
                );
                assert_eq!(
                    v.column(View::far)[row].to_bits(),
                    want.far.to_bits(),
                    "{at}: far"
                );
                assert_eq!(
                    v.column(View::fov_y)[row].to_bits(),
                    want.fov.to_bits(),
                    "{at}: fov_y"
                );
                assert_eq!(
                    bits(&v.column(View::rect)[row]),
                    bits(&want.rect),
                    "{at}: rect"
                );
                assert_eq!(
                    bits(&v.column(View::clear)[row]),
                    bits(&want.clear),
                    "{at}: clear"
                );
                assert_eq!(
                    bits(&v.column(View::backdrop)[row]),
                    bits(&want.backdrop),
                    "{at}: backdrop"
                );
                assert_eq!(v.column(View::post)[row], want.post, "{at}: post");
                assert_eq!(
                    bits(&v.column(View::view_projection)[row]),
                    bits(&want.vp),
                    "{at}: view_projection, to the bit"
                );
                assert_eq!(
                    bits(&v.column(View::planes)[row]),
                    bits(&want.planes),
                    "{at}: planes, to the bit"
                );
                assert_eq!(v.column(View::dr_scale)[row], 1.0, "{at}: dr_scale");
                assert_eq!(v.column(View::jitter)[row], [0.0, 0.0], "{at}: jitter");
                assert_eq!(v.column(View::cascade_count)[row], 0, "{at}: cascade_count");
                // The pass writer's layer mask is the request's, found by the row's key.
                let request = case
                    .requests
                    .iter()
                    .find(|(_, r)| r.key_hash == want.key)
                    .unwrap()
                    .1;
                assert_eq!(
                    request.layer_mask, want.layer,
                    "{at}: layer mask of the row's request"
                );
                // The core's own columns are not the planner's.
                assert_eq!(
                    v.column(View::draws_per_queue)[row],
                    [0xabab_abab; 8],
                    "{at}: draws_per_queue untouched"
                );
                assert_eq!(
                    v.column(View::lod_counts)[row],
                    [0xabab_abab; 4],
                    "{at}: lod_counts untouched"
                );
                // An id of its own, index in the low 22 bits from 1.
                assert_ne!(ids[row] & 0x3f_ffff, 0, "{at}: view_id");
                assert!(!ids[..row].contains(&ids[row]), "{at}: view_id is its own");
                // projection × view_matrix is view_projection: exact in f64 before rounding, so within f32 rounding here.
                let (p, m, vp) = (
                    v.column(View::projection)[row],
                    v.column(View::view_matrix)[row],
                    v.column(View::view_projection)[row],
                );
                for c in 0..4 {
                    for r in 0..4 {
                        let product: f64 = (0..4)
                            .map(|k| p[k * 4 + r] as f64 * m[c * 4 + k] as f64)
                            .sum();
                        let want = vp[c * 4 + r] as f64;
                        let scale = (0..4)
                            .map(|k| (p[k * 4 + r] as f64 * m[c * 4 + k] as f64).abs())
                            .sum::<f64>()
                            .max(1e-30);
                        assert!((product - want).abs() <= scale * 3e-7, "{at}: (projection × view)[{c}][{r}] = {product}, view_projection {want}");
                    }
                }
                rows_checked += 1;
            }
            // No row past the last written.
            let written = case.counts[0] as usize;
            if written < case.capacity as usize {
                assert_eq!(
                    v.column(View::key_hash)[written],
                    0xabab_abab,
                    "{name}: the row after the last is untouched"
                );
                assert_eq!(
                    v.column(View::view_projection)[written][0].to_bits(),
                    0xabab_abab,
                    "{name}: its matrix too"
                );
            }
        }
    }
    assert!(rows_checked >= 60, "{rows_checked} rows checked");
}

#[test]
fn a_block_too_short_for_the_outcome_is_refused_and_untouched() {
    let t = table(4, 0);
    let mut planner = ViewPlanner::default();
    let r = ViewRequest {
        target_width: 100,
        target_height: 100,
        rect: [0.0, 0.0, 1.0, 1.0],
        ..ViewRequest::default()
    };
    let mut block = requests_block(&[(true, r)]);
    block.truncate(block.len() - 1);
    let before = block.clone();
    assert_eq!(
        plan_block(
            &mut planner,
            &mut block,
            1,
            &FrameSettings::default(),
            &[],
            &t.views
        ),
        Status::BadArgument
    );
    assert_eq!(block, before);
    assert_eq!(OUTCOME_BYTES, 12);
}

/// One canvas camera a key, in the keys' order.
fn frame(planner: &mut ViewPlanner, keys: &[u32]) -> Vec<u32> {
    let t = table(8, 0);
    let requests: Vec<_> = keys
        .iter()
        .enumerate()
        .map(|(i, &key)| {
            let mut r = ViewRequest {
                key_hash: key,
                depth: i as f32,
                target_width: 64,
                target_height: 64,
                rect: [0.0, 0.0, 1.0, 1.0],
                fov_y: 1.0,
                near: 0.1,
                far: 10.0,
                ..ViewRequest::default()
            };
            r.world[0] = 1.0;
            r.world[5] = 1.0;
            r.world[10] = 1.0;
            r.world[15] = 1.0;
            (true, r)
        })
        .collect();
    let mut block = requests_block(&requests);
    assert_eq!(
        plan_block(
            planner,
            &mut block,
            keys.len() as u32,
            &FrameSettings::default(),
            &[],
            &t.views
        ),
        Status::Ok
    );
    // SAFETY: the table's own column, after the call.
    unsafe { t.views.column(View::view_id)[..keys.len()].to_vec() }
}

#[test]
fn a_views_id_is_kept_by_its_key_and_freed_in_a_call_that_does_not_name_it() {
    let mut planner = ViewPlanner::default();
    let first = frame(&mut planner, &[10, 20]);
    let second = frame(&mut planner, &[20, 30]);
    assert_eq!(second[0], first[1], "key 20 keeps its id");
    assert!(!first.contains(&second[1]), "key 30 gets an id of its own");
    let third = frame(&mut planner, &[10, 20, 30]);
    assert_eq!(&third[1..], &second[..], "20 and 30 keep theirs");
    assert_ne!(
        third[0], first[0],
        "key 10 was freed in the second call: it comes back with a new id"
    );
    assert_eq!(
        third[0] & 0x3f_ffff,
        first[0] & 0x3f_ffff,
        "in the entry it had, a generation on"
    );
    // Two rows of one key in a call get two ids.
    let twice = frame(&mut planner, &[40, 40]);
    assert_ne!(twice[0], twice[1]);
}

/// Revision 8's columns of each row, after one call: `(view_id, view_projection, prev_view_projection, prev_jitter,
/// viewport, origin_shift, geometry_targets, present_surface)`.
type Rev8 = (
    u32,
    [f32; 16],
    [f32; 16],
    [f32; 2],
    [f32; 4],
    [f32; 4],
    u16,
    u32,
);

/// One canvas camera a `(key, x)`, at `x` along +X, presenting to surface `key + 1` with targets `key as u16`, at
/// `origin`.
fn frame8(planner: &mut ViewPlanner, cameras: &[(u32, f32)], origin: [f64; 3]) -> Vec<Rev8> {
    let t = table(8, 0xab);
    let requests: Vec<_> = cameras
        .iter()
        .enumerate()
        .map(|(i, &(key, x))| {
            let mut r = ViewRequest {
                key_hash: key,
                depth: i as f32,
                target_width: 64,
                target_height: 32,
                rect: [0.0, 0.0, 1.0, 1.0],
                fov_y: 1.0,
                near: 0.1,
                far: 10.0,
                present_surface: key + 1,
                geometry_targets: key as u16,
                ..ViewRequest::default()
            };
            r.world[0] = 1.0;
            r.world[5] = 1.0;
            r.world[10] = 1.0;
            r.world[15] = 1.0;
            r.world[12] = x;
            (true, r)
        })
        .collect();
    let mut block = requests_block(&requests);
    let settings = FrameSettings {
        render_origin: origin,
        ..FrameSettings::default()
    };
    let n = cameras.len() as u32;
    assert_eq!(
        plan_block(planner, &mut block, n, &settings, &[], &t.views),
        Status::Ok
    );
    let v = &t.views;
    // SAFETY: the table's own columns, after the call that wrote them.
    unsafe {
        (0..cameras.len())
            .map(|row| {
                (
                    v.column(View::view_id)[row],
                    v.column(View::view_projection)[row],
                    v.column(View::prev_view_projection)[row],
                    v.column(View::prev_jitter)[row],
                    v.column(View::viewport)[row],
                    v.column(View::origin_shift)[row],
                    v.column(View::geometry_targets)[row],
                    v.column(View::present_surface)[row],
                )
            })
            .collect()
    }
}

#[test]
fn revision_8s_columns_carry_the_previous_call_the_origins_move_and_the_requests_targets() {
    let mut planner = ViewPlanner::default();
    let first = frame8(&mut planner, &[(10, 0.0), (20, 0.0)], [5.0, 0.0, 0.0]);
    for (row, r) in first.iter().enumerate() {
        assert_eq!(
            bits(&r.2),
            bits(&r.1),
            "row {row}: a view's first call has no motion"
        );
        assert_eq!(r.3, [0.0, 0.0], "row {row}: prev_jitter");
        assert_eq!(
            r.4,
            [0.0, 0.0, 1.0, 1.0],
            "row {row}: viewport at dr_scale 1"
        );
        assert_eq!(
            r.5, [0.0; 4],
            "row {row}: no origin shift on the first call"
        );
    }
    assert_eq!(
        (first[0].6, first[0].7),
        (10, 11),
        "the request's targets and surface"
    );
    assert_eq!((first[1].6, first[1].7), (20, 21));

    // the camera of key 10 moves; key 20 is not named (freed); key 30 is new; the origin moves
    let second = frame8(&mut planner, &[(10, 2.0), (30, 0.0)], [105.5, -1.0, 0.25]);
    assert_eq!(second[0].0, first[0].0, "key 10 keeps its id");
    assert_ne!(bits(&second[0].1), bits(&first[0].1), "it moved");
    assert_eq!(
        bits(&second[0].2),
        bits(&first[0].1),
        "prev_view_projection is the previous call's view_projection of the same id"
    );
    assert_eq!(
        bits(&second[1].2),
        bits(&second[1].1),
        "a new id has no motion"
    );
    assert_eq!(
        second[0].5,
        [100.5, -1.0, 0.25, 0.0],
        "origin_shift: this origin less the last"
    );
    assert_eq!(second[1].5, second[0].5, "one shift a call");
    assert_eq!((second[1].6, second[1].7), (30, 31));

    // key 20 comes back with a new id, and nothing of its old history
    let third = frame8(&mut planner, &[(20, 3.0)], [105.5, -1.0, 0.25]);
    assert_ne!(third[0].0, first[1].0);
    assert_eq!(
        bits(&third[0].2),
        bits(&third[0].1),
        "a freed id's history went with it"
    );
    assert_eq!(third[0].5, [0.0; 4], "the origin did not move");
}

#[test]
fn split_screens_views_of_an_odd_width_are_as_wide_as_the_pixels_they_draw() {
    // the halves of 1281 pixels meet at 641 (`render_plan::rect`): 641 and 640, not 641 each as rounding the width
    // alone gives, so a picture is drawn with the aspect of the pixels it lands on
    let t = table(8, 0);
    let requests: Vec<_> = [0.0f32, 0.5]
        .into_iter()
        .enumerate()
        .map(|(i, x)| {
            let mut r = ViewRequest {
                key_hash: 10 + i as u32,
                depth: i as f32,
                target_width: 1281,
                target_height: 720,
                rect: [x, 0.0, 0.5, 1.0],
                fov_y: 1.0,
                near: 0.1,
                far: 10.0,
                ..ViewRequest::default()
            };
            for d in [0, 5, 10, 15] {
                r.world[d] = 1.0;
            }
            (true, r)
        })
        .collect();
    let mut block = requests_block(&requests);
    assert_eq!(
        plan_block(
            &mut ViewPlanner::default(),
            &mut block,
            2,
            &FrameSettings::default(),
            &[],
            &t.views
        ),
        Status::Ok
    );
    // SAFETY: the table's own columns, after the call that wrote them.
    let (widths, heights, projections) = unsafe {
        (
            t.views.column(View::width),
            t.views.column(View::height),
            t.views.column(View::projection),
        )
    };
    assert_eq!(widths[..2], [641, 640]);
    assert_eq!(heights[..2], [720, 720]);
    for (projection, width) in projections.iter().zip([641.0f32, 640.0]) {
        let aspect = projection[5] / projection[0];
        assert!((aspect - width / 720.0).abs() < 1e-6, "{aspect}");
    }
}

#[test]
fn revision_9s_tone_columns_are_zero_in_every_row_written_for_the_host_to_fill() {
    // the table holds 0xab in every byte before the call: what the host's last frame might have left
    let t = table(8, 0xab);
    let mut requests = Vec::new();
    for (i, key) in [10u32, 20].into_iter().enumerate() {
        let mut r = ViewRequest {
            key_hash: key,
            depth: i as f32,
            target_width: 64,
            target_height: 32,
            rect: [0.0, 0.0, 1.0, 1.0],
            fov_y: 1.0,
            near: 0.1,
            far: 10.0,
            ..ViewRequest::default()
        };
        for d in [0, 5, 10, 15] {
            r.world[d] = 1.0;
        }
        requests.push((true, r));
    }
    let mut block = requests_block(&requests);
    let mut planner = ViewPlanner::default();
    assert_eq!(
        plan_block(
            &mut planner,
            &mut block,
            2,
            &FrameSettings::default(),
            &[],
            &t.views
        ),
        Status::Ok
    );
    let v = &t.views;
    // SAFETY: the table's own columns, after the call that wrote them.
    unsafe {
        assert_eq!(
            v.column(View::tone_curve)[..3],
            [0, 0, 0xab],
            "no curve; row 2 not written"
        );
        assert_eq!(
            v.column(View::exposure)[..2],
            [0.0, 0.0],
            "exposure 0: the tone map reads 1"
        );
        assert_eq!(v.column(View::exposure)[2].to_bits(), 0xabab_abab);
    }
}

/// A canvas's perspective camera that asks for it has its picture moved by part of a pixel, another each of eight frames;
/// an orthographic one, a texture's and one that does not ask have none.
#[test]
fn a_view_that_asks_has_its_picture_moved_within_its_pixels() {
    let mut planner = ViewPlanner::default();
    let t = table(8, 0xab);
    let camera = |key: u32, flags: u16, orthographic: bool, target: u32| {
        let mut r = ViewRequest {
            key_hash: key,
            depth: key as f32,
            target,
            target_width: 64,
            target_height: 32,
            rect: [0.0, 0.0, 1.0, 1.0],
            fov_y: 1.0,
            ortho_size: 5.0,
            near: 0.1,
            far: 10.0,
            flags,
            projection: u8::from(orthographic),
            ..ViewRequest::default()
        };
        [0, 5, 10, 15].iter().for_each(|&k| r.world[k] = 1.0);
        (true, r)
    };
    let asks = view_request_flags::JITTER;
    let requests = [camera(1, asks, false, 0), camera(2, 0, false, 0), camera(3, asks, true, 0), camera(4, asks, false, 9)];
    let mut before = None;
    let mut moves = Vec::new();
    for frame in 0..16 {
        let settings = FrameSettings { frame, ..FrameSettings::default() };
        let mut block = requests_block(&requests);
        assert_eq!(plan_block(&mut planner, &mut block, 4, &settings, &[], &t.views), Status::Ok);
        let v = &t.views;
        // SAFETY: the table's own columns, after the call that wrote them.
        let (jitter, prev_jitter, clip, prev_clip, projection, planes) = unsafe {
            (
                v.column(View::jitter),
                v.column(View::prev_jitter),
                v.column(View::view_projection),
                v.column(View::prev_view_projection),
                v.column(View::projection),
                v.column(View::planes),
            )
        };
        assert_eq!(&jitter[1..4], [[0.0; 2]; 3]);
        let by = jitter[0];
        assert!(by[1] != 0.0 && by[0].abs() <= 1.0 / 64.0 && by[1].abs() <= 1.0 / 32.0, "{by:?}");
        // the same camera beside it is not moved: all that is between them is the move, wherever a point is
        for column in 0..4 {
            for (moved, still) in [(&projection[0], &projection[1]), (&clip[0], &clip[1])] {
                let w = still[column * 4 + 3];
                assert!((moved[column * 4] - still[column * 4] - by[0] * w).abs() < 1e-6);
                assert!((moved[column * 4 + 1] - still[column * 4 + 1] - by[1] * w).abs() < 1e-6);
                assert_eq!(moved[column * 4 + 2..column * 4 + 4], still[column * 4 + 2..column * 4 + 4]);
            }
        }
        assert_eq!(planes[0], planes[1], "what is listed does not depend on the move");
        if let Some((last, last_clip)) = before {
            assert_eq!((prev_jitter[0], prev_clip[0]), (last, last_clip));
        }
        before = Some((by, clip[0]));
        moves.push(by);
    }
    assert_eq!(moves[..8], moves[8..]);
    let pixels = |k: usize, side: f32| {
        let mut all: Vec<f32> = moves[..8].iter().map(|by| by[k] * side / 2.0).collect();
        all.sort_by(f32::total_cmp);
        all
    };
    // spread over the pixel: no two nearer than a sixteenth across, or a ninth down
    for (places, least) in [(pixels(0, 64.0), 1.0 / 16.0), (pixels(1, 32.0), 1.0 / 9.0)] {
        assert!(places.windows(2).all(|pair| pair[1] - pair[0] > least - 1e-4), "{places:?}");
        assert!(places.iter().sum::<f32>().abs() / 8.0 < 0.07, "{places:?}");
    }
}

/// The canvas is drawn smaller when the anti-aliasing puts every camera of it together over the frames, which makes it the
/// canvas's size again; its pictures are then moved within the pixels drawn, by as many more places.
#[test]
fn a_canvas_whose_cameras_all_move_is_drawn_smaller() {
    let t = table(8, 0xab);
    let camera = |key: u32, flags: u16, target: u32, rect: [f32; 4]| {
        let mut r = ViewRequest {
            key_hash: key,
            depth: key as f32,
            target,
            target_width: 192,
            target_height: 96,
            rect,
            fov_y: 1.0,
            near: 0.1,
            far: 10.0,
            flags,
            ..ViewRequest::default()
        };
        [0, 5, 10, 15].iter().for_each(|&k| r.world[k] = 1.0);
        (true, r)
    };
    let asks = view_request_flags::JITTER;
    let [left, right] = [[0.0, 0.0, 0.5, 1.0], [0.5, 0.0, 0.5, 1.0]];
    let mut plan = |requests: &[(bool, ViewRequest)], frame: u32, scale: f32| {
        let settings = FrameSettings { frame, dr_scale_max: scale, ..FrameSettings::default() };
        let mut block = requests_block(requests);
        let count = requests.len() as u32;
        assert_eq!(plan_block(&mut ViewPlanner::default(), &mut block, count, &settings, &[], &t.views), Status::Ok);
        let v = &t.views;
        // SAFETY: the table's own columns, after the call that wrote them.
        unsafe {
            (0..requests.len())
                .map(|row| {
                    let size = [v.column(View::width)[row], v.column(View::height)[row]];
                    (v.column(View::dr_scale)[row], size, v.column(View::jitter)[row])
                })
                .collect::<Vec<_>>()
        }
    };
    let both = [camera(1, asks, 0, left), camera(2, asks, 0, right), camera(3, asks, 9, left)];
    // each keeps the size it is shown at, which the matrices and the levels of detail go by; a texture is drawn whole
    let views = plan(&both, 3, 0.5);
    assert_eq!(views.iter().map(|view| (view.0, view.1)).collect::<Vec<_>>(), [(0.5, [96, 96]), (0.5, [96, 96]), (1.0, [192, 96])]);
    // one that is not moved, or a scale that is none: as it was
    for (requests, scale) in [
        ([camera(1, asks, 0, left), camera(2, 0, 0, right), both[2].clone()], 0.5),
        (both.clone(), 0.0),
        (both.clone(), 1.0),
        (both.clone(), f32::NAN),
    ] {
        assert!(plan(&requests, 3, scale).iter().all(|view| view.0 == 1.0), "{scale}");
    }
    // a pixel drawn is four shown: 32 places, each within the 48 by 48 pixels drawn
    let moves: Vec<[f32; 2]> = (0..64).map(|frame| plan(&both, frame, 0.5)[0].2).collect();
    assert_eq!(moves[..32], moves[32..]);
    for (k, &by) in moves[..32].iter().enumerate() {
        assert!(by.iter().all(|by| by.abs() <= 1.0 / 48.0), "{by:?}");
        assert!(!moves[..k].contains(&by));
    }
}
