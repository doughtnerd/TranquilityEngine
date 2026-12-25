//! The backend-equality harness's cases, shared by `tests/*.rs` (host: `sse::F4` on x86_64 and `neon::F4` on aarch64,
//! each against `scalar::F4`) and
//! `wasm-check/` (wasm: `wasm::F4` against `scalar::F4`), both of which include this file with `#[path]`. It is not
//! part of the `myco-simd` crate. Core only (no heap), so the wasm module needs no allocator.
//!
//! Two kinds of check, both driven by the [`OPS`] table (one row per operation of `F4`):
//!
//! - [`equality`]: seeded inputs (±0, ±inf, denormals, huge and tiny magnitudes, and NaN where the operation's
//!   contract takes it) go through a reference backend and a subject backend, and the results are compared bit for
//!   bit (for the four operations that round and can make a NaN, "both NaN" counts as equal: the payload of a NaN
//!   made by arithmetic is the hardware's choice).
//! - [`known`]: hand-computed answers for one backend alone, so a leaf can check its own backend before the others
//!   exist.
//!
//! Inputs obey each operation's contract: no NaN into `min`, `max`, `hmin`, `hmax`; no `+0.0`/`-0.0` pair there either
//! (the backends differ on which zero they return); canonical masks where an operation takes a mask.
#![allow(dead_code, clippy::needless_range_loop, clippy::type_complexity)]

/// Four result words: the lanes' bits, or `[value, 0, 0, 0]` for a `bool`, `u32` or `f32` result.
pub type Out = [u32; 4];

/// The operations of `F4` as the harness calls them. Implemented for each backend by `impl_vec4!` below.
pub trait Vec4: Copy {
    fn splat(x: f32) -> Self;
    fn new(a: f32, b: f32, c: f32, d: f32) -> Self;
    fn load(p: &[f32; 4]) -> Self;
    fn store(self, p: &mut [f32; 4]);
    fn add(self, o: Self) -> Self;
    fn mul(self, o: Self) -> Self;
    fn min(self, o: Self) -> Self;
    fn max(self, o: Self) -> Self;
    fn ge(self, o: Self) -> Self;
    fn and(self, o: Self) -> Self;
    fn select(mask: Self, a: Self, b: Self) -> Self;
    fn any(self) -> bool;
    fn hmin(self) -> f32;
    fn to_array(self) -> [f32; 4];
    fn sub(self, o: Self) -> Self;
    fn div(self, o: Self) -> Self;
    fn abs(self) -> Self;
    fn neg(self) -> Self;
    fn lt(self, o: Self) -> Self;
    fn le(self, o: Self) -> Self;
    fn or(self, o: Self) -> Self;
    fn andnot(self, o: Self) -> Self;
    fn bitmask(self) -> u32;
    fn all(self) -> bool;
    fn hmax(self) -> f32;
    fn unpack_lo(self, o: Self) -> Self;
    fn unpack_hi(self, o: Self) -> Self;
    fn movelh(self, o: Self) -> Self;
    fn movehl(self, o: Self) -> Self;
    fn dup<const I: usize>(self) -> Self;
    fn from_f64_pair(lo: f64, hi: f64) -> Self;
}

