//! The local lights' caster records (`casters::LocalFace`, `LocalRange`) are read by the page by stride: the strides the
//! layout declares (`LOCAL_FACE_STRIDE`, `LOCAL_RANGE_STRIDE`) are the records' sizes.
use core::mem::size_of;

use render_abi::tables::{LOCAL_FACE_STRIDE, LOCAL_RANGE_STRIDE};
use render_core::casters::{LocalFace, LocalRange};

#[test]
fn the_declared_strides_are_the_records_sizes() {
    assert_eq!(size_of::<LocalFace>() as u32, LOCAL_FACE_STRIDE);
    assert_eq!(size_of::<LocalRange>() as u32, LOCAL_RANGE_STRIDE);
}
