// The reference harness's shadow maps (task H1, ruling R83; core-frame.md §4.3): the code the page runs, for both arms.
// run.mjs injects `installShadowCapture` as an init script beside the arm's own capture (babylon/page.mjs,
// core/page.mjs), and calls `captureOneFrame`, `applyStep` and `shadowScene` through `page.evaluate`. Each function is
// self-contained (sent to the page as its source text): no import, no outer name.
//
// HOW A MAP IS FOUND: by its GPU label, through WebGPU's own entry points, as the arms' captures find their targets;
// nothing of the engine or the core is reached by name.
// - Babylon's path (`@babylonjs/core`, the engine's `light:<node name>` lights, `render/babylon/lighting.ts` `create`):
//   a cascaded sun's map is its `CascadedShadowGenerator`'s depth array, made with the label
//   `DepthStencilForCSMShadowGenerator-light:<name>` (`cascadedShadowGenerator.pure.js` `_createTargetRenderTexture`),
//   which the WebGPU texture helper wraps as `BabylonWebGPUDevice<n>_Texture2D_<label>_InternalUniqueId<id>_<w>x<h>x<l>_…`
//   (`webgpuTextureManager.js` `createTexture`); a spot light's (and a directional light's plain) map is the depth of its
//   `ShadowGenerator`, `DepthStencilForShadowGenerator-light:<name>` (`shadowGenerator.js` 694), one layer; a point
//   light's faces are its generator's cube colour target `light:<name>_shadowMap` (six layers, half float). The caches
//   are `myco cascade <n> depth|color` (`cascadeCopy.ts` `layer`) and `light:<name>_shadowMap_static` (`localShadows.ts`
//   391 to 400).
// - The core's path: the frame graph labels each target `<creating pass>/target/<name>` (`graph/compile.rs` `allocate`),
//   with the names of `graph/names.rs`: `shadow.cascades`, `shadow.spot`, `shadow.point`; its caches
//   `shadow.cascades.saved` and `shadow.point.saved`.
//
// WHAT A LAYER DID IN THE FRAME: while armed, every render pass that draws into a layer of a map (the attachment's view
// names the layer: `baseArrayLayer`), and every copy into or out of one (`copyTextureToTexture`, whose origin's z is the
// layer), is recorded with the engine frame it ran in (`Time.frameCount`, the public clock). A pass that samples one of
// the map's caches (or Babylon's cascade restore pass, `myco cascade restore`) restores the layer; a copy into the layer
// restores it; a copy out of it saves it. shadows/lib.mjs `layerState` reads the events.
//
// WHAT IS READ: at `stop` (the end of the one armed frame, `captureOneFrame`), every layer of every live map, copied on
// an encoder of its own and submitted then: the maps as that frame left them, whether it drew them or kept them.

/**
 * Installs the shadow capture on the page's global object `g` for `arm` ("babylon" or "core": which labels are maps).
 * Afterwards `g.__mycoShadowCapture` is `{ supported, arm(), stop(), collect(), read(key), forget() }`: `arm` starts
 * recording; `stop` ends it and copies every layer of every live map; `collect` (stopping first if need be) waits for
 * the GPU and returns `{ layers, frames, notes, labelled }`, `layers` holding `{ key, map, light, layer, layers, width,
 * height, gpuFormat, bytesPerRow, textureLabel, events }` (`light`: Babylon's light node name, or null on the core's
 * side, whose layers are numbered by light); `read(key)` returns a layer's bytes as base64.
 */
