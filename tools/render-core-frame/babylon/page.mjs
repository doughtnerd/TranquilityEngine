// Babylon's arm of the reference harness (task C10): the code the page runs. run.mjs injects `installTargetCapture` as an
// init script (before any page script, so before the engine asks for a device) and calls `configureEngine` through
// `page.evaluate`. Each function is self-contained (it is sent to the page as its source text): no import, no outer name.
//
// HOW A TARGET IS FOUND (core-frame.md §4.3, ruling R74): the page wraps WebGPU's own entry points, as
// tests/e2e/render-core-device.spec.ts wraps `requestDevice`; nothing of the engine is read by property name. While a
// capture is armed, every render pass is recorded with its label, its attachments' textures (through the views they were
// made from) and the textures its bind groups sample; when the pass ends, the targets it wrote are copied, on its own
// command encoder, to buffers the page maps after the frame. A pass is known by its label: Babylon labels a frame graph
// task's render pass `[frame|count] - <task name> - RenderPass` (`webgpuEngine.pure.js`, `_startRenderTargetRenderPass`;
// the pass is named by its task, `FrameGraphRenderTarget`'s label) and the canvas's `[frame|count] - MainRenderPass`; the
// engine names its tasks by camera (`src/engine/render/babylon/`: `geometry${i}`, `clusterLate${i}`,
// `depthWriteBack${i}`, `render${i}`, `finish${i}`). A copy is made at the end of every pass that writes the target and
// the last one in the frame stays, so what is read is the target as the frame left it, and a texture the frame graph
// shares between two targets (its aliasing, `optimizeTextureAllocation`) is read while it still holds this one.
//
// - The geometry targets and the depth: the colour attachments and the depth of camera i's `geometry${i}` pass and of the
//   passes that draw into them after it (`clusterLate${i}`, `depthWriteBack${i}`; geometryPasses.ts). Each colour
//   attachment is named by its texture's label, which Babylon makes `BabylonWebGPUDevice<n>_Texture2D_<name>_...` with the
//   frame graph's label as <name> (`ViewDepth`, `ViewNormal`, `LinearVelocity`, `Velocity`, `Reflectivity`, `Albedo`:
//   geometryRendererTask.js `_getTargetHandles`); where a texture carries another label (the frame graph gave this target
//   a texture made for an earlier one), by its place and format among the pass's attachments, in the order the engine
//   asks for them (geometryPasses.ts:219-238), and the header says so.
// - `lit_opaque`: colour attachment 0 of camera i's `render${i}` pass (its resolve target when multisampled).
// - `scene_colour`: what the finish pass samples, the image the tone map reads: of the textures bound to the pass that
//   draws `finish${i}` (its own pass when it draws to a texture, else the canvas's main pass), the largest rgba16float
//   one, and among those of that size the one a pass of this capture wrote last (the finish's source is drawn just
//   before it; a lookup table or a placeholder is written by no pass of the frame). In the main pass the camera is taken
//   to be 0 and the header says so. A frame draws into the canvas in more than one main pass (task F6 found it on
//   wave 2's run: the scene colour came from one main pass, `upscale0_output`, while another sampled no rgba16float
//   texture and its note was counted as a problem), so a main pass that samples none is passed over in silence, the
//   texture first taken is kept (copied again when a later pass samples it, a later frame of the capture), and only a
//   capture in which no pass that draws the finish sampled one says so, once, when it is collected.
// - `finish`: the colour target of `finish${i}` when it draws to a texture (`ldr${i}`, before FXAA); `canvas`: the canvas
//   after the frame's last main pass (the finish of every camera that draws to it, and whatever draws after).

/**
 * Installs the capture on the page's global object `g` (the page's `globalThis`; a test passes a stand-in). Afterwards
 * `g.__mycoTargetCapture` is `{ supported, arm(), collect(), read(key), forget() }`: `arm` starts recording at the next
 * render pass; `collect` stops, waits for the GPU, maps every target's buffer and returns `{ targets, passes, notes }`
 * (`targets`: `{ key, camera, target, gpuFormat, width, height, bytesPerRow, pass, textureLabel, identifiedBy }`);
 * `read(key)` returns a collected target's bytes as base64; `forget` drops them.
 */
