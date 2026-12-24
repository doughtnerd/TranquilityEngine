// wasm exports of the wgpu renderer (WebGPU backend only).
use crate::core::{colour_desc, make_pipeline, Core};
use crate::scene;
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;
use wgpu::*;

#[wasm_bindgen]
pub struct Renderer {
    core: Core,
    surface: Option<Surface<'static>>,
    #[cfg(feature = "extras")]
    pipelines: std::rc::Rc<std::cell::RefCell<Vec<RenderPipeline>>>,
    #[cfg(feature = "extras")]
    ts: Option<(QuerySet, Buffer, Buffer)>,
}

#[wasm_bindgen]
impl Renderer {
    /// `canvas` None: no surface; the caller presents (device-sharing demo).
    /// Asks for timestamp-query when the adapter has it.
    pub async fn create(canvas: Option<HtmlCanvasElement>) -> Result<Renderer, JsValue> {
        let instance = Instance::new(InstanceDescriptor::new_without_display_handle());
        let surface = match canvas {
            Some(c) => Some(instance.create_surface(SurfaceTarget::Canvas(c)).map_err(|e| JsValue::from_str(&e.to_string()))?),
            None => None,
        };
        let adapter = instance
            .request_adapter(&RequestAdapterOptions {
                power_preference: PowerPreference::HighPerformance,
                compatible_surface: surface.as_ref(),
                ..Default::default()
            })
            .await
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let wanted = Features::TIMESTAMP_QUERY;
        let (device, queue) = adapter
            .request_device(&DeviceDescriptor {
                required_features: adapter.features() & wanted,
                required_limits: Limits::default(),
                ..Default::default()
            })
            .await
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let mut format = TextureFormat::Bgra8Unorm;
        if let Some(s) = &surface {
            let caps = s.get_capabilities(&adapter);
            format = caps.formats[0];
            s.configure(
                &device,
                &SurfaceConfiguration {
                    usage: TextureUsages::RENDER_ATTACHMENT,
                    format,
                    width: scene::W,
                    height: scene::H,
                    present_mode: PresentMode::Fifo,
                    desired_maximum_frame_latency: 2,
                    alpha_mode: CompositeAlphaMode::Opaque,
                    color_space: Default::default(),
                    view_formats: vec![],
                },
            );
        }
        Ok(Renderer {
            core: Core::new(device, queue, format),
            surface,
            #[cfg(feature = "extras")]
            pipelines: Default::default(),
            #[cfg(feature = "extras")]
            ts: None,
        })
    }

    pub fn frame(&self, t: f64) -> Result<(), JsValue> {
        let s = self.surface.as_ref().ok_or("no surface")?;
        let st = match s.get_current_texture() {
            CurrentSurfaceTexture::Success(t) | CurrentSurfaceTexture::Suboptimal(t) => t,
            _ => return Err("surface texture unavailable".into()),
        };
        let view = st.texture.create_view(&Default::default());
        self.core.draw(&view, t, true, None, 1);
        self.core.queue.present(st);
        Ok(())
    }

    pub fn adapter_name(&self) -> String {
        String::new()
    }
}

#[cfg(feature = "extras")]
#[wasm_bindgen]
impl Renderer {
    /// Blocking (createRenderPipeline) creation of one pipeline per WGSL source. Returns ms spent in the calls.
    pub fn create_pipelines(&mut self, sources: Vec<String>) -> f64 {
        let p = web_sys::window().unwrap().performance().unwrap();
        let t0 = p.now();
        for s in &sources {
            self.pipelines.borrow_mut().push(make_pipeline(&self.core.device, s, self.core.format));
        }
        p.now() - t0
    }

