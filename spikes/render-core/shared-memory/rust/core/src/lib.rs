//! The spike's wasm module: plain C ABI (no wasm-bindgen), the way a hot per-frame path would cross, and the way a
//! native host would call the same functions. Exports `mem_alloc`, `cull`, `checksum`, trivial functions for the
//! call-cost test, and loops that call imports.
#[path = "../../cull.rs"]
mod cull_impl;

use std::hint::black_box;

#[no_mangle]
pub extern "C" fn mem_alloc(size: usize) -> *mut u8 {
    unsafe { std::alloc::alloc(std::alloc::Layout::from_size_align_unchecked(size.max(16), 16)) }
}

#[no_mangle]
pub unsafe extern "C" fn cull(mats: *const f32, bounds: *const f32, flags: *const u32, n: usize, planes: *const f32, out: *mut f32) -> u32 {
    cull_impl::cull(mats, bounds, flags, n, planes, out)
}

#[no_mangle]
pub unsafe extern "C" fn checksum(out: *const u32, count: usize) -> u32 {
    cull_impl::checksum(out, count)
}

// ---- call cost: exported (JS calls these) ----
#[no_mangle]
pub extern "C" fn nop0() {}
#[no_mangle]
pub extern "C" fn nop0b() {
    black_box(1u8);
}
#[no_mangle]
pub extern "C" fn nop4ib(a: i32, b: i32, c: i32, d: i32) -> i32 {
    a ^ b ^ c ^ d
}
#[no_mangle]
pub extern "C" fn nop4i(a: i32, b: i32, c: i32, d: i32) -> i32 {
    a.wrapping_add(b).wrapping_add(c).wrapping_add(d)
}
#[no_mangle]
pub extern "C" fn nop8i(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32) -> i32 {
    a.wrapping_add(b).wrapping_add(c).wrapping_add(d).wrapping_add(e).wrapping_add(f).wrapping_add(g).wrapping_add(h)
}
#[no_mangle]
pub extern "C" fn nop4f(a: f64, b: f64, c: f64, d: f64) -> f64 {
    a + b + c + d
}
#[no_mangle]
pub extern "C" fn nop8f(a: f64, b: f64, c: f64, d: f64, e: f64, f: f64, g: f64, h: f64) -> f64 {
    a + b + c + d + e + f + g + h
}

// ---- call cost: imported (wasm calls these) ----
extern "C" {
    fn js0();
    fn js4i(a: i32, b: i32, c: i32, d: i32);
    fn js8i(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32);
    fn js4f(a: f64, b: f64, c: f64, d: f64);
    fn js8f(a: f64, b: f64, c: f64, d: f64, e: f64, f: f64, g: f64, h: f64);
}

#[no_mangle]
pub unsafe extern "C" fn loop_js0(n: u32) {
    for _ in 0..n {
        js0();
    }
}
#[no_mangle]
pub unsafe extern "C" fn loop_js4i(n: u32) {
    for i in 0..n as i32 {
        js4i(black_box(i), 1, 2, 3);
    }
}
#[no_mangle]
pub unsafe extern "C" fn loop_js8i(n: u32) {
    for i in 0..n as i32 {
        js8i(black_box(i), 1, 2, 3, 4, 5, 6, 7);
    }
}
#[no_mangle]
pub unsafe extern "C" fn loop_js4f(n: u32) {
    for i in 0..n {
        js4f(black_box(i as f64), 1.0, 2.0, 3.0);
    }
}
#[no_mangle]
pub unsafe extern "C" fn loop_js8f(n: u32) {
    for i in 0..n {
        js8f(black_box(i as f64), 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0);
    }
}

// Baselines: the same loops calling a non-inlined wasm function (loop and call overhead inside wasm).
#[inline(never)]
fn w0() {
    black_box(());
}
#[inline(never)]
fn w4(a: i32, b: i32, c: i32, d: i32) -> i32 {
    black_box(a.wrapping_add(b).wrapping_add(c).wrapping_add(d))
}
#[inline(never)]
fn w8(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32) -> i32 {
    black_box(a.wrapping_add(b).wrapping_add(c).wrapping_add(d).wrapping_add(e).wrapping_add(f).wrapping_add(g).wrapping_add(h))
}
#[no_mangle]
pub extern "C" fn loop_w0(n: u32) {
    for _ in 0..n {
        w0();
    }
}
#[no_mangle]
pub extern "C" fn loop_w4(n: u32) -> i32 {
    let mut s = 0;
    for i in 0..n as i32 {
        s = w4(black_box(i), 1, 2, 3).wrapping_add(s);
    }
    s
}
#[no_mangle]
pub extern "C" fn loop_w8(n: u32) -> i32 {
    let mut s = 0;
    for i in 0..n as i32 {
        s = w8(black_box(i), 1, 2, 3, 4, 5, 6, 7).wrapping_add(s);
    }
    s
}
