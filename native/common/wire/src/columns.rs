//! Columns: the boundary's hot tables, declared once with [`wire_columns!`](crate::wire_columns) (R3, R34, R39;
//! `api-and-models.md` section 4.1).
//!
//! A **table** is struct-of-arrays: one array a field, one row an index, in the host's linear memory. Rows have no
//! header (a record's 4-byte header on every one of thousands of rows would cost 4 bytes and a write each), and
//! a loop streams only the columns it names. Whatever has a row count is a table; a thing there is one of, and a
//! ring's record, is a [`wire_record!`](crate::wire_record).
//!
//! # Row tables and lists (R39)
//!
//! A table is one of two kinds ([`TableKind`]):
//!
//! - a **row table** is written a row at a time through handles. It has two hidden columns in front of the declared
//!   ones (`dirty: u8`, the mask of the dirty groups written; `gen: u16`, the row's generation), dirty groups, and a
//!   log of written rows. Its declared columns count from 2;
//! - a **list** is rewritten whole each frame by one writer. It has no hidden column, no dirty group and no log, and
//!   its columns count from 0.
//!
//! # The layout rule
//!
//! A table's block holds its columns one after another in the order of [`TableDesc::columns`] (a row table's two
//! hidden columns first, then the declared ones in declaration order). Column `c` starts at the next multiple of
//! `max(16, c.align)` after the previous column's end; its element stride is `lanes × scalar size`; no header and no
//! padding between rows. Element `i` is at `base_c + i × stride_c`. Bases depend on the capacity, so they are never
//! constants: the core exports each column's address and the generated TypeScript builds one typed array from it. The
//! rule is the `const fn`s of [`TableDesc`] ([`TableDesc::column_offset`], [`TableDesc::block_bytes`],
//! [`TableDesc::block_align`]); the macro's accessor, the tests and the generator all call them.
//!
//! # Heat
//!
//! Every column is **hot** (read for every live row, every frame, by the loops it names), **dirty** (read only for rows
//! in the written-rows log, or for rows a pass draws) or **cold** (read on an event). A hot column that no declared
//! loop reads fails the build.

use core::marker::PhantomData;

use crate::record::Scalar;

/// Every column starts on a multiple of this many bytes (a column's own `align` may only raise it).
pub const COLUMN_ALIGN: u32 = 16;

/// A table has at most this many columns, a row table's two hidden ones included: a packet section's column mask is a
/// `u32`.
pub const MAX_COLUMNS: usize = 32;

/// A row table has at most this many dirty groups: the hidden `dirty` mask is a `u8`.
pub const MAX_GROUPS: usize = 8;

/// Who writes a column.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Writer {
    /// The TypeScript side (a row table's column: through the written-rows log).
    Ts,
    /// The core.
    Core,
    /// Both (the `dirty` mask: TypeScript sets bits, the core clears them).
    Both,
}

impl Writer {
    /// Its name in the generated TypeScript.
    pub const fn ts_name(self) -> &'static str {
        match self {
            Writer::Ts => "ts",
            Writer::Core => "core",
            Writer::Both => "both",
        }
    }
}

/// How often a column is read (the layout rule of `api-and-models.md` section 3.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heat {
    /// Read for every live row, every frame.
    Hot,
    /// Read only for rows in the log, or rows a pass draws.
    Dirty,
    /// Read on an event: creation, picking, debugging, a load.
    Cold,
}

impl Heat {
    /// Its name in the generated TypeScript.
    pub const fn ts_name(self) -> &'static str {
        match self {
            Heat::Hot => "hot",
            Heat::Dirty => "dirty",
            Heat::Cold => "cold",
        }
    }
}

/// What a table is (R39): how it is written, and so whether it has the hidden columns, dirty groups and a log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TableKind {
    /// Written a row at a time through handles: the hidden `dirty` and `gen` columns come first, columns may name a
    /// dirty group, and the table has a log of written rows.
    Row,
    /// Rewritten whole each frame by one writer: no hidden column, no dirty group, no log. Its columns count from 0.
    List,
}

impl TableKind {
    /// Its name in the generated TypeScript.
    pub const fn ts_name(self) -> &'static str {
        match self {
            TableKind::Row => "row",
            TableKind::List => "list",
        }
    }
}