macro_rules! impl_vec4 {
    ($t:ty) => {
        impl Vec4 for $t {
            fn splat(x: f32) -> Self {
                <$t>::splat(x)
            }
            fn new(a: f32, b: f32, c: f32, d: f32) -> Self {
                <$t>::new(a, b, c, d)
            }
            fn load(p: &[f32; 4]) -> Self {
                unsafe { <$t>::load(p.as_ptr()) }
            }
            fn store(self, p: &mut [f32; 4]) {
                unsafe { <$t>::store(self, p.as_mut_ptr()) }
            }
            fn add(self, o: Self) -> Self {
                <$t>::add(self, o)
            }
            fn mul(self, o: Self) -> Self {
                <$t>::mul(self, o)
            }
            fn min(self, o: Self) -> Self {
                <$t>::min(self, o)
            }
            fn max(self, o: Self) -> Self {
                <$t>::max(self, o)
            }
            fn ge(self, o: Self) -> Self {
                <$t>::ge(self, o)
            }
            fn and(self, o: Self) -> Self {
                <$t>::and(self, o)
            }
            fn select(mask: Self, a: Self, b: Self) -> Self {
                <$t>::select(mask, a, b)
            }
            fn any(self) -> bool {
                <$t>::any(self)
            }
            fn hmin(self) -> f32 {
                <$t>::hmin(self)
            }
            fn to_array(self) -> [f32; 4] {
                <$t>::to_array(self)
            }
            fn sub(self, o: Self) -> Self {
                <$t>::sub(self, o)
            }
            fn div(self, o: Self) -> Self {
                <$t>::div(self, o)
            }
            fn abs(self) -> Self {
                <$t>::abs(self)
            }
            fn neg(self) -> Self {
                <$t>::neg(self)
            }
            fn lt(self, o: Self) -> Self {
                <$t>::lt(self, o)
            }
            fn le(self, o: Self) -> Self {
                <$t>::le(self, o)
            }
            fn or(self, o: Self) -> Self {
                <$t>::or(self, o)
            }
            fn andnot(self, o: Self) -> Self {
                <$t>::andnot(self, o)
            }
            fn bitmask(self) -> u32 {
                <$t>::bitmask(self)
            }
            fn all(self) -> bool {
                <$t>::all(self)
            }
            fn hmax(self) -> f32 {
                <$t>::hmax(self)
            }
            fn unpack_lo(self, o: Self) -> Self {
                <$t>::unpack_lo(self, o)
            }
            fn unpack_hi(self, o: Self) -> Self {
                <$t>::unpack_hi(self, o)
            }
            fn movelh(self, o: Self) -> Self {
                <$t>::movelh(self, o)
            }
            fn movehl(self, o: Self) -> Self {
                <$t>::movehl(self, o)
            }
            fn dup<const I: usize>(self) -> Self {
                <$t>::dup::<I>(self)
            }
            fn from_f64_pair(lo: f64, hi: f64) -> Self {
                <$t>::from_f64_pair(lo, hi)
            }
        }
    };
}

impl_vec4!(myco_simd::scalar::F4);
#[cfg(target_arch = "x86_64")]
impl_vec4!(myco_simd::sse::F4);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
impl_vec4!(myco_simd::wasm::F4);
#[cfg(target_arch = "aarch64")]
impl_vec4!(myco_simd::neon::F4);

/// How a case's two zeros may be paired (`min` and `max` exclude opposite-sign zero pairs; so do the horizontals).
#[derive(Clone, Copy, PartialEq)]
pub enum Zeros {
    /// Any zeros.
    Any,
    /// No lane pairs `+0.0` with `-0.0` between the first and second input.
    NotOpposite,
    /// The first input does not hold zeros of both signs.
    NotMixedWithin,
}

/// One row of [`OPS`].
pub struct Op {
    pub name: &'static str,
    /// Inputs may be NaN (and, as raw bit patterns, any other float).
    pub nan_in: bool,
    /// A result that is a NaN equals any other NaN (arithmetic that can make a NaN).
    pub nan_eq: bool,
    /// Which of the three inputs are canonical masks (every lane all-ones or all-zero).
    pub masks: [bool; 3],
    pub zeros: Zeros,
}

const fn op(name: &'static str) -> Op {
    Op {
        name,
        nan_in: true,
        nan_eq: false,
        masks: [false; 3],
        zeros: Zeros::Any,
    }
}

/// Every operation of `F4`, existing ones first, then the ones P2b added.
pub const OPS: [Op; 34] = [
    op("splat"),
    op("new"),
    op("load"),
    op("store"),
    Op {
        nan_eq: true,
        ..op("add")
    },
    Op {
        nan_eq: true,
        ..op("mul")
    },
    Op {
        nan_in: false,
        zeros: Zeros::NotOpposite,
        ..op("min")
    },
    Op {
        nan_in: false,
        zeros: Zeros::NotOpposite,
        ..op("max")
    },
    op("ge"),
    op("and"),
    Op {
        masks: [true, false, false],
        ..op("select")
    },
    Op {
        masks: [true, false, false],
        ..op("any")
    },
    Op {
        nan_in: false,
        zeros: Zeros::NotMixedWithin,
        ..op("hmin")
    },
    op("to_array"),
    Op {
        nan_eq: true,
        ..op("sub")
    },
    Op {
        nan_eq: true,
        ..op("div")
    },
    op("abs"),
    op("neg"),
    op("lt"),
    op("le"),
    op("or"),
    op("andnot"),
    op("bitmask"),
    op("all"),
    Op {
        nan_in: false,
        zeros: Zeros::NotMixedWithin,
        ..op("hmax")
    },
    op("unpack_lo"),
    op("unpack_hi"),
    op("movelh"),
    op("movehl"),
    op("dup0"),
    op("dup1"),
    op("dup2"),
    op("dup3"),
    Op {
        nan_eq: true,
        ..op("from_f64_pair")
    },
];

