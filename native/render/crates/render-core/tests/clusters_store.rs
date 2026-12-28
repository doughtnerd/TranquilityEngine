//! The clusters' store through its own interface (task D8b″; `clusters::store`): a model's records are given a
//! range of each scene table and indices of the scene's, a page in or out sets what `setPage` sets, a model
//! released frees its ranges for the next, and what is not a model's records, does not fit or names nothing is
//! refused whole, named and counted. What a frame writes of it is `clusters_frame.rs`'s.

mod clusters_host;

use clusters_host::{within, Model, COARSE_ERROR, PAGES, PAGE_BYTES};
use render_core::clusters::layout::*;
use render_core::clusters::store::*;
use render_core::gpu::{self, GpuState, Label, PooledBuffer};
use render_core::{Capacities, FrameContext};
use render_device::{buffer_usage, Device};
use render_null::NullDevice;

fn page() -> Vec<u8> {
    vec![3u8; PAGE_BYTES]
}

fn store(models: u32) -> Store {
    let mut store = Store::default();
    assert!(store.reserve(models));
    store
}

fn group<'a>(store: &'a Store, at: u32) -> &'a [u32] {
    &store.words(TABLE_GROUPS)[at as usize * GROUP_WORDS..][..GROUP_WORDS]
}

fn cluster<'a>(store: &'a Store, at: u32) -> &'a [u32] {
    &store.words(TABLE_CLUSTERS)[at as usize * CLUSTER_WORDS..][..CLUSTER_WORDS]
}

#[test]
fn a_second_model_s_records_are_the_first_s_moved_by_its_ranges() {
    let mut store = store(4);
    let block = Model::two_levels(1).block(&PAGES);
    let first = store.records(1, &block).expect("the first model");
    let second = store.records(3, &block).expect("the second model");
    assert_ne!(first, 0);
    assert_ne!(second, 0);
    assert_ne!(first, second, "a token names one model's records");
    assert!(store.holds(1, first) && store.holds(3, second));
    assert!(!store.holds(1, second) && !store.holds(2, first) && !store.holds(1, 0));
    assert_eq!(store.counts(), [2, 6, 10]);
    assert_eq!(store.model(1, first), Some([0, 0, 0, 0, 1, 3, 5, 1]));
    assert_eq!(store.model(3, second), Some([1, 3, 5, 0, 1, 3, 5, 1]));
    assert_eq!(store.model(3, first), None);

    // the second model's nodes name its own groups, its groups its own clusters, its clusters its own groups
    let nodes = store.words(TABLE_NODES);
    let slot = |node: usize, child: usize| {
        nodes[(node * NODE_CHILDREN as usize + child) * NODE_SLOT_WORDS + NODE_CHILD]
    };
    assert_eq!([slot(0, 0), slot(0, 1), slot(0, 2)], [CHILD_LEAF, CHILD_LEAF | 1, CHILD_LEAF | 2]);
    assert_eq!([slot(1, 0), slot(1, 1), slot(1, 2)], [CHILD_LEAF | 3, CHILD_LEAF | 4, CHILD_LEAF | 5]);
    assert_eq!(slot(1, 3), CHILD_EMPTY, "an empty slot stays empty");
    assert_eq!(group(&store, 3)[..2], [5, 2]);
    assert_eq!(group(&store, 5)[..2], [9, 1]);
    assert_eq!(cluster(&store, 7)[CLUSTER_GROUP], 4);
    assert_eq!(cluster(&store, 9)[CLUSTER_REFINED], 3, "group 0 of the second model");
    assert_eq!(cluster(&store, 7)[CLUSTER_REFINED], NONE);
    assert_eq!(f32::from_bits(cluster(&store, 9)[CLUSTER_ERROR]), COARSE_ERROR);
    // no page is in: no group is resident and no cluster has an address
    for g in 0..6 {
        assert_eq!(group(&store, g)[GROUP_FLAGS], 0, "group {g}");
    }
    for c in 0..10 {
        assert_eq!(cluster(&store, c)[CLUSTER_VERTEX], NONE, "cluster {c}");
        assert_eq!(cluster(&store, c)[CLUSTER_INDEX], NONE, "cluster {c}");
        assert_eq!(cluster(&store, c)[CLUSTER_PACKED] & FINER_RESIDENT, 0, "cluster {c}");
    }
    assert_eq!(store.refusals(), (0, None));
}