/// One column's layout and documentation.
#[derive(Clone, Copy, Debug)]
pub struct ColumnDesc {
    /// snake_case; TypeScript uses camelCase.
    pub name: &'static str,
    /// Its doc comment (not part of the version hash).
    pub doc: &'static str,
    /// The scalar of each lane.
    pub scalar: Scalar,
    /// Scalars a row holds (`[f32; 16]` is `F32 × 16`).
    pub lanes: u32,
    /// The alignment the declaration asked for (16 when it gave none); the base is at a multiple of
    /// `max(`[`COLUMN_ALIGN`]`, align)`.
    pub align: u32,
    pub writer: Writer,
    pub heat: Heat,
    /// The loops that read it (documentation, and the lint: a hot column names at least one).
    pub loops: &'static [&'static str],
    /// The dirty group whose mask bit a write of this column sets, if any. Always `None` in a list.
    pub group: Option<&'static str>,
}

impl ColumnDesc {
    /// A row's size in this column, in bytes.
    pub const fn stride(&self) -> u32 {
        self.lanes * self.scalar.size()
    }

    /// The multiple of bytes its base is at.
    pub const fn base_align(&self) -> u32 {
        if self.align > COLUMN_ALIGN {
            self.align
        } else {
            COLUMN_ALIGN
        }
    }
}

/// The hidden `dirty` column of every row table: the mask of the groups written since the log was read.
pub const HIDDEN_DIRTY: ColumnDesc = ColumnDesc {
    name: "dirty",
    doc: "Mask of the dirty groups written since the log was last read; the core clears it.\n",
    scalar: Scalar::U8,
    lanes: 1,
    align: COLUMN_ALIGN,
    writer: Writer::Both,
    heat: Heat::Hot,
    loops: &["log"],
    group: None,
};

/// The hidden `gen` column of every row table: the row's generation (R6), bumped by the core when it frees the row.
pub const HIDDEN_GEN: ColumnDesc = ColumnDesc {
    name: "gen",
    doc: "The row's generation: bumped when the core frees it, so a stale handle is refused.\n",
    scalar: Scalar::U16,
    lanes: 1,
    align: COLUMN_ALIGN,
    writer: Writer::Core,
    heat: Heat::Cold,
    loops: &["write_check"],
    group: None,
};

/// One table's layout, for the generator, the accessor and the tests. A separate type from
/// [`FamilyDesc`](crate::FamilyDesc): that struct is built by literal in the animation and tween crates.
#[derive(Clone, Copy, Debug)]
pub struct TableDesc {
    /// The Rust type's name (`Drawable`); TypeScript uses it in SCREAMING_SNAKE_CASE.
    pub name: &'static str,
    /// Its doc comment (not part of the version hash).
    pub doc: &'static str,
    /// The family's id.
    pub family: u8,
    /// The family's version.
    pub version: u16,
    /// The table's id, which `table_column_ptr` takes.
    pub id: u32,
    /// A row table or a list (R39).
    pub kind: TableKind,
    /// The type of a row index.
    pub rows: Scalar,
    /// The block's alignment: at least this, and at least every column's base alignment.
    pub align: u32,
    /// Every column, in memory order: a row table's hidden `dirty` and `gen` first, then the declared columns in
    /// order; a list's declared columns alone. A column's index here is what `table_column_ptr` takes.
    pub columns: &'static [ColumnDesc],
    /// The dirty groups, in order: group `i` is mask bit `1 << i`. Empty for a list.
    pub groups: &'static [&'static str],
}

/// Whether two strings are equal (`==` on `str` is not a `const fn`).
pub const fn str_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// Whether `group` is `None` or one of `groups` (the macro's lint).
pub const fn group_declared(groups: &[&str], group: Option<&str>) -> bool {
    let Some(group) = group else { return true };
    let mut i = 0;
    while i < groups.len() {
        if str_eq(groups[i], group) {
            return true;
        }
        i += 1;
    }
    false
}

const fn align_up(at: u64, to: u64) -> u64 {
    at.div_ceil(to) * to
}