/// Index of the first operation P2b added (`sub`): the rows before it exist, and pass, today.
pub const FIRST_NEW_OP: usize = 14;

fn bits(a: [f32; 4]) -> Out {
    [
        a[0].to_bits(),
        a[1].to_bits(),
        a[2].to_bits(),
        a[3].to_bits(),
    ]
}

fn word(x: u32) -> Out {
    [x, 0, 0, 0]
}

/// Runs the operation named `name` on backend `V` and returns its result as words. `a`, `b`, `c` are the inputs
/// (`select` takes the mask in `a`, its first choice in `b` and its second in `c`).
pub fn eval<V: Vec4>(name: &str, a: [f32; 4], b: [f32; 4], c: [f32; 4]) -> Out {
    let (va, vb, vc) = (V::load(&a), V::load(&b), V::load(&c));
    match name {
        "splat" => bits(V::splat(a[0]).to_array()),
        "new" => bits(V::new(a[0], a[1], a[2], a[3]).to_array()),
        "load" => bits(va.to_array()),
        "store" => {
            let mut o = [0f32; 4];
            V::new(a[0], a[1], a[2], a[3]).store(&mut o);
            bits(o)
        }
        "add" => bits(va.add(vb).to_array()),
        "mul" => bits(va.mul(vb).to_array()),
        "min" => bits(va.min(vb).to_array()),
        "max" => bits(va.max(vb).to_array()),
        "ge" => bits(va.ge(vb).to_array()),
        "and" => bits(va.and(vb).to_array()),
        "select" => bits(V::select(va, vb, vc).to_array()),
        "any" => word(va.any() as u32),
        "hmin" => word(va.hmin().to_bits()),
        "to_array" => bits(va.to_array()),
        "sub" => bits(va.sub(vb).to_array()),
        "div" => bits(va.div(vb).to_array()),
        "abs" => bits(va.abs().to_array()),
        "neg" => bits(va.neg().to_array()),
        "lt" => bits(va.lt(vb).to_array()),
        "le" => bits(va.le(vb).to_array()),
        "or" => bits(va.or(vb).to_array()),
        "andnot" => bits(va.andnot(vb).to_array()),
        "bitmask" => word(va.bitmask()),
        "all" => word(va.all() as u32),
        "hmax" => word(va.hmax().to_bits()),
        "unpack_lo" => bits(va.unpack_lo(vb).to_array()),
        "unpack_hi" => bits(va.unpack_hi(vb).to_array()),
        "movelh" => bits(va.movelh(vb).to_array()),
        "movehl" => bits(va.movehl(vb).to_array()),
        "dup0" => bits(va.dup::<0>().to_array()),
        "dup1" => bits(va.dup::<1>().to_array()),
        "dup2" => bits(va.dup::<2>().to_array()),
        "dup3" => bits(va.dup::<3>().to_array()),
        // The products of two f32 are exact in f64, so the conversion meets every rounding case (ties, overflow,
        // denormal results, underflow) with ordinary inputs.
        "from_f64_pair" => {
            bits(V::from_f64_pair(a[0] as f64 * b[0] as f64, a[1] as f64 * b[1] as f64).to_array())
        }
        _ => panic!("the harness has no operation named {name}"),
    }
}

fn is_nan_bits(w: u32) -> bool {
    f32::from_bits(w).is_nan()
}

fn same(op: &Op, r: Out, s: Out) -> bool {
    (0..4).all(|i| r[i] == s[i] || (op.nan_eq && is_nan_bits(r[i]) && is_nan_bits(s[i])))
}

/// A seeded generator (splitmix64).
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