#[test]
fn a_page_in_makes_its_groups_resident_and_a_page_out_undoes_it() {
    let mut store = store(4);
    let block = Model::two_levels(1).block(&PAGES);
    store.records(1, &block).expect("a model before it");
    store.records(2, &block).expect("the model");
    assert_eq!(store.pool(), None, "no pool before a page");

    // the coarse page (group 2 of the model: the scene's group 5, cluster 9)
    store.page(2, 0, &page()).expect("the coarse page");
    assert!(store.resident(2, 0) && !store.resident(2, 1) && !store.resident(1, 0));
    assert_eq!(group(&store, 5)[GROUP_FLAGS], GROUP_RESIDENT);
    assert_eq!(group(&store, 3)[GROUP_FLAGS], 0);
    assert_eq!(group(&store, 2)[GROUP_FLAGS], 0, "the other model's");
    let coarse = cluster(&store, 9)[CLUSTER_VERTEX] - within(4)[0];
    assert_eq!(cluster(&store, 9)[CLUSTER_INDEX], coarse * 4 + within(4)[1]);
    assert_eq!(cluster(&store, 9)[CLUSTER_PACKED] & FINER_RESIDENT, 0, "its finer group is not in");
    let pool = store.pool().expect("a pool");
    assert_eq!((pool.name, pool.bytes, pool.from), (POOL_NAMES[0], POOL_BYTES_FIRST, None));
    assert_eq!(store.pool_used(), PAGE_BYTES as u64);

    // the fine page (groups 0 and 1: the scene's 3 and 4, clusters 5 to 8), in a range of its own
    store.page(2, 1, &page()).expect("the fine page");
    let fine = cluster(&store, 5)[CLUSTER_VERTEX] - within(0)[0];
    assert_ne!(fine, coarse);
    for (c, i) in (5..9).zip(0..) {
        assert_eq!(cluster(&store, c)[CLUSTER_VERTEX], fine + within(i)[0], "cluster {c}");
        assert_eq!(cluster(&store, c)[CLUSTER_INDEX], fine * 4 + within(i)[1], "cluster {c}");
    }
    assert_eq!([group(&store, 3)[GROUP_FLAGS], group(&store, 4)[GROUP_FLAGS]], [GROUP_RESIDENT; 2]);
    assert_ne!(cluster(&store, 9)[CLUSTER_PACKED] & FINER_RESIDENT, 0, "the group that refines it is in");
    assert_eq!(cluster(&store, 4)[CLUSTER_PACKED] & FINER_RESIDENT, 0, "the other model's");
    assert_eq!(store.pages_in(), 2);

    // out again: every word as before it came in, and its range is the next page's
    assert!(store.evict(2, 1));
    assert!(!store.evict(2, 1), "it was not in");
    assert_eq!([group(&store, 3)[GROUP_FLAGS], group(&store, 4)[GROUP_FLAGS]], [0; 2]);
    assert_eq!(cluster(&store, 5)[CLUSTER_VERTEX], NONE);
    assert_eq!(cluster(&store, 5)[CLUSTER_INDEX], NONE);
    assert_eq!(cluster(&store, 9)[CLUSTER_PACKED] & FINER_RESIDENT, 0);
    assert_eq!(group(&store, 5)[GROUP_FLAGS], GROUP_RESIDENT, "the coarse page stays");
    store.page(1, 1, &page()).expect("the other model's fine page");
    assert_eq!(cluster(&store, 0)[CLUSTER_VERTEX], fine + within(0)[0], "the range given back");
    assert_eq!(store.refusals(), (0, None));
}

