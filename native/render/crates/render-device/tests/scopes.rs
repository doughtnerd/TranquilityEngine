//! The ring of memory scopes every backend shares (task Q34).

use render_device::scopes::{ScopeRing, SCOPES};
use render_device::{ScopeAnswer, ScopeId};

#[test]
fn an_answer_is_given_once_and_ends_its_scope() {
    let mut ring = ScopeRing::new();
    let (a, b) = (ring.open().unwrap(), ring.open().unwrap());
    assert!(a != b && !a.is_null() && !b.is_null());
    assert_eq!(ring.take(a), ScopeAnswer::Waiting);
    ring.answered(b, false);
    ring.answered(a, true);
    ring.answered(a, false); // (answered already)
    assert_eq!([ring.take(a), ring.take(b)], [ScopeAnswer::Made, ScopeAnswer::NoMemory]);
    // over: nothing is taken as made on its word
    assert_eq!(ring.take(a), ScopeAnswer::NoMemory);
    assert_eq!(ring.take(ScopeId::NULL), ScopeAnswer::NoMemory);
}

#[test]
fn a_full_ring_opens_none_and_a_forgotten_scope_frees_its_slot_when_its_answer_is_in() {
    let mut ring = ScopeRing::new();
    let all: Vec<ScopeId> = (0..SCOPES).map(|_| ring.open().unwrap()).collect();
    assert_eq!(ring.open(), None);
    ring.forget(all[7]);
    ring.forget(all[7]);
    assert_eq!(ring.open(), None, "its answer is still to come, and is not another scope's");
    ring.answered(all[7], false);
    let again = ring.open().unwrap();
    assert_ne!(again, all[7], "another generation");
    ring.answered(all[7], false);
    assert_eq!(ring.take(again), ScopeAnswer::Waiting, "a late answer is not another scope's");
    assert_eq!(ring.open(), None);
    // answered, then forgotten: free at once
    ring.answered(all[8], true);
    ring.forget(all[8]);
    assert!(ring.open().is_some());
}
