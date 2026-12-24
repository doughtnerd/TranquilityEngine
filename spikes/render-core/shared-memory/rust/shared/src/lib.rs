//! The consumer again, built `no_std` with the atomics target feature on stable Rust and an imported shared memory,
//! so a Worker can run it over the columns the page thread writes. Exports `cull` and `checksum` only.
#![no_std]
#[path = "../../cull.rs"]
mod cull_impl;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn cull(mats: *const f32, bounds: *const f32, flags: *const u32, n: usize, planes: *const f32, out: *mut f32) -> u32 {
    cull_impl::cull(mats, bounds, flags, n, planes, out)
}

#[no_mangle]
pub unsafe extern "C" fn checksum(out: *const u32, count: usize) -> u32 {
    cull_impl::checksum(out, count)
}