#[test]
fn a_model_released_frees_its_ranges_and_its_pages_for_the_next() {
    let mut store = store(4);
    let block = Model::two_levels(1).block(&PAGES);
    let first = store.records(1, &block).expect("the first");
    store.records(2, &block).expect("the second");
    store.page(1, 0, &page()).expect("a page");
    let version = store.version();

    assert!(store.release(1));
    assert!(!store.release(1), "it had none");
    assert_ne!(store.version(), version);
    assert!(!store.holds(1, first));
    assert_eq!((store.models(), store.pages_in(), store.pool_used()), (1, 0, 0));
    // its node has no child and its groups no cluster: a stale read walks nothing
    assert_eq!(store.words(TABLE_NODES)[NODE_CHILD], CHILD_EMPTY);
    assert_eq!(group(&store, 0), [0; GROUP_WORDS]);
    // the second model's records did not move
    assert_eq!(store.model(2, first + 1), Some([1, 3, 5, 0, 1, 3, 5, 1]));
    // the next model takes the freed ranges, under a token of its own
    let third = store.records(4, &block).expect("the third");
    assert_eq!(store.model(4, third), Some([0, 0, 0, 0, 1, 3, 5, 1]));
    assert_eq!(store.counts(), [2, 6, 10], "no table grew");
    assert!(third != first && !store.holds(4, first));
    // the same row again: its records are replaced
    let again = store.records(4, &block).expect("again");
    assert!(store.holds(4, again) && !store.holds(4, third));
    assert_eq!(store.models(), 2);
}

#[test]
fn what_is_not_a_model_s_records_is_refused_whole_named_and_counted() {
    let mut store = store(2);
    let good = Model::two_levels(1).block(&PAGES);
    let refused = |store: &mut Store, row: usize, block: &[u32]| store.records(row, block).unwrap_err();

    assert_eq!(refused(&mut store, 0, &good), Refusal::NoRow);
    assert_eq!(refused(&mut store, 3, &good), Refusal::NoRow, "past the rows reserved");
    assert_eq!(refused(&mut store, 1, &[]), Refusal::NotRecords);
    let mut other = good.clone();
    other[0] ^= 1;
    assert_eq!(refused(&mut store, 1, &other), Refusal::NotRecords, "another magic");
    assert_eq!(refused(&mut store, 1, &good[..good.len() - 1]), Refusal::NotRecords, "a word short");
    let mut many = good.clone();
    many[HEADER_CLUSTERS] = CLUSTERS_MOST + 1;
    assert_eq!(refused(&mut store, 1, &many), Refusal::TablesFull);

    let nodes = HEADER_WORDS;
    let groups = nodes + RECORD_WORDS[TABLE_NODES];
    let clusters = groups + 3 * GROUP_WORDS;
    let pages = clusters + 5 * CLUSTER_WORDS;
    for (what, at, value) in [
        ("a child node the model has not", nodes + NODE_CHILD, 1),
        ("a leaf's group the model has not", nodes + NODE_CHILD, CHILD_LEAF | 3),
        ("a group's clusters past the model's", groups + GROUP_CLUSTERS, 6),
        ("a group's page the model has not", groups + GROUP_PAGE, 2),
        ("a cluster's group the model has not", clusters + CLUSTER_GROUP, 3),
        ("a refining group the model has not", clusters + CLUSTER_REFINED, 3),
        ("a page's groups past the model's", pages + 1, 4),
    ] {
        let mut bad = good.clone();
        bad[at] = value;
        assert_eq!(refused(&mut store, 1, &bad), Refusal::BadIndex, "{what}");
    }
    // nothing was taken in part
    assert_eq!((store.models(), store.counts()), (0, [0, 0, 0]));
    assert_eq!(store.refusals(), (13, Some(Refusal::BadIndex)));
    assert_eq!(store.refused(Refusal::BadIndex), 7);
    assert_eq!(store.refused(Refusal::NotRecords), 3);
    assert!(!Refusal::BadIndex.words().is_empty());

    // and the good block is taken after them all
    assert!(store.records(1, &good).is_ok());
}