/// The edge values every operation sees, in every lane: both zeros, infinities, the smallest normal, denormals (the
/// smallest, and a few in the middle of the range), the largest finite, ties and small integers.
const SPECIALS: [f32; 20] = [
    0.0,
    -0.0,
    1.0,
    -1.0,
    0.5,
    3.0,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::MIN_POSITIVE,
    -f32::MIN_POSITIVE,
    1e-40,
    -1e-40,
    f32::MAX,
    -f32::MAX,
    1e-20,
    1e20,
    16777216.0, // 2^24: the first integer whose neighbour is not representable
    -7.25,
    f32::from_bits(1),
    f32::from_bits(0x8000_0777),
];

/// NaNs: quiet, negative with a payload, signalling.
const NANS: [f32; 3] = [
    f32::NAN,
    f32::from_bits(0xFFC0_0001),
    f32::from_bits(0x7F80_0001),
];

fn special(op: &Op, i: usize) -> f32 {
    let n = SPECIALS.len() + if op.nan_in { NANS.len() } else { 0 };
    let i = i % n;
    if i < SPECIALS.len() {
        SPECIALS[i]
    } else {
        NANS[i - SPECIALS.len()]
    }
}

fn random_normal(rng: &mut Rng) -> f32 {
    let r = rng.next();
    let sign = (r >> 63) as u32;
    // Exponents from 2^-70 to 2^70: sums and products stay mostly finite, and some overflow or underflow.
    let exp = 127 - 70 + ((r >> 32) as u32 % 141);
    f32::from_bits(sign << 31 | exp << 23 | (r as u32 & 0x7F_FFFF))
}

fn random_lane(rng: &mut Rng, op: &Op) -> f32 {
    let r = rng.next();
    if r % 8 < 3 {
        special(op, (r >> 8) as usize)
    } else {
        random_normal(rng)
    }
}

/// Makes a case obey the operation's contract (the zero rules and the masks).
fn conform(op: &Op, rng: &mut Rng, x: &mut [[f32; 4]; 3]) {
    match op.zeros {
        Zeros::Any => {}
        Zeros::NotOpposite => {
            for i in 0..4 {
                let (a, b) = (x[0][i], x[1][i]);
                if a == 0.0 && b == 0.0 && a.is_sign_negative() != b.is_sign_negative() {
                    x[1][i] = a;
                }
            }
        }
        Zeros::NotMixedWithin => {
            let neg = x[0].iter().any(|v| *v == 0.0 && v.is_sign_negative());
            let pos = x[0].iter().any(|v| *v == 0.0 && v.is_sign_positive());
            if neg && pos {
                for v in x[0].iter_mut() {
                    if *v == 0.0 {
                        *v = 0.0;
                    }
                }
            }
        }
    }
    for k in 0..3 {
        if op.masks[k] {
            for i in 0..4 {
                x[k][i] = f32::from_bits(if rng.next() & 1 == 1 { u32::MAX } else { 0 });
            }
        }
    }
}

const RANDOM_CASES: usize = 4000;

/// Calls `f` with each case of `op`: every pairing of the specials across the lanes, then seeded random cases (a
/// quarter of the second inputs repeat or negate the first's lane, so equal and opposite operands are common).
/// Stops at the first `false`.
fn each_case(op: &Op, seed: u64, f: &mut dyn FnMut([[f32; 4]; 3]) -> bool) {
    let mut rng = Rng(seed);
    let n = SPECIALS.len() + if op.nan_in { NANS.len() } else { 0 };
    for i in 0..n {
        for j in 0..n {
            let mut x = [[0f32; 4]; 3];
            for l in 0..4 {
                x[0][l] = special(op, i + l);
                x[1][l] = special(op, j + 2 * l);
                x[2][l] = special(op, i + j + l);
            }
            conform(op, &mut rng, &mut x);
            if !f(x) {
                return;
            }
        }
    }
    for _ in 0..RANDOM_CASES {
        let mut x = [[0f32; 4]; 3];
        for k in 0..3 {
            for l in 0..4 {
                x[k][l] = random_lane(&mut rng, op);
            }
        }
        for l in 0..4 {
            match rng.next() % 8 {
                0 | 1 => x[1][l] = x[0][l],
                2 => x[1][l] = -x[0][l],
                _ => {}
            }
        }
        conform(op, &mut rng, &mut x);
        if !f(x) {
            return;
        }
    }
}

/// The first disagreement between two backends.
#[derive(Clone, Copy)]
pub struct Failure {
    /// Index into [`OPS`].
    pub op: usize,
    pub inputs: [Out; 3],
    pub expected: Out,
    pub got: Out,
}