    /// One pass that sets and draws with every created pipeline; resolves when the GPU is done, i.e. when all are usable.
    pub fn use_all(&self) -> js_sys::Promise {
        let tex = self.core.device.create_texture(&colour_desc(self.core.format, 4, 4));
        let view = tex.create_view(&Default::default());
        let mut enc = self.core.device.create_command_encoder(&Default::default());
        // Depth-less pass cannot use pipelines with a depth target, so draw through a pass that has one.
        let depth = self
            .core
            .device
            .create_texture(&crate::core::depth_desc(4, 4))
            .create_view(&Default::default());
        {
            let mut pass = enc.begin_render_pass(&RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: Operations { load: LoadOp::Load, store: StoreOp::Store },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &depth,
                    depth_ops: Some(Operations { load: LoadOp::Clear(1.0), store: StoreOp::Discard }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            for p in self.pipelines.borrow().iter() {
                pass.set_pipeline(p);
                // Auto layouts differ per pipeline and need bind groups only if drawing with resources; 0 instances draws nothing but still needs the pipeline.
                pass.draw(0..3, 0..0);
            }
        }
        self.core.queue.submit([enc.finish()]);
        let q = self.core.queue.clone();
        js_sys::Promise::new(&mut move |res, _| {
            q.on_submitted_work_done(move || {
                let _ = res.call0(&JsValue::NULL);
            });
        })
    }

    pub fn pipeline_count(&self) -> usize {
        self.pipelines.borrow().len()
    }

    /// The raw GPUDevice behind wgpu's Device (for the identity check in the sharing demo).
    pub fn device_handle(&self) -> JsValue {
        self.core.device.as_webgpu().map(|d| d.clone().into()).unwrap_or(JsValue::NULL)
    }

    /// Draws the scene into a texture JavaScript created on the same device (loads, does not clear).
    pub fn draw_into(&self, texture: JsValue, t: f64) {
        let tex = self.core.device.create_texture_from_webgpu_handle(
            texture.unchecked_into(),
            &colour_desc(self.core.format, scene::W, scene::H),
            None,
        );
        let view = tex.create_view(&Default::default());
        self.core.draw(&view, t, false, None, 1);
    }

    /// Whether the device actually has timestamp-query.
    pub fn has_timestamps(&self) -> bool {
        self.core.device.features().contains(Features::TIMESTAMP_QUERY)
    }

    /// GPU time of the scene pass in ms, from timestamp queries read back through a mapped buffer.
    pub async fn gpu_pass_ms(&mut self, reps: u32) -> Result<f64, JsValue> {
        let dev = self.core.device.clone();
        if self.ts.is_none() {
            let qs = dev.create_query_set(&QuerySetDescriptor { label: None, ty: QueryType::Timestamp, count: 2 });
            let resolve = dev.create_buffer(&BufferDescriptor {
                label: None,
                size: 16,
                usage: BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            });
            let read = dev.create_buffer(&BufferDescriptor {
                label: None,
                size: 16,
                usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.ts = Some((qs, resolve, read));
        }
        let (qs, resolve, read) = self.ts.as_ref().unwrap();
        let tex = dev.create_texture(&colour_desc(self.core.format, scene::W, scene::H));
        let view = tex.create_view(&Default::default());
        // draw() takes the pass descriptor's timestamp writes; the resolve goes in a second submit.
        self.core.draw(
            &view,
            1.0,
            true,
            Some(RenderPassTimestampWrites { query_set: qs, beginning_of_pass_write_index: Some(0), end_of_pass_write_index: Some(1) }),
            reps,
        );
        let mut enc = dev.create_command_encoder(&Default::default());
        enc.resolve_query_set(qs, 0..2, resolve, 0);
        enc.copy_buffer_to_buffer(resolve, 0, read, 0, 16);
        self.core.queue.submit([enc.finish()]);
        let slice = read.slice(..);
        let p = js_sys::Promise::new(&mut |res, _| {
            slice.map_async(MapMode::Read, move |r| {
                let _ = res.call1(&JsValue::NULL, &JsValue::from_bool(r.is_ok()));
            });
        });
        let ok = wasm_bindgen_futures::JsFuture::from(p).await?;
        if ok != JsValue::TRUE {
            return Err("map failed".into());
        }
        let v = {
            let data = slice.get_mapped_range().map_err(|e| JsValue::from_str(&e.to_string()))?;
            let ticks: &[u64] = bytemuck::cast_slice(&data[..16]);
            (ticks[1] - ticks[0]) as f64 * self.core.queue.get_timestamp_period() as f64 / 1.0e6
        };
        read.unmap();
        Ok(v)
    }
}
#[cfg(all(feature = "extras", feature = "async-pipelines"))]
#[wasm_bindgen]
impl Renderer {
    /// Starts one asynchronous creation (GPUDevice.createRenderPipelineAsync through wgpu). The call itself returns at once;
    /// the promise resolves when the pipeline is ready and has been stored. Same driving pattern as the JS async modes.
    pub fn pipeline_async(&self, source: String) -> js_sys::Promise {
        let fut = crate::core::make_pipeline_async(&self.core.device, &source, self.core.format);
        let store = self.pipelines.clone();
        wasm_bindgen_futures::future_to_promise(async move {
            let p = fut.await.map_err(|e| JsValue::from_str(&e.to_string()))?;
            store.borrow_mut().push(p);
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Draws the scene into `blocking_tex` with a blocking-made pipeline and into `async_tex` with an async-made one.
    pub async fn render_both(&self, blocking_tex: JsValue, async_tex: JsValue, t: f64) -> Result<(), JsValue> {
        let d = &self.core.device;
        let a = make_pipeline(d, scene::WGSL, self.core.format);
        let b = crate::core::make_pipeline_async(d, scene::WGSL, self.core.format).await.map_err(|e| JsValue::from_str(&e.to_string()))?;
        for (tex, p) in [(blocking_tex, a), (async_tex, b)] {
            let tex = d.create_texture_from_webgpu_handle(tex.unchecked_into(), &colour_desc(self.core.format, scene::W, scene::H), None);
            self.core.draw_with(&p, &tex.create_view(&Default::default()), t, true, None, 1);
        }
        Ok(())
    }

    /// The error of a broken shader must come back through the future, not the error scope / uncaptured handler.
    pub async fn async_error(&self) -> String {
        match crate::core::make_pipeline_async(&self.core.device, "fn broken( {", self.core.format).await {
            Ok(_) => "no error".into(),
            Err(e) => format!("Err: {}", e.to_string().chars().take(160).collect::<String>()),
        }
    }
}