#[test]
fn a_page_with_no_model_no_room_or_too_many_bytes_waiting_is_refused_and_counted() {
    let mut store = store(2);
    let block = Model::two_levels(1).block(&PAGES);
    assert_eq!(store.page(1, 0, &page()), Err(Refusal::NoPage), "no records for the row");
    store.records(1, &block).expect("the model");
    assert_eq!(store.page(1, 2, &page()), Err(Refusal::NoPage), "past its pages");
    assert_eq!(store.page(1, 0, &[]), Err(Refusal::NoPage), "no bytes");
    assert_eq!(store.page(2, 0, &page()), Err(Refusal::NoPage), "another row");

    // a pool held to its first size: a page that fills it, then no room for the other
    assert_eq!(store.set_pool_limit(1), POOL_BYTES_FIRST, "never under the first size");
    let whole = vec![1u8; POOL_BYTES_FIRST as usize];
    store.page(1, 0, &whole).expect("the pool's whole size");
    assert_eq!(store.page(1, 1, &page()), Err(Refusal::PoolFull));
    assert!(!store.resident(1, 1));
    assert_eq!(group(&store, 0)[GROUP_FLAGS], 0, "nothing of it is in");
    // a larger limit: the pool is to grow, from the buffer that holds the first page
    assert_eq!(store.set_pool_limit(POOL_BYTES_FIRST * 4), POOL_BYTES_FIRST * 4);
    store.page(1, 1, &page()).expect("room past the first page");
    let pool = store.pool().expect("a pool");
    assert_eq!((pool.name, pool.bytes, pool.from), (POOL_NAMES[0], POOL_BYTES_FIRST * 2, None));

    // the bytes that wait for a frame: `STAGED_BYTES_MOST`, then refused until a frame takes them
    let mut waiting = 0;
    let most = STAGED_BYTES_MOST / POOL_BYTES_FIRST as usize;
    store.set_pool_limit(POOL_BYTES_EVER);
    let mut refusal = None;
    for _ in 0..=most {
        match store.page(1, 0, &whole) {
            Ok(()) => waiting += 1,
            Err(why) => {
                refusal = Some(why);
                break;
            }
        }
    }
    assert_eq!(refusal, Some(Refusal::StagingFull), "after {waiting} pages");
    assert!(waiting >= most - 2, "{waiting} of {most}");
    assert_eq!(store.refused(Refusal::NoPage), 4);
    assert_eq!(store.refused(Refusal::PoolFull), 1);
    assert_eq!(store.refused(Refusal::StagingFull), 1);
    assert_eq!(store.pages_in(), 2, "a page handed again replaces itself");
}

/// Finding K22: the pool never shrank, so a device replaced by one with a smaller limit was declared the old one's
/// pool, which it refuses each frame, though every page had been taken out.
#[test]
fn a_pool_with_no_page_in_starts_again_within_the_limit_it_has_now() {
    let mut store = store(1);
    store.records(1, &Model::two_levels(1).block(&PAGES)).expect("the model");
    store.set_pool_limit(POOL_BYTES_FIRST * 8);
    let large = vec![1u8; POOL_BYTES_FIRST as usize * 3];
    store.page(1, 0, &large).expect("a pool of four times the first size");
    store.page(1, 1, &page()).expect("the fine page");
    assert_eq!(store.pool().expect("a pool").bytes, POOL_BYTES_FIRST * 4);

    // the replacement allows the first size alone: the host takes every page out, then hands them again
    store.set_pool_limit(POOL_BYTES_FIRST);
    assert!(store.evict(1, 0));
    assert_eq!(store.pool().expect("a page is in").bytes, POOL_BYTES_FIRST * 4, "the pages stay where they are");
    assert!(store.evict(1, 1));
    assert_eq!((store.pool(), store.pool_used()), (None, 0), "no page: no pool");
    assert_eq!(store.page(1, 0, &large), Err(Refusal::PoolFull), "more than the limit");
    store.page(1, 0, &page()).expect("the coarse page");
    store.page(1, 1, &page()).expect("the fine page");
    let pool = store.pool().expect("a pool");
    assert_eq!((pool.bytes, pool.from), (POOL_BYTES_FIRST, None), "nothing to copy: no page was in");
    assert_eq!(cluster(&store, 4)[CLUSTER_VERTEX], within(4)[0], "from the pool's start");
}