/// Runs operation `op` (an index into [`OPS`]) through `R` (the reference) and `S` (the subject) on every case.
/// `Ok(n)` is the number of cases compared; `Err` is the first disagreement.
pub fn equality<R: Vec4, S: Vec4>(op: usize) -> Result<u32, Failure> {
    let o = &OPS[op];
    let mut count = 0u32;
    let mut failure = None;
    each_case(o, 0x5EED_0000 + op as u64, &mut |x| {
        let expected = eval::<R>(o.name, x[0], x[1], x[2]);
        let got = eval::<S>(o.name, x[0], x[1], x[2]);
        count += 1;
        if same(o, expected, got) {
            true
        } else {
            failure = Some(Failure {
                op,
                inputs: [bits(x[0]), bits(x[1]), bits(x[2])],
                expected,
                got,
            });
            false
        }
    });
    match failure {
        Some(f) => Err(f),
        None => Ok(count),
    }
}

/// The index of the operation named `name` in [`OPS`].
pub fn op_index(name: &str) -> usize {
    OPS.iter()
        .position(|o| o.name == name)
        .unwrap_or_else(|| panic!("the harness has no operation named {name}"))
}

const T: f32 = f32::from_bits(u32::MAX);
const NAN: f32 = f32::NAN;
const INF: f32 = f32::INFINITY;
const NINF: f32 = f32::NEG_INFINITY;
const Z4: [f32; 4] = [0.0; 4];

const fn fb(a: [f32; 4]) -> Out {
    [
        a[0].to_bits(),
        a[1].to_bits(),
        a[2].to_bits(),
        a[3].to_bits(),
    ]
}

