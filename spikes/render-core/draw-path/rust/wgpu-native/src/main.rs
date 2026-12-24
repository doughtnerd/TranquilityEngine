//! The same draw-core on a native GPU (no webview), rendering to an offscreen texture.
//! usage: wgpu-native <scene.bin> <out_dir> [--frames N] [--warmup N] [--modes 0,1,2,3] [--backend dx12|vulkan] [--no-timing]
use std::time::Instant;
use draw_core::DrawCore;

fn blobs(b: &[u8]) -> Vec<&[u8]> {
    let (mut p, mut v) = (0, vec![]);
    while p < b.len() {
        let n = u32::from_le_bytes(b[p..p + 4].try_into().unwrap()) as usize;
        v.push(&b[p + 4..p + 4 + n]);
        p += 4 + n;
    }
    v
}
fn f32s(b: &[u8]) -> Vec<f32> { b.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect() }
fn u32s(b: &[u8]) -> Vec<u32> { b.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect() }
fn u16s(b: &[u8]) -> Vec<u16> { b.chunks_exact(2).map(|c| u16::from_le_bytes(c.try_into().unwrap())).collect() }
fn fnv(b: &[u8]) -> u32 { let mut h = 0x811c9dc5u32; for &x in b { h ^= x as u32; h = h.wrapping_mul(16777619); } h }

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let opt = |n: &str, d: &str| a.iter().position(|x| x == n).map(|i| a[i + 1].clone()).unwrap_or(d.to_string());
    let frames: usize = opt("--frames", "300").parse().unwrap();
    let warmup: usize = opt("--warmup", "60").parse().unwrap();
    let modes: Vec<u32> = opt("--modes", "0,1,2,3").split(',').map(|x| x.parse().unwrap()).collect();
    let backend = opt("--backend", "dx12");
    let no_timing = a.iter().any(|x| x == "--no-timing");
    let scene = std::fs::read(&a[1]).unwrap();
    let out_dir = &a[2];
    let bl = blobs(&scene);
    let wgsl = std::str::from_utf8(bl[0]).unwrap();
    let (w, h) = (u32s(bl[1])[0], u32s(bl[1])[1]);
    let nmesh = u32s(bl[2])[0] as usize;

    let backends = if backend == "vulkan" { wgpu::Backends::VULKAN } else { wgpu::Backends::DX12 };
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor { backends, ..wgpu::InstanceDescriptor::new_without_display_handle() });
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() })).unwrap();
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default())).unwrap();
    let dev = device.clone();
    let mut core = DrawCore::new(device, queue, wgsl, w, h);
    for m in 0..nmesh {
        core.add_mesh(&f32s(bl[3 + m * 2]), &u16s(bl[4 + m * 2]));
    }
    let o = 3 + nmesh * 2;
    core.set_draws(&u32s(bl[o]), bl[o + 1]);
    core.set_instances(&u32s(bl[o + 2]), &f32s(bl[o + 3]));
    let ndraw = u32s(bl[o]).len() / 2;

    let mut rows = vec![];
    for &mode in &modes {
        let t0 = Instant::now();
        core.prepare_bundle_if(mode);
        let prep = t0.elapsed().as_secs_f64() * 1000.0;
        // the offscreen target: the same texture every frame, as in the browser's capture
        let mut times = vec![];
        if !no_timing {
            for i in 0..warmup + frames {
                let t = Instant::now();
                core.frame_offscreen(mode);
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                if i >= warmup { times.push(ms); }
                // keep the GPU from running ahead without bound: wait for the queue every 4 frames (outside the timer)
                if i % 4 == 3 { let _ = dev.poll(wgpu::PollType::wait_indefinitely()); }
            }
            let _ = dev.poll(wgpu::PollType::wait_indefinitely());
        }
        core.capture(mode);
        let buf = core.readback_buffer();
        buf.slice(..).map_async(wgpu::MapMode::Read, |_| {});
        let _ = dev.poll(wgpu::PollType::wait_indefinitely());
        let px = buf.slice(..).get_mapped_range().unwrap().to_vec();
        buf.unmap();
        std::fs::write(format!("{out_dir}/native-{ndraw}-{mode}.bgra"), &px).unwrap();
        times.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let q = |p: f64| if times.is_empty() { 0.0 } else { times[(((times.len() - 1) as f64) * p).round() as usize] };
        rows.push(format!(
            "{{\"mode\":{mode},\"draws\":{ndraw},\"prepare_ms\":{prep:.3},\"frames\":{},\"p50\":{:.4},\"p99\":{:.4},\"p999\":{:.4},\"max\":{:.4},\"hash\":{},\"times\":{:?}}}",
            times.len(), q(0.5), q(0.99), q(0.999), q(1.0), fnv(&px), times
        ));
    }
    println!("{{\"adapter\":\"{}\",\"backend\":\"{:?}\",\"rows\":[{}]}}", info.name, info.backend, rows.join(","));
}