export function installShadowCapture(g, arm) {
  const KEY = "__mycoShadowCapture";
  if (!g.GPUDevice || !g.GPUCommandEncoder || !g.GPURenderPassEncoder || !g.GPUTexture) {
    g[KEY] = { supported: false };
    return;
  }
  const COPY_SRC = 0x01, RENDER_ATTACHMENT = 0x10, MAP_READ = 0x0001, COPY_DST = 0x0008;
  const TEXEL_BYTES = { depth32float: 4, rgba16float: 8, rgba32float: 16, r32float: 4, r16float: 2, rg16float: 4, rg32float: 8 };
  const END = "(?:_InternalUniqueId\\d+|_\\d+x\\d+x\\d+_|$)";
  const BABYLON_MAPS = [
    { re: new RegExp(`DepthStencilForCSMShadowGenerator-light:(.*?)${END}`), map: "shadow.cascades", layers: (n) => n >= 1 },
    { re: new RegExp(`DepthStencilForShadowGenerator-light:(.*?)${END}`), map: "shadow.spot", layers: (n) => n === 1 },
    { re: new RegExp(`light:(.*?)_shadowMap${END}`), map: "shadow.point", layers: (n) => n === 6 },
  ];
  const BABYLON_CACHES = [/^myco cascade \d+ (?:depth|color)$/, /_shadowMap_static(?:_|$)/];
  const CORE_MAP = /^[^/]+\/target\/(shadow\.(?:cascades|spot|point))$/;
  const CORE_CACHE = /^[^/]+\/target\/shadow\.[a-z.]*saved$/;
  const RESTORE_PASS = /^myco cascade restore$/;

  const maps = new Map(); // GPUTexture -> { map, light, label }
  const caches = new WeakSet();
  const viewOf = new WeakMap(); // GPUTextureView -> { texture, base, count }
  const textureDevice = new WeakMap();
  const encoderDevice = new WeakMap();
  const groupTextures = new WeakMap(); // GPUBindGroup -> GPUTexture[]
  const passes = new WeakMap(); // GPURenderPassEncoder -> { label, layers, sampled }
  const state = { armed: false, stopped: false, events: new Map(), frames: new Set(), notes: [], slots: new Map(), bytes: new Map() };

  const wrap = (proto, name, make) => {
    if (!proto || typeof proto[name] !== "function") return;
    const original = proto[name];
    proto[name] = make(original);
  };
  const note = (text) => {
    if (!state.notes.includes(text)) state.notes.push(text);
  };
  const frame = () => {
    try {
      const n = g.__myco?.Time?.frameCount;
      return typeof n === "number" ? n : null;
    } catch {
      return null;
    }
  };
  const layersOf = (t) => t.depthOrArrayLayers ?? 1;

  /** What a new texture is, from its label and size: a map (`{ map, light }`), a cache (`"cache"`) or null. */
  function classify(label, layers) {
    if (arm === "core") {
      if (CORE_CACHE.test(label)) return "cache";
      const m = CORE_MAP.exec(label);
      return m ? { map: m[1], light: null } : null;
    }
    if (BABYLON_CACHES.some((re) => re.test(label))) return "cache";
    for (const rule of BABYLON_MAPS) {
      const m = rule.re.exec(label);
      if (m) return rule.layers(layers) ? { map: rule.map, light: m[1] } : null;
    }
    return null;
  }

  wrap(g.GPUDevice.prototype, "createTexture", (original) =>
    function (descriptor) {
      const d = descriptor && descriptor.usage & RENDER_ATTACHMENT && (descriptor.sampleCount ?? 1) === 1 ? { ...descriptor, usage: descriptor.usage | COPY_SRC } : descriptor;
      const texture = original.call(this, d);
      textureDevice.set(texture, this);
      const kind = classify(descriptor?.label ?? "", layersOf(texture));
      if (kind === "cache") caches.add(texture);
      else if (kind) maps.set(texture, { ...kind, label: descriptor?.label ?? "" });
      return texture;
    },
  );
  wrap(g.GPUTexture.prototype, "destroy", (original) =>
    function () {
      maps.delete(this);
      return original.call(this);
    },
  );
  wrap(g.GPUTexture.prototype, "createView", (original) =>
    function (descriptor) {
      const view = original.call(this, descriptor);
      // WebGPU's defaults: a view of a layered texture is an array of the layers from its base unless it says otherwise.
      const base = descriptor?.baseArrayLayer ?? 0;
      const dimension = descriptor?.dimension ?? (layersOf(this) > 1 ? "2d-array" : "2d");
      const count = descriptor?.arrayLayerCount ?? (dimension === "cube" ? 6 : dimension.endsWith("array") ? layersOf(this) - base : 1);
      viewOf.set(view, { texture: this, base, count: Math.max(1, count) });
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
        const v = entry?.resource && viewOf.get(entry.resource);
        if (v) textures.push(v.texture);
      }
      if (textures.length) groupTextures.set(group, textures);
      return group;
    },
  );

  /** The event list of `texture`'s `layer`, made on first use. */
  function eventsOf(texture, layer) {
    let byLayer = state.events.get(texture);
    if (!byLayer) state.events.set(texture, (byLayer = new Map()));
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    return byLayer.get(layer);
  }
  function record(texture, layer, event) {
    const f = frame();
    state.frames.add(f);
    eventsOf(texture, layer).push({ frame: f, ...event });
  }

  wrap(g.GPUCommandEncoder.prototype, "beginRenderPass", (original) =>
    function (descriptor) {
      const pass = original.call(this, descriptor);
      if (!state.armed) return pass;
      const layers = [];
      const attach = (view, loadOp) => {
        const v = view && viewOf.get(view);
        if (!v || !maps.has(v.texture)) return;
        for (let k = 0; k < v.count; k++) layers.push({ texture: v.texture, layer: v.base + k, clear: loadOp === "clear" });
      };
      for (const a of descriptor?.colorAttachments ?? []) if (a) attach(a.view, a.loadOp);
      const ds = descriptor?.depthStencilAttachment;
      if (ds) attach(ds.view, ds.depthLoadOp);
      if (layers.length) passes.set(pass, { label: descriptor?.label ?? "", layers, sampled: new Set() });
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
  wrap(g.GPURenderPassEncoder.prototype, "end", (original) =>
    function () {
      const r = original.call(this);
      const info = passes.get(this);
      if (info) {
        passes.delete(this);
        if (state.armed) {
          const restores = RESTORE_PASS.test(info.label) || [...info.sampled].some((t) => caches.has(t));
          for (const l of info.layers) record(l.texture, l.layer, { op: restores ? "restore" : "draw", clear: l.clear, pass: info.label });
        }
      }
      return r;
    },
  );
  wrap(g.GPUCommandEncoder.prototype, "copyTextureToTexture", (original) =>
    function (source, destination, size) {
      if (state.armed) {
        const z = (o) => (Array.isArray(o) ? (o[2] ?? 0) : (o?.z ?? 0));
        const n = Array.isArray(size) ? (size[2] ?? 1) : (size?.depthOrArrayLayers ?? 1);
        const from = source?.texture, into = destination?.texture;
        for (let k = 0; k < n; k++) {
          if (into && maps.has(into)) record(into, z(destination.origin) + k, { op: "restore", copy: true, from: from?.label ?? "", fromCache: !!from && caches.has(from) });
          if (from && maps.has(from)) record(from, z(source.origin) + k, { op: "save", into: into?.label ?? "", intoCache: !!into && caches.has(into) });
        }
      }
      return original.call(this, source, destination, size);
    },
  );

  const keyOf = (info, layer) => `${info.map}${info.light === null ? "" : `.light:${info.light}`}.layer${layer}`;

  /** Every layer of every live map, copied now on an encoder of its own per device (submitted at once). */
  function copyAll() {
    const encoders = new Map();
    for (const [texture, info] of maps) {
      const format = texture.format, texel = TEXEL_BYTES[format];
      if (!texel) {
        note(`${info.map} ("${info.label}"): the format ${format} can't be read back by the harness`);
        continue;
      }
      if ((texture.sampleCount ?? 1) !== 1) {
        note(`${info.map} ("${info.label}"): multisampled`);
        continue;
      }
      const device = textureDevice.get(texture);
      if (!device) continue;
      let encoder = encoders.get(device);
      if (!encoder) encoders.set(device, (encoder = device.createCommandEncoder({ label: "h1 shadow capture" })));
      const width = texture.width, height = texture.height, bytesPerRow = Math.ceil((texel * width) / 256) * 256;
      const aspect = format.startsWith("depth") ? "depth-only" : "all";
      for (let layer = 0; layer < layersOf(texture); layer++) {
        const key = keyOf(info, layer);
        const buffer = device.createBuffer({ label: `h1 capture ${key}`, size: bytesPerRow * height, usage: MAP_READ | COPY_DST });
        encoder.copyTextureToBuffer({ texture, aspect, origin: { x: 0, y: 0, z: layer } }, { buffer, bytesPerRow, rowsPerImage: height }, { width, height, depthOrArrayLayers: 1 });
        const events = state.events.get(texture)?.get(layer) ?? [];
        state.slots.set(key, { key, map: info.map, light: info.light, layer, layers: layersOf(texture), width, height, gpuFormat: format, bytesPerRow, textureLabel: info.label, events, buffer, device });
      }
    }
    for (const [device, encoder] of encoders) device.queue.submit([encoder.finish()]);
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
      state.events = new Map();
      state.frames = new Set();
      state.notes = [];
      state.stopped = false;
      state.armed = true;
    },
    stop() {
      if (state.stopped) return;
      state.armed = false;
      state.stopped = true;
      copyAll();
    },
    async collect() {
      this.stop();
      const devices = new Set([...state.slots.values()].map((s) => s.device));
      for (const d of devices) await d.queue.onSubmittedWorkDone();
      const layers = [];
      for (const s of state.slots.values()) {
        await s.buffer.mapAsync(g.GPUMapMode?.READ ?? 1);
        state.bytes.set(s.key, new Uint8Array(s.buffer.getMappedRange().slice(0)));
        s.buffer.unmap();
        layers.push({ key: s.key, map: s.map, light: s.light, layer: s.layer, layers: s.layers, width: s.width, height: s.height, gpuFormat: s.gpuFormat, bytesPerRow: s.bytesPerRow, textureLabel: s.textureLabel, events: s.events });
      }
      const labelled = [...maps.values()].map((m) => m.label).sort();
      return { layers, frames: [...state.frames].sort((a, b) => (a ?? -1) - (b ?? -1)), notes: state.notes.slice(), labelled };
    },
    async read(key) {
      const bytes = state.bytes.get(key);
      if (!bytes) throw new Error(`no collected shadow layer ${key}`);
      return toBase64(bytes);
    },
    forget() {
      state.bytes.clear();
    },
  };
}