export function installTargetCapture(g) {
  const KEY = "__mycoTargetCapture";
  if (!g.GPUDevice || !g.GPUCommandEncoder || !g.GPURenderPassEncoder || !g.GPUTexture) {
    g[KEY] = { supported: false };
    return;
  }
  const COPY_SRC = 0x01, RENDER_ATTACHMENT = 0x10, MAP_READ = 0x0001, COPY_DST = 0x0008;
  const TEXEL_BYTES = { r32float: 4, rg32float: 8, rgba32float: 16, depth32float: 4, r16float: 2, rg16float: 4, rgba16float: 8, r8unorm: 1, rg8unorm: 2, rgba8unorm: 4, "rgba8unorm-srgb": 4, bgra8unorm: 4, "bgra8unorm-srgb": 4 };
  const GEOMETRY = { ViewDepth: "gbuffer.view_depth", ViewNormal: "gbuffer.normal", LinearVelocity: "gbuffer.velocity", Velocity: "gbuffer.blur_velocity", Reflectivity: "gbuffer.reflectivity", Albedo: "gbuffer.albedo" };
  const GEOMETRY_LABEL = /_Texture2D_(ViewDepth|ViewNormal|LinearVelocity|Velocity|Reflectivity|Albedo)_/;
  const PASS_LABEL = /^\[\d+\|\d+\] - (.*) - RenderPass$/;
  const MAX_PASSES = 2000;

  const viewTexture = new WeakMap(); // GPUTextureView -> GPUTexture
  const encoderDevice = new WeakMap(); // GPUCommandEncoder -> GPUDevice
  const passes = new WeakMap(); // GPURenderPassEncoder -> what the pass touches
  const groupTextures = new WeakMap(); // GPUBindGroup -> GPUTexture[]
  const bundleTextures = new WeakMap(); // GPURenderBundleEncoder or GPURenderBundle -> Set<GPUTexture>
  const canvasTextures = new WeakSet();
  // `written`: the texture -> the count of the armed pass that last drew into it; `scene`: the camera -> the texture taken
  // as its scene colour; `finishes`: the cameras a pass that draws the finish was seen for.
  const state = { armed: false, passes: [], notes: [], slots: new Map(), bytes: new Map(), count: 0, written: new WeakMap(), scene: new Map(), finishes: new Set() };

  const wrap = (proto, name, make) => {
    if (!proto || typeof proto[name] !== "function") return;
    const original = proto[name];
    proto[name] = make(original);
  };
  const note = (text) => {
    if (!state.notes.includes(text)) state.notes.push(text);
  };
  const textureOf = (view) => (view ? (viewTexture.get(view) ?? null) : null);

  // Render targets can be copied from: COPY_SRC added to every single-sampled texture a pass may draw into, and to the
  // canvas. It changes no texel the frame draws.
  wrap(g.GPUDevice.prototype, "createTexture", (original) =>
    function (descriptor) {
      const d = descriptor && descriptor.usage & RENDER_ATTACHMENT && (descriptor.sampleCount ?? 1) === 1 ? { ...descriptor, usage: descriptor.usage | COPY_SRC } : descriptor;
      return original.call(this, d);
    },
  );
  wrap(g.GPUCanvasContext?.prototype, "configure", (original) =>
    function (descriptor) {
      return original.call(this, { ...descriptor, usage: (descriptor.usage ?? RENDER_ATTACHMENT) | COPY_SRC });
    },
  );
  wrap(g.GPUCanvasContext?.prototype, "getCurrentTexture", (original) =>
    function () {
      const t = original.call(this);
      canvasTextures.add(t);
      return t;
    },
  );
  wrap(g.GPUTexture.prototype, "createView", (original) =>
    function (descriptor) {
      const view = original.call(this, descriptor);
      viewTexture.set(view, this);
      return view;
    },
  );
  wrap(g.GPUDevice.prototype, "createCommandEncoder", (original) =>
    function (descriptor) {
      const encoder = original.call(this, descriptor);
      encoderDevice.set(encoder, this);
      return encoder;
    },
  );
  wrap(g.GPUDevice.prototype, "createBindGroup", (original) =>
    function (descriptor) {
      const group = original.call(this, descriptor);
      const textures = [];
      for (const entry of descriptor?.entries ?? []) {
        const t = textureOf(entry.resource);
        if (t) textures.push(t);
      }
      if (textures.length) groupTextures.set(group, textures);
      return group;
    },
  );
  wrap(g.GPUDevice.prototype, "createRenderBundleEncoder", (original) =>
    function (descriptor) {
      const encoder = original.call(this, descriptor);
      bundleTextures.set(encoder, new Set());
      return encoder;
    },
  );
  wrap(g.GPURenderBundleEncoder?.prototype, "setBindGroup", (original) =>
    function (index, group, ...rest) {
      const set = bundleTextures.get(this);
      if (set && group) for (const t of groupTextures.get(group) ?? []) set.add(t);
      return original.call(this, index, group, ...rest);
    },
  );
  wrap(g.GPURenderBundleEncoder?.prototype, "finish", (original) =>
    function (descriptor) {
      const bundle = original.call(this, descriptor);
      const set = bundleTextures.get(this);
      if (set) bundleTextures.set(bundle, set);
      return bundle;
    },
  );
  wrap(g.GPUCommandEncoder.prototype, "beginRenderPass", (original) =>
    function (descriptor) {
      const pass = original.call(this, descriptor);
      if (state.armed) {
        const colour = (descriptor?.colorAttachments ?? []).map((a) => (a ? textureOf(a.resolveTarget) ?? textureOf(a.view) : null));
        const depth = textureOf(descriptor?.depthStencilAttachment?.view);
        passes.set(pass, { encoder: this, label: descriptor?.label ?? "", colour, depth, sampled: new Set() });
      }
      return pass;
    },
  );
  wrap(g.GPURenderPassEncoder.prototype, "setBindGroup", (original) =>
    function (index, group, ...rest) {
      const info = passes.get(this);
      if (info && group) for (const t of groupTextures.get(group) ?? []) info.sampled.add(t);
      return original.call(this, index, group, ...rest);
    },
  );
  wrap(g.GPURenderPassEncoder.prototype, "executeBundles", (original) =>
    function (bundles) {
      const info = passes.get(this);
      if (info) for (const b of bundles ?? []) for (const t of bundleTextures.get(b) ?? []) info.sampled.add(t);
      return original.call(this, bundles);
    },
  );
  wrap(g.GPURenderPassEncoder.prototype, "end", (original) =>
    function () {
      const r = original.call(this);
      const info = passes.get(this);
      if (info) {
        passes.delete(this);
        if (state.armed) passEnded(info);
      }
      return r;
    },
  );

  /** The geometry targets by their place and format, in the order geometryPasses.ts asks for them: null where unsure. */
  function byPosition(formats) {
    const names = formats.map(() => null);
    if (!formats.length || !/^r(16|32)float$/.test(formats[0])) return names;
    names[0] = "gbuffer.view_depth";
    const half = [], bytes = [];
    formats.forEach((f, i) => {
      if (i === 0) return;
      if (f === "rgba16float" || f === "rg16float") half.push(i);
      else if (f === "rgba8unorm") bytes.push(i);
    });
    // Normal, linear velocity, blur velocity; any may be left out, and linear velocity is rg16float unless it carries the
    // reactive mask. Sure only when every one is present, or when an rg16float marks linear velocity's place.
    const rg = half.findIndex((i) => formats[i] === "rg16float");
    if (half.length === 3) [names[half[0]], names[half[1]], names[half[2]]] = ["gbuffer.normal", "gbuffer.velocity", "gbuffer.blur_velocity"];
    else if (rg >= 0) {
      names[half[rg]] = "gbuffer.velocity";
      if (rg === 1) names[half[0]] = "gbuffer.normal";
      if (rg === 0 && half.length === 2) names[half[1]] = "gbuffer.blur_velocity";
    }
    if (bytes.length === 2) [names[bytes[0]], names[bytes[1]]] = ["gbuffer.reflectivity", "gbuffer.albedo"];
    return names;
  }

  /** Copy `texture` (as the pass left it) into the target's buffer, made or remade to its size. */
  function copy(info, camera, target, texture, how) {
    if (!texture) return;
    const format = texture.format;
    const key = `cam${camera}.${target}`;
    const texel = TEXEL_BYTES[format];
    if (!texel) return note(`${key}: the format ${format} can't be read back by the harness`);
    if ((texture.sampleCount ?? 1) !== 1) return note(`${key}: the texture is multisampled and has no resolve target`);
    const device = encoderDevice.get(info.encoder);
    if (!device) return note(`${key}: the pass's command encoder came from no device the page saw`);
    const width = texture.width, height = texture.height;
    const bytesPerRow = Math.ceil((texel * width) / 256) * 256;
    let slot = state.slots.get(key);
    if (slot && (slot.width !== width || slot.height !== height || slot.gpuFormat !== format)) {
      note(`${key} changed from ${slot.width}x${slot.height} ${slot.gpuFormat} to ${width}x${height} ${format} within the capture`);
      slot.buffer.destroy();
      slot = null;
    }
    if (!slot) {
      const buffer = device.createBuffer({ label: `c10 capture ${key}`, size: bytesPerRow * height, usage: MAP_READ | COPY_DST });
      slot = { key, camera, target, gpuFormat: format, width, height, bytesPerRow, buffer, device };
      state.slots.set(key, slot);
    }
    Object.assign(slot, { pass: info.label, textureLabel: texture.label ?? "", identifiedBy: how });
    const aspect = format === "depth32float" ? "depth-only" : "all";
    info.encoder.copyTextureToBuffer({ texture, aspect }, { buffer: slot.buffer, bytesPerRow, rowsPerImage: height }, { width, height, depthOrArrayLayers: 1 });
  }

  /** The scene colour of `camera` from what `info`'s pass samples (the rule at the top of this file); false when it samples no candidate. */
  function sceneColour(info, camera, how) {
    state.finishes.add(camera);
    const candidates = [...info.sampled].filter((t) => t.format === "rgba16float" && (t.sampleCount ?? 1) === 1);
    if (!candidates.length) return false;
    const taken = state.scene.get(camera);
    if (taken) {
      // Kept: copied again when this pass samples it too (a later frame of the capture), else passed over.
      if (candidates.includes(taken)) copy(info, camera, "scene_colour", taken, how);
      return true;
    }
    const area = (t) => t.width * t.height;
    const largest = Math.max(...candidates.map(area));
    const top = candidates.filter((t) => area(t) === largest).sort((a, b) => (state.written.get(b) ?? -1) - (state.written.get(a) ?? -1));
    const fresh = top.filter((t) => state.written.has(t));
    if (top.length > 1 && fresh.length !== 1) note(`cam${camera}.scene_colour: ${top.length} rgba16float textures of ${top[0].width}x${top[0].height} are bound to the finish pass (${top.map((t) => t.label).join("; ")}) and ${fresh.length ? "more than one" : "none"} was drawn in this capture: "${top[0].label}" was taken`);
    state.scene.set(camera, top[0]);
    copy(info, camera, "scene_colour", top[0], how);
    return true;
  }

  function passEnded(info) {
    passTargets(info);
    state.count++;
    for (const t of info.colour) if (t) state.written.set(t, state.count);
  }

  function passTargets(info) {
    const task = PASS_LABEL.exec(info.label)?.[1] ?? null;
    const main = !task && /MainRenderPass$/.test(info.label);
    if (state.passes.length < MAX_PASSES) state.passes.push(main ? "main" : (task ?? (info.label || "(unlabelled)")));
    let m;
    if (task && (m = /^(geometry|clusterLate|depthWriteBack)(\d+)$/.exec(task))) {
      const camera = Number(m[2]);
      const formats = info.colour.map((t) => t?.format ?? "");
      const placed = byPosition(formats);
      info.colour.forEach((t, i) => {
        if (!t) return;
        const labelled = GEOMETRY_LABEL.exec(t.label ?? "")?.[1];
        if (labelled) copy(info, camera, GEOMETRY[labelled], t, "label");
        else if (placed[i]) copy(info, camera, placed[i], t, "position");
        else note(`cam${camera}: attachment ${i} of ${task} (${t.format}, "${t.label}") could not be named`);
      });
      copy(info, camera, "depth", info.depth, "pass depth attachment");
    } else if (task && (m = /^render(\d+)$/.exec(task))) {
      copy(info, Number(m[1]), "lit_opaque", info.colour[0], "pass colour attachment 0");
    } else if (task && (m = /^finish(\d+)$/.exec(task))) {
      const camera = Number(m[1]);
      copy(info, camera, "finish", info.colour[0], "pass colour attachment 0");
      sceneColour(info, camera, "largest rgba16float texture the finish pass samples");
    } else if (main) {
      const canvas = info.colour.find((t) => t && canvasTextures.has(t)) ?? info.colour[0];
      copy(info, 0, "canvas", canvas, canvasTextures.has(canvas) ? "the canvas's texture" : "main pass colour attachment 0");
      if (!state.passes.some((p) => /^finish\d+$/.test(p))) sceneColour(info, 0, "largest rgba16float texture the main pass samples (camera 0 assumed)");
    }
  }

  const toBase64 = (bytes) =>
    new Promise((resolve, reject) => {
      if (typeof g.FileReader !== "function") {
        let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return resolve(g.btoa(s));
      }
      const reader = new g.FileReader();
      reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new g.Blob([bytes]));
    });

  g[KEY] = {
    supported: true,
    arm() {
      for (const s of state.slots.values()) s.buffer.destroy();
      state.slots.clear();
      state.bytes.clear();
      state.passes = [];
      state.notes = [];
      state.count = 0;
      state.written = new WeakMap();
      state.scene.clear();
      state.finishes.clear();
      state.armed = true;
    },
    // Copies nothing more, keeping what the armed frames copied for collect (kinds/page.mjs `captureAtPhase`: one
    // engine frame at a chosen point of a cycle). Not `stop`: captureOneFrame stops only the captures that copy at stop.
    disarm() {
      state.armed = false;
    },
    async collect() {
      state.armed = false;
      for (const camera of state.finishes) if (!state.scene.has(camera)) note(`cam${camera}.scene_colour: no pass that draws the finish sampled an rgba16float texture`);
      const devices = new Set([...state.slots.values()].map((s) => s.device));
      for (const d of devices) await d.queue.onSubmittedWorkDone();
      const targets = [];
      for (const s of state.slots.values()) {
        await s.buffer.mapAsync(g.GPUMapMode?.READ ?? 1);
        state.bytes.set(s.key, new Uint8Array(s.buffer.getMappedRange().slice(0)));
        s.buffer.unmap();
        targets.push({ key: s.key, camera: s.camera, target: s.target, gpuFormat: s.gpuFormat, width: s.width, height: s.height, bytesPerRow: s.bytesPerRow, pass: s.pass, textureLabel: s.textureLabel, identifiedBy: s.identifiedBy });
      }
      return { targets, passes: state.passes.slice(), notes: state.notes.slice() };
    },
    async read(key) {
      const bytes = state.bytes.get(key);
      if (!bytes) throw new Error(`no collected target ${key}`);
      return toBase64(bytes);
    },
    forget() {
      state.bytes.clear();
    },
  };
}