/// A page larger than the staging would be refused "until the next frame" at every frame there is (K17).
#[test]
fn a_page_larger_than_what_may_wait_is_taken_when_nothing_waits() {
    let mut store = store(1);
    store.records(1, &Model::two_levels(1).block(&PAGES)).expect("the model");
    store.set_pool_limit(POOL_BYTES_MOST);
    store.page(1, 0, &vec![1u8; STAGED_BYTES_MOST + 4]).expect("alone in the staging");
    assert!(store.resident(1, 0));
    assert_eq!(store.page(1, 1, &page()), Err(Refusal::StagingFull), "the next waits for a frame");
}

/// A frame's pool of `store`'s size, as the graph makes it.
fn pool_buffer(gpu: &mut GpuState, device: &mut NullDevice, store: &Store) -> PooledBuffer {
    let label = Label::new("clusters", "pool", "test");
    let size = store.pool().expect("a pool").bytes;
    let usage = buffer_usage::STORAGE | buffer_usage::COPY_DST;
    gpu.context.buffer(device, label, size, usage).expect("a buffer")
}

/// The call that handed the page said it is in, so the host counts it until it is told (FX24, K28).
#[test]
fn a_page_whose_write_the_device_refuses_is_out_and_named_until_the_host_answers_for_it() {
    let mut gpu = GpuState::default();
    assert!(gpu::reserve(&mut gpu, &Capacities::default()).is_ok());
    gpu::run(&mut gpu, &mut FrameContext::new(|| 0));
    let mut device = NullDevice::new();
    let mut store = store(4);
    let block = Model::two_levels(1).block(&PAGES);
    store.records(1, &block).expect("a model");
    store.records(3, &block).expect("another");
    let refused = |store: &Store| store.refused_pages().collect::<Vec<_>>();

    // one page written, then two more handed and the buffer gone from under their write
    store.page(3, 0, &page()).expect("the coarse page");
    let buffer = pool_buffer(&mut gpu, &mut device, &store);
    assert!(store.upload_pool(&mut device, buffer, None));
    assert_eq!((store.pages_refused(), refused(&store)), (0, vec![]));
    store.page(3, 1, &page()).expect("the fine page");
    store.page(1, 0, &page()).expect("the other model's");
    device.buffer_destroy(buffer.id);
    assert!(!store.upload_pool(&mut device, buffer, None));
    assert_eq!((store.pages_refused(), refused(&store)), (2, vec![(1, 0), (3, 1)]));
    assert!(store.resident(3, 0) && !store.resident(3, 1) && !store.resident(1, 0));

    // handed again it is in, and taken out it is out: either way it is answered for
    store.page(3, 1, &page()).expect("handed again");
    assert_eq!(refused(&store), [(1, 0)]);
    assert!(!store.evict(1, 0), "it was out already");
    assert_eq!((store.pages_refused(), refused(&store)), (0, vec![]));
    // and so is one whose model is forgotten
    assert!(!store.upload_pool(&mut device, buffer, None));
    assert_eq!(refused(&store), [(3, 1)]);
    assert!(store.release(3));
    assert_eq!((store.pages_refused(), refused(&store)), (0, vec![]));
}