/**
 * One armed engine frame: in an animation frame callback (which runs after the engine's own for that frame, the engine
 * asking for its next frame from inside its callback), every capture named in `keys` is armed and `act` (a function,
 * or null) is run, so the next engine frame is the first to see what it changed; in the next callback, after that
 * engine frame, each capture that has `stop` is stopped (the shadow capture copies its maps then, before another
 * frame can touch them). Resolves `{ before, after, acted }`: the public clock's frame count at the two callbacks (one
 * apart when exactly one engine frame ran armed) and what `act` returned.
 */
export function captureOneFrame(g, keys, act) {
  const count = () => {
    try {
      return g.__myco?.Time?.frameCount ?? null;
    } catch {
      return null;
    }
  };
  return new Promise((done, fail) => {
    g.requestAnimationFrame(() => {
      try {
        const before = count();
        for (const k of keys) g[k]?.arm?.();
        const acted = act ? act() : null;
        g.requestAnimationFrame(() => {
          try {
            for (const k of keys) if (typeof g[k]?.stop === "function") g[k].stop();
            done({ before, after: count(), acted });
          } catch (err) {
            fail(err);
          }
        });
      } catch (err) {
        fail(err);
      }
    });
  });
}

/**
 * One step of a cache sequence (shadows/lib.mjs `SEQUENCE_STEPS`), through the public Transform API: `a` is `{ away,
 * move, delta, movers, offsets }`. `away` true moves every camera by `offsets.camera` and every shadow-casting point and
 * spot light by `offsets.light` from where each stood when first seen here; false puts the lights back (the caller holds
 * the station again for the cameras); null leaves both. `move` (a number, or null) puts every node whose name starts
 * with `movers` (the fixture's `mover-*`) at its first position plus `move` times `delta`. Returns what it moved.
 */