impl TableDesc {
    /// The index of the column called `name`; a compile error (in a `const`) when there is none.
    pub const fn column_index(&self, name: &str) -> usize {
        let mut i = 0;
        while i < self.columns.len() {
            if str_eq(self.columns[i].name, name) {
                return i;
            }
            i += 1;
        }
        panic!("the table has no column of that name")
    }

    /// How many columns, a row table's hidden ones included.
    pub const fn column_count(&self) -> usize {
        self.columns.len()
    }

    /// The alignment of the block: the table's own, or the widest column's base alignment.
    pub const fn block_align(&self) -> u32 {
        let mut widest = if self.align > COLUMN_ALIGN {
            self.align
        } else {
            COLUMN_ALIGN
        };
        let mut i = 0;
        while i < self.columns.len() {
            if self.columns[i].base_align() > widest {
                widest = self.columns[i].base_align();
            }
            i += 1;
        }
        widest
    }

    /// Where column `index` starts, in bytes from the start of the block, for `capacity` rows: the layout rule.
    pub const fn column_offset(&self, index: usize, capacity: u32) -> u64 {
        let mut at = 0u64;
        let mut i = 0;
        while i <= index {
            let column = &self.columns[i];
            at = align_up(at, column.base_align() as u64);
            if i == index {
                return at;
            }
            at += capacity as u64 * column.stride() as u64;
            i += 1;
        }
        at
    }

    /// The block's size in bytes for `capacity` rows: the end of the last column.
    pub const fn block_bytes(&self, capacity: u32) -> u64 {
        if self.columns.is_empty() {
            return 0;
        }
        let last = self.columns.len() - 1;
        self.column_offset(last, capacity) + capacity as u64 * self.columns[last].stride() as u64
    }
}

/// A column of a table, typed by its row type: `Drawable::flags` is a `Col<u16>`. Made by
/// [`wire_columns!`](crate::wire_columns) only; it is an index that remembers what the column holds.
pub struct Col<T> {
    index: usize,
    row: PhantomData<fn() -> T>,
}

impl<T> Clone for Col<T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<T> Copy for Col<T> {}

impl<T> core::fmt::Debug for Col<T> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "Col({})", self.index)
    }
}

impl<T> Col<T> {
    #[doc(hidden)]
    pub const fn new(index: usize) -> Self {
        Col {
            index,
            row: PhantomData,
        }
    }

    /// The column's index in its table's [`TableDesc::columns`], which `table_column_ptr` takes.
    pub const fn index(self) -> usize {
        self.index
    }
}