/**
 * Sets what the capture runs at, through the public `myco` API only (`engine` is the page's `__myco`, the engine module
 * the player publishes; `o` is `{ tier, gi, post }`): `Graphics.quality`, `Graphics.globalIllumination`, and every
 * camera's PostProcessing component (`getComponentClass("engine.PostProcessing")`): `targets` asks for ambient
 * occlusion, SSR and SSGI (what makes the geometry pass write normals, reflectivity and albedo, `passPlan.ts:473`; TAA
 * makes it write velocity) and turns off every effect that draws over the image after the render pass (bloom, depth of
 * field, motion blur, chromatic aberration, vignette, lens flares, Panini, grain, automatic exposure); `flat` (task F6)
 * keeps the component on, with its tone mapping and a manual exposure, and turns every effect off, AO, SSR and SSGI
 * too: the image the core frame draws at CM1 (lit opaque colour, tone-mapped, nothing after); `off` disables the
 * component (and with it the tone mapping); `scene` leaves it. Returns what it read back.
 */
export function configureEngine(engine, o) {
  const G = engine.Graphics;
  const notes = [];
  if (o.tier && G.quality !== o.tier) G.quality = o.tier; // a tier the page already runs is not set again (a set rebuilds and waits)
  if ("globalIllumination" in G) G.globalIllumination = o.gi;
  const PostProcessing = typeof engine.getComponentClass === "function" ? engine.getComponentClass("engine.PostProcessing") : null;
  const cameras = engine.GameObject.findObjectsOfType(engine.Camera);
  const post = [];
  for (const [i, camera] of cameras.entries()) {
    const node = camera.gameObject;
    let pp = PostProcessing ? node.getComponent(PostProcessing) : null;
    if (o.post === "targets" || o.post === "flat") {
      if (!pp && PostProcessing) {
        pp = node.addComponent(PostProcessing);
        notes.push(`camera ${i} had no PostProcessing: one was added`);
      }
      if (!pp) {
        notes.push(`camera ${i}: the PostProcessing component's class is not registered`);
        continue;
      }
      pp.enabled = true;
      const on = ["ambientOcclusion", "screenSpaceReflections", "screenSpaceGI"];
      const off = ["bloom", "depthOfField", "motionBlur", "chromaticAberration", "vignette", "screenSpaceLensFlare", "panini"];
      for (const k of on) if (k in pp) pp[k] = o.post === "targets";
      for (const k of off) if (k in pp) pp[k] = false;
      if ("filmGrain" in pp) pp.filmGrain = "off";
      if (pp.exposureMode === "automatic") pp.exposureMode = "manual";
    } else if (o.post === "off" && pp) pp.enabled = false;
    post.push(pp ? { camera: i, enabled: pp.enabled, toneMapping: pp.toneMapping, ambientOcclusion: pp.ambientOcclusion, screenSpaceReflections: pp.screenSpaceReflections, screenSpaceGI: pp.screenSpaceGI, bloom: pp.bloom } : { camera: i, component: false });
  }
  const switches = {};
  for (const [k, v] of Object.entries(G.renderCore ?? {})) if (typeof v === "boolean") switches[k] = v;
  return { quality: G.quality, gi: G.globalIllumination ?? null, cameras: cameras.length, post, switches, notes };
}