export function applyStep(engine, a) {
  const g = globalThis;
  const bases = (g.__mycoHarnessBases ??= new Map());
  const at = (key, t) => {
    if (!bases.has(key)) bases.set(key, [t.position.x, t.position.y, t.position.z]);
    return bases.get(key);
  };
  const put = (t, base, d, k = 1) => void (t.position = [base[0] + k * d[0], base[1] + k * d[1], base[2] + k * d[2]]);
  const moved = [];
  if (a.away !== null && a.away !== undefined) {
    for (const light of engine.GameObject.findObjectsOfType(engine.Light)) {
      if (!light.castShadows || (light.type !== "spot" && light.type !== "point")) continue;
      const t = light.gameObject.transform;
      put(t, at(light, t), a.offsets.light, a.away ? 1 : 0);
      moved.push(`light ${light.gameObject.name}`);
    }
    if (a.away) {
      for (const camera of engine.GameObject.findObjectsOfType(engine.Camera)) {
        const t = camera.gameObject.transform;
        put(t, [t.position.x, t.position.y, t.position.z], a.offsets.camera);
        moved.push(`camera ${camera.gameObject.name}`);
      }
    }
  }
  if (typeof a.move === "number") {
    const MeshRenderer = engine.MeshRenderer ?? (typeof engine.getComponentClass === "function" ? engine.getComponentClass("engine.MeshRenderer") : null);
    for (const r of MeshRenderer ? engine.GameObject.findObjectsOfType(MeshRenderer) : []) {
      const name = r.gameObject.name ?? "";
      if (!name.startsWith(a.movers)) continue;
      const t = r.gameObject.transform;
      put(t, at(r, t), a.delta, a.move);
      moved.push(`mover ${name}`);
    }
  }
  return moved;
}

/**
 * What the World's shadows are, through the public API: every Light (in the World's order) with its node's name, type
 * and whether it casts and is enabled, and the tier's shadow settings (`Graphics.tier`). The runner numbers the core's
 * layers by light from it (shadows/lib.mjs `resolveLayers`).
 */
export function shadowScene(engine) {
  const lights = engine.GameObject.findObjectsOfType(engine.Light).map((l) => ({ name: l.gameObject.name ?? "", type: l.type, castShadows: !!l.castShadows, enabled: l.enabled !== false }));
  const t = engine.Graphics.tier ?? {};
  return { lights, tier: { name: t.name ?? null, shadows: t.shadows ?? null, shadowCascades: t.shadowCascades ?? null, cascadedLights: t.cascadedLights ?? null, shadowDistance: t.shadowDistance ?? null, virtualShadows: t.virtualShadows ?? null, softShadows: t.softShadows ?? null } };
}