#[doc(hidden)]
#[macro_export]
macro_rules! __wire_one {
    ($_t:tt) => {
        1usize
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __wire_heat {
    (hot) => {
        $crate::Heat::Hot
    };
    (dirty) => {
        $crate::Heat::Dirty
    };
    (cold) => {
        $crate::Heat::Cold
    };
}

/// Declares a table of columns: a type named after the table that describes it ([`TableDesc`]), names its columns
/// ([`Col`]) and is the accessor over their addresses in memory. `table` declares a row table, `list` a list (R39; see
/// the [module's documentation](crate::columns)).
///
/// ```
/// use myco_wire::wire_columns;
/// const FAMILY: u8 = 0x7d;
/// wire_columns! {
///     /// One drawn object.
///     pub table Thing: family(FAMILY, 1), id(1), rows(u32), align(16) {
///         /// Bit set.
///         hot   flags:  u16      @ Ts,   loop(cull, batch), group(FLAGS);
///         /// World bounds: min xyz, pad, max xyz, pad.
///         hot   bounds: [f32; 8] @ Core, loop(cull);
///         /// The matrix.
///         dirty world:  [f32; 16] @ Ts,  loop(upload), group(TRANSFORM), align(64);
///         /// The owner.
///         cold  owner:  u32      @ Ts,   loop(pick);
///     }
///     dirty_groups { TRANSFORM, FLAGS }
/// }
/// // dirty (1 B a row) is at 0, gen (2 B) at 112, flags at the next multiple of 16 after 112 + 200.
/// assert_eq!(Thing::DESC.column_offset(Thing::flags.index(), 100), 320);
/// assert_eq!(Thing::DESC.column_offset(Thing::world.index(), 100) % 64, 0);
/// ```
///
/// Each column is `heat name: type @ writer` then, in this order and each optional, `loop(a, b)` (the loops that read
/// it), `group(NAME)` (the dirty group a TypeScript write sets, one of `dirty_groups`) and `align(N)` (the base is at a
/// multiple of `max(16, N)`), then `;`. The type is a scalar or an array of one (`u16`, `[f32; 16]`) and is a single
/// token tree here, because `ty` may not be followed by `@`.
///
/// A **list** is declared with `list` in place of `table`. It has no hidden column, so its first column is index 0,
/// and neither `group(..)` nor `dirty_groups`:
///
/// ```
/// use myco_wire::{wire_columns, TableKind};
/// wire_columns! {
///     /// The ranges a frame draws, rewritten whole each frame.
///     pub list Ranges: family(0x7d, 1), id(2), rows(u32), align(16) {
///         /// First entry.
///         hot first: u32 @ Core, loop(upload);
///         /// Entries.
///         hot count: u32 @ Core, loop(upload);
///     }
/// }
/// assert_eq!(Ranges::DESC.kind, TableKind::List);
/// assert_eq!((Ranges::first.index(), Ranges::count.index(), Ranges::COLUMNS), (0, 1, 2));
/// assert_eq!(Ranges::DESC.column_offset(Ranges::count.index(), 100), 400);
/// ```
///
/// A hot column with no `loop` fails the build, as does a `group` that `dirty_groups` doesn't name, and a `group` on a
/// list's column:
///
/// ```compile_fail,E0080
/// use myco_wire::wire_columns;
/// wire_columns! {
///     /// A table.
///     pub table Bad: family(1, 1), id(1), rows(u32), align(16) {
///         /// Hot, and no loop reads it.
///         hot lonely: u32 @ Ts;
///     }
/// }
/// ```
///
/// ```compile_fail,E0080
/// use myco_wire::wire_columns;
/// wire_columns! {
///     /// A table.
///     pub table Bad: family(1, 1), id(1), rows(u32), align(16) {
///         /// Names a group nobody declared.
///         dirty mesh: u32 @ Ts, group(MESH);
///     }
///     dirty_groups { FLAGS }
/// }
/// ```
///
/// ```compile_fail
/// use myco_wire::wire_columns;
/// wire_columns! {
///     /// A list.
///     pub list Bad: family(1, 1), id(1), rows(u32), align(16) {
///         /// A list has no log, so no dirty group.
///         hot first: u32 @ Core, loop(upload), group(FLAGS);
///     }
/// }
/// ```
#[macro_export]
macro_rules! wire_columns {
    // A row table: the hidden `dirty` and `gen` columns, then the declared ones; dirty groups.
    (
        $(#[doc = $doc:literal])*
        $vis:vis table $name:ident : family($fid:expr, $fver:expr), id($tid:expr), rows($rows:ty), align($talign:expr) {
            $(
                $(#[doc = $cdoc:literal])*
                $heat:ident $cname:ident : $cty:tt @ $writer:ident
                    $(, loop($($lp:ident),* $(,)?))?
                    $(, group($grp:ident))?
                    $(, align($calign:expr))?
                ;
            )*
        }
        $( dirty_groups { $($g:ident),* $(,)? } )?
    ) => {
        $crate::__wire_table! {
            kind(Row),
            hidden { dirty: u8 = $crate::columns::HIDDEN_DIRTY, gen: u16 = $crate::columns::HIDDEN_GEN },
            docs { $(#[doc = $doc])* },
            $vis $name : family($fid, $fver), id($tid), rows($rows), align($talign),
            columns {
                $(
                    { $(#[doc = $cdoc])* } $heat $cname : $cty @ $writer,
                    loops($($($lp),*)?), group($($grp)?), align($($calign)?);
                )*
            },
            groups { $($($g),*)? }
        }
    };
    // A list: the declared columns alone, from index 0; no group on a column and no `dirty_groups`.
    (
        $(#[doc = $doc:literal])*
        $vis:vis list $name:ident : family($fid:expr, $fver:expr), id($tid:expr), rows($rows:ty), align($talign:expr) {
            $(
                $(#[doc = $cdoc:literal])*
                $heat:ident $cname:ident : $cty:tt @ $writer:ident
                    $(, loop($($lp:ident),* $(,)?))?
                    $(, align($calign:expr))?
                ;
            )*
        }
    ) => {
        $crate::__wire_table! {
            kind(List),
            hidden { },
            docs { $(#[doc = $doc])* },
            $vis $name : family($fid, $fver), id($tid), rows($rows), align($talign),
            columns {
                $(
                    { $(#[doc = $cdoc])* } $heat $cname : $cty @ $writer,
                    loops($($($lp),*)?), group(), align($($calign)?);
                )*
            },
            groups { }
        }
    };
}

/// What both forms of [`wire_columns!`](crate::wire_columns) expand to: the table's type, its [`TableDesc`], its
/// column names, the accessor and the lints. `hidden` lists the columns the kind puts in front of the declared ones.
#[doc(hidden)]
#[macro_export]
macro_rules! __wire_table {
    (
        kind($kind:ident),
        hidden { $( $hname:ident : $hty:ty = $hdesc:expr ),* },
        docs { $(#[doc = $doc:literal])* },
        $vis:vis $name:ident : family($fid:expr, $fver:expr), id($tid:expr), rows($rows:ty), align($talign:expr),
        columns {
            $(
                { $(#[doc = $cdoc:literal])* } $heat:ident $cname:ident : $cty:tt @ $writer:ident,
                loops($($lp:ident),*), group($($grp:ident)?), align($($calign:expr)?);
            )*
        },
        groups { $($g:ident),* }
    ) => {
        $(#[doc = $doc])*
        #[derive(Clone, Copy, Debug)]
        $vis struct $name {
            bases: [*mut u8; 0usize $( + $crate::__wire_one!($hname) )* $( + $crate::__wire_one!($cname) )*],
            capacity: u32,
        }

        #[allow(non_upper_case_globals, dead_code, unused_variables, clippy::missing_safety_doc)]
        impl $name {
            /// The table's layout.
            pub const DESC: $crate::TableDesc = $crate::TableDesc {
                name: stringify!($name),
                doc: concat!($($doc, "\n"),*),
                family: $fid,
                version: $fver,
                id: $tid,
                kind: $crate::TableKind::$kind,
                rows: <$rows as $crate::WireScalar>::SCALAR,
                align: $talign,
                columns: &[
                    $( $hdesc, )*
                    $(
                        $crate::ColumnDesc {
                            name: stringify!($cname),
                            doc: concat!($($cdoc, "\n"),*),
                            scalar: <$cty as $crate::WireScalar>::SCALAR,
                            lanes: <$cty as $crate::WireScalar>::LANES,
                            align: { let a: u32 = 16; $( let a: u32 = $calign; )? a },
                            writer: $crate::Writer::$writer,
                            heat: $crate::__wire_heat!($heat),
                            loops: &[$(stringify!($lp)),*],
                            group: {
                                let g: ::core::option::Option<&'static str> = ::core::option::Option::None;
                                $( let g = ::core::option::Option::Some(stringify!($grp)); )?
                                g
                            },
                        },
                    )*
                ],
                groups: &[$(stringify!($g)),*],
            };

            /// How many columns, a row table's hidden ones included.
            pub const COLUMNS: usize = Self::DESC.columns.len();

            $(
                #[doc = concat!("The hidden `", stringify!($hname), "` column.")]
                pub const $hname: $crate::Col<$hty> = $crate::Col::new(Self::DESC.column_index(stringify!($hname)));
            )*
            $(
                #[doc = concat!("Column `", stringify!($cname), "`.")]
                pub const $cname: $crate::Col<$cty> = $crate::Col::new(Self::DESC.column_index(stringify!($cname)));
            )*

            /// The block's size in bytes for `capacity` rows.
            pub const fn block_bytes(capacity: u32) -> u64 {
                Self::DESC.block_bytes(capacity)
            }

            /// The accessor over a block at `block` holding `capacity` rows, laid out by the layout rule.
            ///
            /// # Safety
            /// `block` is valid for reads and writes of `block_bytes(capacity)` bytes, aligned to
            /// `DESC.block_align()`, and stays so while the accessor and the slices it made are used.
            pub unsafe fn from_block(block: *mut u8, capacity: u32) -> Self {
                let mut bases = [::core::ptr::null_mut::<u8>(); Self::COLUMNS];
                let mut i = 0;
                while i < Self::COLUMNS {
                    bases[i] = block.add(Self::DESC.column_offset(i, capacity) as usize);
                    i += 1;
                }
                Self { bases, capacity }
            }

            /// The accessor over columns at the addresses the host exported (`table_column_ptr`).
            ///
            /// # Safety
            /// Each address is valid for `capacity` rows of its column, aligned to its base alignment, and stays so
            /// while the accessor and the slices it made are used.
            pub unsafe fn from_bases(bases: [*mut u8; Self::COLUMNS], capacity: u32) -> Self {
                Self { bases, capacity }
            }

            /// How many rows each column holds.
            pub fn capacity(&self) -> u32 {
                self.capacity
            }

            /// The address of column `index`.
            pub fn ptr_at(&self, index: usize) -> *mut u8 {
                self.bases[index]
            }

            /// Column `c` as a slice of `capacity` rows.
            ///
            /// # Safety
            /// No `&mut` of the same column is alive, and the memory is not written through another path meanwhile.
            pub unsafe fn column<T: $crate::WireScalar>(&self, c: $crate::Col<T>) -> &[T] {
                $crate::columns::slice(self.bases[c.index()], self.capacity)
            }

            /// Column `c` as a mutable slice of `capacity` rows.
            ///
            /// # Safety
            /// No other reference to the same column is alive. Different columns never overlap, so a loop may hold
            /// several at once.
            #[allow(clippy::mut_from_ref)]
            pub unsafe fn column_mut<T: $crate::WireScalar>(&self, c: $crate::Col<T>) -> &mut [T] {
                $crate::columns::slice_mut(self.bases[c.index()], self.capacity)
            }
        }

        // The lints: each is a compile error in the table's own module, naming the column.
        const _: () = assert!(
            $name::DESC.columns.len() <= $crate::columns::MAX_COLUMNS,
            concat!("table `", stringify!($name), "` has more than 32 columns"),
        );
        const _: () = assert!(
            matches!($name::DESC.rows, $crate::Scalar::U32),
            concat!("table `", stringify!($name), "`: rows(..) is u32"),
        );
        const _: () = assert!(
            $name::DESC.groups.len() <= $crate::columns::MAX_GROUPS,
            concat!("table `", stringify!($name), "` has more than 8 dirty groups: the dirty mask is a u8"),
        );
        $(
            const _: () = {
                let loops: &[&str] = &[$(stringify!($lp)),*];
                assert!(
                    !matches!($crate::__wire_heat!($heat), $crate::Heat::Hot) || !loops.is_empty(),
                    concat!("column `", stringify!($cname), "` of table `", stringify!($name), "` is hot, and no declared loop reads it"),
                );
                assert!(
                    $crate::columns::group_declared($name::DESC.groups, $name::DESC.columns[$name::$cname.index()].group),
                    concat!("column `", stringify!($cname), "` of table `", stringify!($name), "` names a group that dirty_groups does not declare"),
                );
            };
        )*
    };
}

/// A column's `len` rows at `base`.
///
/// # Safety
/// `base` is valid for reads of `len` values of `T`, aligned for `T`, and not written meanwhile.
#[inline]
pub unsafe fn slice<'a, T>(base: *mut u8, len: u32) -> &'a [T] {
    if len == 0 {
        return &[];
    }
    debug_assert!((base as usize).is_multiple_of(core::mem::align_of::<T>()));
    core::slice::from_raw_parts(base as *const T, len as usize)
}

/// A column's `len` rows at `base`, mutable.
///
/// # Safety
/// `base` is valid for reads and writes of `len` values of `T`, aligned for `T`, and no other reference to them is alive.
#[inline]
pub unsafe fn slice_mut<'a, T>(base: *mut u8, len: u32) -> &'a mut [T] {
    if len == 0 {
        return &mut [];
    }
    debug_assert!((base as usize).is_multiple_of(core::mem::align_of::<T>()));
    core::slice::from_raw_parts_mut(base as *mut T, len as usize)
}
