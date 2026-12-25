//! The page's tables through the calls a host makes (`scene_reserve`, `table_capacity`, `table_column_ptr`): the four
//! tables the views and queries read are there, their columns sit where `myco-wire`'s layout rule puts them (the rule
//! the core's store and the host's views follow), a growth keeps every row written, and the tables the page does not
//! hold answer as the core answers for a table that does not exist.

use render_abi::{Batch, Drawable, Mesh, Status, Submesh, View};
use render_page::Page;

const HELD: [u32; 4] = [
    Drawable::DESC.id,
    Mesh::DESC.id,
    Submesh::DESC.id,
    View::DESC.id,
];

fn desc(id: u32) -> &'static myco_wire::TableDesc {
    render_abi::FAMILY
        .tables
        .iter()
        .find(|t| t.id == id)
        .expect("a table of the family")
}

#[test]
fn the_columns_are_where_the_layout_rule_puts_them() {
    let mut page = Page::new();
    for (k, id) in HELD.into_iter().enumerate() {
        assert_eq!(page.capacity(id), 0);
        assert!(
            page.column_ptr(id, 0).is_null(),
            "no block before a reserve"
        );
        let rows = 5 + 7 * k as u32;
        assert_eq!(page.reserve(id, rows), Status::Ok);
        assert_eq!(page.capacity(id), rows);
        let d = desc(id);
        let base = page.column_ptr(id, 0) as usize;
        assert_eq!(
            base % d.block_align() as usize,
            0,
            "table {id}'s block alignment"
        );
        for c in 0..d.columns.len() {
            let at = page.column_ptr(id, c as u32) as usize;
            assert_eq!(
                (at - base) as u64,
                d.column_offset(c, rows),
                "table {id} column {c}"
            );
        }
        assert!(
            page.column_ptr(id, d.columns.len() as u32).is_null(),
            "past the last column"
        );
    }
}

#[test]
fn a_growth_keeps_every_row_and_zeroes_the_new_ones() {
    let mut page = Page::new();
    let id = Drawable::DESC.id;
    assert_eq!(page.reserve(id, 3), Status::Ok);
    let world = |page: &Page| {
        let at = page
            .column_ptr(id, Drawable::world.index() as u32)
            .cast::<[f32; 16]>();
        // SAFETY: the world column holds `capacity` matrices.
        unsafe { std::slice::from_raw_parts_mut(at, page.capacity(id) as usize) }
    };
    let flags = |page: &Page| {
        let at = page
            .column_ptr(id, Drawable::flags.index() as u32)
            .cast::<u16>();
        // SAFETY: the flags column holds `capacity` rows.
        unsafe { std::slice::from_raw_parts_mut(at, page.capacity(id) as usize) }
    };
    for row in 0..3 {
        world(&page)[row] = [row as f32 + 0.5; 16];
        flags(&page)[row] = 0x100 + row as u16;
    }
    assert_eq!(
        page.reserve(id, 2),
        Status::Ok,
        "a smaller reserve keeps the table"
    );
    assert_eq!(page.capacity(id), 3);
    assert_eq!(page.reserve(id, 1000), Status::Ok);
    assert_eq!(page.capacity(id), 1000);
    for row in 0..3 {
        assert_eq!(world(&page)[row], [row as f32 + 0.5; 16]);
        assert_eq!(flags(&page)[row], 0x100 + row as u16);
    }
    assert!(world(&page)[3..].iter().all(|m| *m == [0.0; 16]));
    assert!(flags(&page)[3..].iter().all(|f| *f == 0));
}

#[test]
fn a_table_the_page_does_not_hold_answers_as_one_that_does_not_exist() {
    let mut page = Page::new();
    let id = Batch::DESC.id;
    assert_eq!(page.reserve(id, 10), Status::BadArgument);
    assert_eq!(page.capacity(id), 0);
    assert!(page.column_ptr(id, 0).is_null());
    assert_eq!(page.capacity(0), 0);
    assert!(page.column_ptr(99, 0).is_null());
}