/// Hand-computed answers: `(operation, a, b, c, expected words)`.
#[rustfmt::skip]
const KNOWN: &[(&str, [f32; 4], [f32; 4], [f32; 4], Out)] = &[
    ("splat", [2.5, 0.0, 0.0, 0.0], Z4, Z4, fb([2.5; 4])),
    ("new", [1.0, -2.0, 3.0, 4.0], Z4, Z4, fb([1.0, -2.0, 3.0, 4.0])),
    ("load", [1.0, -2.0, 3.0, -0.0], Z4, Z4, fb([1.0, -2.0, 3.0, -0.0])),
    ("store", [1.0, -2.0, 3.0, -0.0], Z4, Z4, fb([1.0, -2.0, 3.0, -0.0])),
    ("add", [1.0, 2.0, 3.0, -0.0], [0.5, -2.0, 4.0, -0.0], Z4, fb([1.5, 0.0, 7.0, -0.0])),
    ("mul", [2.0, -3.0, INF, 0.0], [0.5, 4.0, -2.0, -1.0], Z4, fb([1.0, -12.0, NINF, -0.0])),
    ("min", [1.0, -2.0, INF, 3.0], [2.0, -3.0, 5.0, 3.0], Z4, fb([1.0, -3.0, 5.0, 3.0])),
    ("max", [1.0, -2.0, INF, 3.0], [2.0, -3.0, 5.0, 3.0], Z4, fb([2.0, -2.0, INF, 3.0])),
    ("ge", [1.0, 2.0, 3.0, NAN], [1.0, 3.0, 2.0, 0.0], Z4, fb([T, 0.0, T, 0.0])),
    ("and", [1.0, -2.0, 3.0, 4.0], [T, 0.0, T, 0.0], Z4, fb([1.0, 0.0, 3.0, 0.0])),
    ("select", [T, 0.0, 0.0, T], [1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], fb([1.0, 6.0, 7.0, 4.0])),
    ("any", [0.0, 0.0, 0.0, T], Z4, Z4, [1, 0, 0, 0]),
    ("any", Z4, Z4, Z4, [0, 0, 0, 0]),
    ("hmin", [3.0, -1.0, 4.0, 0.5], Z4, Z4, [(-1.0f32).to_bits(), 0, 0, 0]),
    ("to_array", [1.0, 2.0, 3.0, 4.0], Z4, Z4, fb([1.0, 2.0, 3.0, 4.0])),
    ("sub", [5.0, 1.0, -1.0, INF], [2.0, 3.0, -1.0, 5.0], Z4, fb([3.0, -2.0, 0.0, INF])),
    ("div", [1.0, -1.0, INF, 6.0], [2.0, 4.0, 2.0, -3.0], Z4, fb([0.5, -0.25, INF, -2.0])),
    ("div", [1.0, -1.0, 1.0, -1.0], [0.0, 0.0, -0.0, -0.0], Z4, fb([INF, NINF, NINF, INF])),
    ("abs", [-1.0, -0.0, NINF, 2.0], Z4, Z4, fb([1.0, 0.0, INF, 2.0])),
    ("neg", [1.0, -0.0, 0.0, NINF], Z4, Z4, fb([-1.0, 0.0, -0.0, INF])),
    ("lt", [1.0, 2.0, 3.0, -0.0], [2.0, 2.0, 1.0, 0.0], Z4, fb([T, 0.0, 0.0, 0.0])),
    ("le", [1.0, 2.0, 3.0, -0.0], [2.0, 2.0, 1.0, 0.0], Z4, fb([T, T, 0.0, T])),
    ("lt", [NAN, 1.0, NAN, 1.0], [1.0, NAN, NAN, 1.0], Z4, fb([0.0; 4])),
    ("or", [T, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, T], Z4, fb([T, 0.0, 1.0, T])),
    ("andnot", [T, 0.0, T, 0.0], [1.0, 2.0, 3.0, 4.0], Z4, fb([0.0, 2.0, 0.0, 4.0])),
    ("bitmask", [-1.0, 1.0, -0.0, 2.0], Z4, Z4, [0b0101, 0, 0, 0]),
    ("all", [-1.0, -2.0, -3.0, -4.0], Z4, Z4, [1, 0, 0, 0]),
    ("all", [-1.0, -2.0, -3.0, 4.0], Z4, Z4, [0, 0, 0, 0]),
    ("hmax", [3.0, -1.0, 4.0, 0.5], Z4, Z4, [4.0f32.to_bits(), 0, 0, 0]),
    ("unpack_lo", [1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], Z4, fb([1.0, 5.0, 2.0, 6.0])),
    ("unpack_hi", [1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], Z4, fb([3.0, 7.0, 4.0, 8.0])),
    ("movelh", [1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], Z4, fb([1.0, 2.0, 5.0, 6.0])),
    ("movehl", [1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0], Z4, fb([7.0, 8.0, 3.0, 4.0])),
    ("dup0", [1.0, 2.0, 3.0, 4.0], Z4, Z4, fb([1.0; 4])),
    ("dup1", [1.0, 2.0, 3.0, 4.0], Z4, Z4, fb([2.0; 4])),
    ("dup2", [1.0, 2.0, 3.0, 4.0], Z4, Z4, fb([3.0; 4])),
    ("dup3", [1.0, 2.0, 3.0, 4.0], Z4, Z4, fb([4.0; 4])),
    // (a0 * b0, a1 * b1) as f64, then to f32; lanes 2 and 3 are +0.0.
    ("from_f64_pair", [2.0, 3.0, 9.0, 9.0], [0.5, -1.0, 9.0, 9.0], Z4, fb([1.0, -3.0, 0.0, 0.0])),
    ("from_f64_pair", [1e30, -1e30, 0.0, 0.0], [1e30, 1e30, 0.0, 0.0], Z4, fb([INF, NINF, 0.0, 0.0])),
    ("from_f64_pair", [1e-30, 1.0, 0.0, 0.0], [1e-30, 1.0, 0.0, 0.0], Z4, fb([0.0, 1.0, 0.0, 0.0])),
    // Edge rows (task C14, for the NEON backend and every other): denormals are kept, never flushed to zero; ties
    // round to even; a NaN that is only copied or masked keeps its payload; NaN and infinity in the masks.
    // (1 + 2^-12)^2 = 1 + 2^-11 + 2^-24, a tie that rounds down to even; one ulp more in `b` rounds up; 2^-127 is
    // a denormal f32 (no flush to zero in the conversion); lane 3 is +0.0 whatever the inputs.
    ("from_f64_pair", [fbits(0x3F80_0800), fbits(0x3F80_0800), 9.0, 9.0], [fbits(0x3F80_0800), fbits(0x3F80_0801), 9.0, 9.0],
        Z4, fb([fbits(0x3F80_1000), fbits(0x3F80_1002), 0.0, 0.0])),
    ("from_f64_pair", [f32::MIN_POSITIVE, -f32::MIN_POSITIVE, 0.0, 0.0], [0.5, 0.5, 0.0, 0.0], Z4,
        fb([fbits(0x0040_0000), fbits(0x8040_0000), 0.0, 0.0])),
    // The smallest denormal doubled; -tiny + tiny is +0.0; overflow to infinity; -0.0 + 0.0 is +0.0.
    ("add", [fbits(1), fbits(0x8000_0001), f32::MAX, -0.0], [fbits(1), fbits(1), f32::MAX, 0.0], Z4,
        fb([fbits(2), 0.0, INF, 0.0])),
    // A denormal result, its negative, half the smallest denormal (a tie: to even, which is +0.0), overflow.
    ("mul", [f32::MIN_POSITIVE, -f32::MIN_POSITIVE, fbits(1), f32::MAX], [0.5, 0.5, 0.5, -2.0], Z4,
        fb([fbits(0x0040_0000), fbits(0x8040_0000), 0.0, NINF])),
    // Denormals compare as numbers (with flush to zero, the first two lanes would be false).
    ("lt", [fbits(1), fbits(0x8000_0001), 0.0, NAN], [fbits(2), 0.0, fbits(1), NAN], Z4, fb([T, T, T, 0.0])),
    ("ge", [fbits(2), 0.0, -0.0, NINF], [fbits(1), fbits(0x8000_0001), 0.0, NINF], Z4, fb([T, T, T, T])),
    // NaN payloads survive abs and neg (a negative quiet NaN with a payload, a signalling NaN), and so do denormals.
    ("abs", [fbits(0xFFC0_0001), fbits(0x7F80_0001), fbits(0x8000_0001), -1e-40], Z4, Z4,
        fb([fbits(0x7FC0_0001), fbits(0x7F80_0001), fbits(1), 1e-40])),
    ("neg", [fbits(0xFFC0_0001), fbits(0x7F80_0001), fbits(1), 0.0], Z4, Z4,
        fb([fbits(0x7FC0_0001), fbits(0xFF80_0001), fbits(0x8000_0001), -0.0])),
    // A selected or copied NaN keeps its bits.
    ("select", [T, 0.0, T, 0.0], [fbits(0x7F80_0001), 1.0, fbits(0xFFC0_0001), 2.0], [3.0, fbits(0x7FC0_1234), 4.0, 5.0],
        fb([fbits(0x7F80_0001), fbits(0x7FC0_1234), fbits(0xFFC0_0001), 5.0])),
    ("movehl", [fbits(0x7F80_0001), 2.0, -0.0, 4.0], [5.0, 6.0, fbits(0xFFC0_0001), fbits(1)], Z4,
        fb([fbits(0xFFC0_0001), fbits(1), -0.0, 4.0])),
    // Sign bits of a negative NaN, a positive NaN, -0.0 and -inf.
    ("bitmask", [fbits(0xFFC0_0001), NAN, -0.0, NINF], Z4, Z4, [0b1101, 0, 0, 0]),
    // The horizontals with infinities and denormals.
    ("hmin", [INF, fbits(0x8000_0001), 0.0, fbits(1)], Z4, Z4, [0x8000_0001, 0, 0, 0]),
    ("hmax", [NINF, fbits(1), fbits(0x8000_0001), -f32::MAX], Z4, Z4, [1, 0, 0, 0]),
];

/// An `f32` from its bits (for the edge rows of [`KNOWN`]).
const fn fbits(b: u32) -> f32 {
    f32::from_bits(b)
}

/// Where a hand-computed answer disagreed.
#[derive(Clone, Copy)]
pub struct KnownFailure {
    pub inputs: [Out; 3],
    pub expected: Out,
    pub got: Out,
}

/// Checks backend `V` alone against the hand-computed answers for the operation named `name`. `Ok(n)` is the number
/// of answers checked.
pub fn known<V: Vec4>(name: &str) -> Result<u32, KnownFailure> {
    let o = &OPS[op_index(name)];
    let mut n = 0;
    for (op_name, a, b, c, expected) in KNOWN {
        if *op_name != name {
            continue;
        }
        n += 1;
        let got = eval::<V>(name, *a, *b, *c);
        if !same(o, *expected, got) {
            return Err(KnownFailure {
                inputs: [bits(*a), bits(*b), bits(*c)],
                expected: *expected,
                got,
            });
        }
    }
    assert!(n > 0, "no hand-computed answer for {name}");
    Ok(n)
}
