//! The consumer both Rust builds share: a frustum test over the render scene's columns, and the visible instances'
//! matrices written to an output buffer. `no_std` safe, raw pointers, scalar f32 (no fused multiply-add, so the result
//! matches the TypeScript version bit for bit). Plain pointers and lengths: a native host calls it the same way.

/// Six planes, four floats each (nx, ny, nz, d), pointing inwards. Entity i is skipped when `flags[i] & 1 == 0`.
/// The entity's world box is its translation (matrix elements 12..15) plus the local bounds (min xyz, max xyz).
#[inline(always)]
pub unsafe fn cull(
    mats: *const f32,
    bounds: *const f32,
    flags: *const u32,
    n: usize,
    planes: *const f32,
    out: *mut f32,
) -> u32 {
    let mut count: usize = 0;
    let mut i: usize = 0;
    while i < n {
        if *flags.add(i) & 1 != 0 {
            let m = mats.add(i * 16);
            let b = bounds.add(i * 6);
            let (tx, ty, tz) = (*m.add(12), *m.add(13), *m.add(14));
            let (minx, miny, minz) = (tx + *b, ty + *b.add(1), tz + *b.add(2));
            let (maxx, maxy, maxz) = (tx + *b.add(3), ty + *b.add(4), tz + *b.add(5));
            let mut inside = true;
            let mut p = 0;
            while p < 6 {
                let pl = planes.add(p * 4);
                let (nx, ny, nz, pw) = (*pl, *pl.add(1), *pl.add(2), *pl.add(3));
                let px = if nx >= 0.0 { maxx } else { minx };
                let py = if ny >= 0.0 { maxy } else { miny };
                let pz = if nz >= 0.0 { maxz } else { minz };
                let d = nx * px + ny * py + nz * pz + pw;
                if d < 0.0 {
                    inside = false;
                    break;
                }
                p += 1;
            }
            if inside {
                let o = out.add(count * 16);
                let mut k = 0;
                while k < 16 {
                    *o.add(k) = *m.add(k);
                    k += 1;
                }
                count += 1;
            }
        }
        i += 1;
    }
    count as u32
}

/// FNV-1a over the bits of the first `count` output matrices, then the count.
#[inline(always)]
pub unsafe fn checksum(out: *const u32, count: usize) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    let mut j = 0;
    while j < count * 16 {
        h = (h ^ *out.add(j)).wrapping_mul(16777619);
        j += 1;
    }
    (h ^ count as u32).wrapping_mul(16777619)
}
