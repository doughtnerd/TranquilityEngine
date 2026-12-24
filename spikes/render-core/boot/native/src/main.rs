//! Native (no webview) side of the spike. Same renderer core as the wasm build.
//!   rc_native naga <dir>                      validate every .wgsl in <dir> with naga
//!   rc_native bench <dir> <n> [dx12|vulkan]   build the renderer offscreen and create n pipelines from <dir>/bench-<i>.wgsl
use rc_wgpu_default::{core::Core, scene};
use std::time::Instant;
use wgpu::*;

fn files(dir: &str, prefix: &str, n: usize) -> Vec<String> {
    (0..n).map(|i| std::fs::read_to_string(format!("{dir}/{prefix}{i}.wgsl")).expect("wgsl file")).collect()
}

fn naga_check(dir: &str) {
    let mut names: Vec<_> = std::fs::read_dir(dir).unwrap().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().map_or(false, |x| x == "wgsl")).collect();
    names.sort();
    println!("[");
    for (k, p) in names.iter().enumerate() {
        let src = std::fs::read_to_string(p).unwrap();
        let t = Instant::now();
        let r = naga::front::wgsl::parse_str(&src).map_err(|e| e.emit_to_string(&src)).and_then(|m| {
            naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all())
                .validate(&m)
                .map(|_| ())
                .map_err(|e| format!("{e:?}"))
        });
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        let (ok, msg) = match r { Ok(()) => (true, String::new()), Err(e) => (false, e.replace('\\', "/").replace('"', "'").replace('\n', " ").chars().take(300).collect()) };
        println!("{}{{\"file\":\"{}\",\"ok\":{ok},\"ms\":{ms:.2},\"error\":\"{msg}\"}}", if k > 0 { "," } else { "" }, p.file_name().unwrap().to_string_lossy());
    }
    println!("]");
}

fn bench(dir: &str, n: usize, backend: &str) {
    let mut desc = InstanceDescriptor::new_without_display_handle();
    desc.backends = match backend { "vulkan" => Backends::VULKAN, _ => Backends::DX12 };
    let instance = Instance::new(desc);
    let t0 = Instant::now();
    let adapter = pollster::block_on(instance.request_adapter(&RequestAdapterOptions { power_preference: PowerPreference::HighPerformance, ..Default::default() })).expect("adapter");
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&DeviceDescriptor::default())).expect("device");
    let init_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let format = TextureFormat::Bgra8Unorm;
    let t1 = Instant::now();
    let core = Core::new(device.clone(), queue, format);
    let core_ms = t1.elapsed().as_secs_f64() * 1000.0;
    // Offscreen frame to prove the renderer runs.
    let tex = device.create_texture(&rc_wgpu_default::core::colour_desc(format, scene::W, scene::H));
    let view = tex.create_view(&Default::default());
    let tf = Instant::now();
    core.draw(&view, 1.0, true, None, 1);
    let _ = device.poll(PollType::wait_indefinitely());
    let frame_ms = tf.elapsed().as_secs_f64() * 1000.0;

    let srcs = files(dir, "bench-", n);
    // Single thread, blocking (the only way wgpu creates pipelines).
    let mut per = Vec::new();
    let ts = Instant::now();
    let mut keep = Vec::new();
    for s in &srcs {
        let t = Instant::now();
        keep.push(rc_wgpu_default::core::make_pipeline(&device, s, format));
        per.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    let single_ms = ts.elapsed().as_secs_f64() * 1000.0;
    drop(keep);
    per.sort_by(|a, b| a.partial_cmp(b).unwrap());
    // Same pipelines from 8 threads (different seeds so no cache hits is not possible here: same sources; report as a warm-cache upper bound too).
    let srcs2 = files(dir, "bench2-", n);
    let tm = Instant::now();
    let threads = 8usize;
    std::thread::scope(|sc| {
        for k in 0..threads {
            let (device, srcs2) = (&device, &srcs2);
            sc.spawn(move || {
                for (i, s) in srcs2.iter().enumerate() {
                    if i % threads == k {
                        let _p = rc_wgpu_default::core::make_pipeline(device, s, format);
                    }
                }
            });
        }
    });
    let multi_ms = tm.elapsed().as_secs_f64() * 1000.0;
    println!(
        "{{\"backend\":\"{:?}\",\"adapter\":\"{}\",\"driver\":\"{}\",\"n\":{n},\"initMs\":{init_ms:.1},\"coreMs\":{core_ms:.1},\"offscreenFrameMs\":{frame_ms:.2},\"singleThreadTotalMs\":{single_ms:.1},\"perPipelineP50Ms\":{:.1},\"perPipelineMaxMs\":{:.1},\"threads\":{threads},\"multiThreadTotalMs\":{multi_ms:.1}}}",
        info.backend, info.name.replace('"', "'"), info.driver.replace('"', "'"), per[per.len() / 2], per[per.len() - 1]
    );
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    match a.get(1).map(String::as_str) {
        Some("naga") => naga_check(&a[2]),
        Some("bench") => bench(&a[2], a[3].parse().unwrap(), a.get(4).map(String::as_str).unwrap_or("dx12")),
        _ => eprintln!("usage: rc_native naga <dir> | bench <dir> <n> [dx12|vulkan]"),
    }
}