/// Marks as a readback answers them: `words` written at the start of the store's room.
fn answer(words: &[u32]) -> impl FnOnce(&mut [u8]) -> Option<usize> + '_ {
    move |room| {
        for (four, word) in room.chunks_exact_mut(4).zip(words) {
            four.copy_from_slice(&word.to_le_bytes());
        }
        Some(words.len() * 4)
    }
}

#[test]
fn the_marks_a_cut_wrote_say_which_pages_were_drawn_and_which_are_wanted() {
    let mut store = store(4);
    let block = Model::two_levels(1).block(&PAGES);
    let other = store.records(1, &block).expect("a model before it");
    let token = store.records(2, &block).expect("the model");
    let layout = store.layout();
    store.page(2, 0, &page()).expect("the coarse page");
    assert_eq!(store.layout(), layout, "a page in leaves every group where it was");
    assert_eq!(store.marks_bytes(), 8, "six groups: a word of each mark");
    assert_eq!(store.marked(), ([0, 0], 0));
    assert_eq!(store.page_frames(2, token, 0), Some([0, 0]), "never wanted, never drawn");

    // the model's groups are the scene's 3, 4 and 5. Its coarse cluster drawn (group 5) where its error can be
    // seen: the group that refines it (the scene's 3, in the model's fine page) is wanted
    let wanted_drawn = [1 << 3, 1 << 5];
    assert_eq!(store.marks(7, answer(&wanted_drawn)), Some([1, 1]));
    assert_eq!(store.page_frames(2, token, 0), Some([0, 7]), "the coarse page: drawn");
    assert_eq!(store.page_frames(2, token, 1), Some([7, 0]), "the fine page: wanted");
    assert_eq!(store.page_frames(1, other, 0), Some([0, 0]), "the other model's groups are not these");
    assert_eq!(store.page_frames(1, other, 1), Some([0, 0]));
    assert_eq!(store.marked(), ([1, 1], 7));
    assert_eq!(store.page_frames(2, other, 1), None, "not the row's token");
    assert_eq!(store.page_frames(2, token, 2), None, "past its pages");

    // the fine page in and drawn two frames on (groups 3 and 4): a page keeps the last frame of each
    store.page(2, 1, &page()).expect("the fine page");
    assert_eq!(store.marks(9, answer(&[0, 0b11 << 3])), Some([1, 0]));
    assert_eq!(store.page_frames(2, token, 1), Some([7, 9]));
    assert_eq!(store.page_frames(2, token, 0), Some([0, 7]), "not drawn in these marks");
    assert_eq!(store.marked(), ([1, 0], 9));

    // an answer shorter than the marks: what it does not hold is no mark. The other model's group 0 wanted
    assert_eq!(store.marks(11, answer(&[1])), Some([0, 1]));
    assert_eq!(store.page_frames(1, other, 1), Some([11, 0]));
    assert_eq!(store.page_frames(2, token, 1), Some([7, 9]), "the drawn word of frame 9 is not read again");

    // no answer to give: nothing changes
    assert_eq!(store.marks(12, |_| None), None);
    assert_eq!(store.marked(), ([0, 1], 11));

    // records that leave or come in move the groups: the layout steps, and the model's frames go with it
    assert!(store.release(1));
    assert_ne!(store.layout(), layout);
    assert_eq!(store.page_frames(1, other, 1), None);
    let again = store.layout();
    store.records(1, &block).expect("the model again");
    assert_ne!(store.layout(), again);
}

#[test]
fn marks_of_frame_0_count_as_frame_1_since_0_is_never() {
    let mut store = store(2);
    let token = store.records(1, &Model::two_levels(1).block(&PAGES)).expect("the model");
    assert_eq!(store.marks(0, answer(&[0, 1 << 2])), Some([1, 0]));
    assert_eq!(store.page_frames(1, token, 0), Some([0, 1]));
    assert_eq!(store.marked(), ([1, 0], 1));
}
