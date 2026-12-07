//! Dilation: every uncovered texel takes the average of its already-filled 8-neighbours, ring by ring outwards from
//! the covered texels (a breadth-first fill), so bilinear filtering and mipmaps never read black padding. Texels of an
//! atlas with nothing covered stay as they are.

/// Fills the texels whose `filled` is false, ring by ring. `channels` floats per texel in `data`. Marks them filled.
pub fn dilate(width: usize, height: usize, data: &mut [f32], channels: usize, filled: &mut [bool]) {
    let mut frontier: Vec<usize> = Vec::new();
    let neighbours = |i: usize| {
        let (x, y) = ((i % width) as i64, (i / width) as i64);
        let mut out = [usize::MAX; 8];
        let mut k = 0;
        for dy in -1..=1i64 {
            for dx in -1..=1i64 {
                if dx == 0 && dy == 0 {
                    continue;
                }
                let (nx, ny) = (x + dx, y + dy);
                if nx >= 0 && ny >= 0 && nx < width as i64 && ny < height as i64 {
                    out[k] = ny as usize * width + nx as usize;
                }
                k += 1;
            }
        }
        out
    };
    let mut queued = vec![false; width * height];
    for i in 0..width * height {
        if !filled[i] && neighbours(i).iter().any(|&j| j != usize::MAX && filled[j]) {
            frontier.push(i);
            queued[i] = true;
        }
    }
    let mut acc = vec![0.0f32; channels];
    while !frontier.is_empty() {
        // Compute the whole ring from the previous rings, then mark it filled.
        let mut values: Vec<f32> = Vec::with_capacity(frontier.len() * channels);
        for &i in &frontier {
            acc.iter_mut().for_each(|a| *a = 0.0);
            let mut n = 0;
            for j in neighbours(i) {
                if j != usize::MAX && filled[j] {
                    for c in 0..channels {
                        acc[c] += data[j * channels + c];
                    }
                    n += 1;
                }
            }
            let inv = 1.0 / n.max(1) as f32;
            values.extend(acc.iter().map(|a| a * inv));
        }
        for (k, &i) in frontier.iter().enumerate() {
            data[i * channels..(i + 1) * channels]
                .copy_from_slice(&values[k * channels..(k + 1) * channels]);
            filled[i] = true;
        }
        let mut next = Vec::new();
        for &i in &frontier {
            for j in neighbours(i) {
                if j != usize::MAX && !filled[j] && !queued[j] {
                    queued[j] = true;
                    next.push(j);
                }
            }
        }
        frontier = next;
    }
}
