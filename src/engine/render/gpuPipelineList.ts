/**
 * ADR 0821 (gap 19): the render pipelines a run made, listed by what was on screen, and made again before they are
 * drawn. Unreal's pipeline state cache at its device layer (`FPipelineFileCache`: every pipeline a run creates is
 * logged with its whole description, and a later run compiles the list behind a loading screen, by usage mask), as
 * the per-machine form a web engine can have.
 *
 * The warm-up finds a scene's pipelines by drawing its content once (ADR 0080): it can't see what a later moment of
 * play needs, and can't say how many there are before it has drawn. A pipeline's description is complete at the
 * device, though: its two shaders' code, its bind group layouts and its state. So this sits on the device itself:
 *
 * - **Listed:** every render pipeline the device is asked for is described as plain data (shader modules by a hash
 *   of their code, the layout by its entries) and named by a hash of that description. The description and the code
 *   are kept (`code`); the name goes on the list of the group in use (`groups`).
 * - **Made ahead:** `use(group)` makes every pipeline on the group's list that this device hasn't made, from the kept
 *   descriptions, a few at a time, with `listed` and `finished` counting them: a number known before anything draws.
 * - **Handed over:** a request for a pipeline this device already made, by a description that reads the same, gets
 *   that pipeline, with no compile. A pipeline made from a kept description is the same pipeline by WebGPU's rules:
 *   bind groups made for an equal layout fit it.
 * - **Pruned:** a pipeline nothing asked for in a group's last `KEEP_RUNS` runs leaves its list (a material edited
 *   since), and one that fails to compile leaves at once. Descriptions and code nobody reads fall out of `code` by
 *   its own budget.
 *
 * Pipelines with an automatic layout, or whose modules or layouts were made before this was put on the device, aren't
 * described: they are made as ever. Nothing here throws into a draw: what can't be read or made is left to the
 * renderer's own request.
 */

/** The longest a group keeps a pipeline nothing asked for: this many of the group's runs. */
export const KEEP_RUNS = 8;
/** How many listed pipelines compile at once: enough to keep a GPU process's compile threads busy, few enough that the page's own calls get through. */
const WINDOW = 32;
/** Milliseconds after a group's list changed before it is written. */
const WRITE_MS = 1000;

type Handle = object;

interface Stage {
  module: Handle;
  [key: string]: unknown;
}

/** A render pipeline's descriptor, as much of it as is read here. */
export interface PipelineDescriptor {
  layout: Handle | string;
  vertex: Stage;
  fragment?: Stage | undefined;
  [key: string]: unknown;
}

/** The calls of a WebGPU device this replaces on it. */
export interface ListDevice {
  createShaderModule(descriptor: { code: string; [key: string]: unknown }): Handle;
  createBindGroupLayout(descriptor: { entries: unknown; [key: string]: unknown }): Handle;
  createPipelineLayout(descriptor: { bindGroupLayouts: readonly Handle[]; [key: string]: unknown }): Handle;
  createRenderPipeline(descriptor: PipelineDescriptor): Handle;
  createRenderPipelineAsync(descriptor: PipelineDescriptor): Promise<Handle>;
}

/** Keyed text kept between runs (`shaderCodeStore.ts`): lookups answer at once, and miss until `ready`. */
export interface KeptText {
  readonly ready: Promise<void>;
  get(key: string): { vertexCode: string; fragmentCode: string; context: unknown } | undefined;
  set(key: string, entry: { vertexCode: string; fragmentCode: string; context: unknown }): void;
}

/** What the list did for one group (`GpuPipelineList.counts`). */
export interface GroupCounts {
  opened: boolean;
  listed: number;
  made: number;
  dropped: number;
  asked: number;
}

/** A group's list as kept: its run count, and for each pipeline the run that last asked for it. */
interface GroupList {
  name: string;
  run: number;
  last: Record<string, number>;
}

/** Two independent 32-bit hashes of `text` and its length: a name for a shader's code or a pipeline's description. */
function textHash(text: string): string {
  let a = 0xdeadbeef ^ text.length;
  let b = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0") + text.length.toString(36);
}

const EMPTY = { vertexCode: "", fragmentCode: "" };

/** @internal The render pipelines of one device, listed and made ahead. */
export class GpuPipelineList {
  /** Each shader module's code hash, each bind group layout's entries, each pipeline layout's groups. */
  private readonly modules = new WeakMap<Handle, string>();
  private readonly groupLayouts = new WeakMap<Handle, string>();
  private readonly layouts = new WeakMap<Handle, readonly string[]>();
  /** The pipelines this device made, and those being made, by name. */
  private readonly made = new Map<string, Handle>();
  private readonly making = new Map<string, Promise<Handle>>();
  /** Names and code hashes known to be kept, so each is looked up once. */
  private readonly kept = new Set<string>();
  /** Listed pipelines waiting their turn, and how many compile now. */
  private queue: string[] = [];
  private flying = 0;
  /** Listed pipelines not yet asked for by the renderer. */
  private readonly unasked = new Set<string>();
  /** Modules and layouts made for the listed pipelines compiling now; dropped when the queue is empty. */
  private built = new Map<string, Handle>();
  private groupName: string | null = null;
  private group: GroupList | null = null;
  /** Pipelines asked for before a group's list could be read: they go on the first one. */
  private early: string[] = [];
  private live = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly original: ListDevice;

  /** Listed pipelines asked to be made so far, those finished (made, or dropped), and those the renderer then asked for. */
  listed = 0;
  finished = 0;
  asked = 0;
  /**
   * The same for the group in use, from its `use`: whether its list was read yet (`opened`), how many it listed that
   * this device hadn't made, how many of those were made, dropped (their kept description or code is gone, or they
   * don't compile here now) and then drawn with.
   */
  counts: GroupCounts = { opened: false, listed: 0, made: 0, dropped: 0, asked: 0 };

  constructor(
    private readonly device: ListDevice,
    private readonly stores: { readonly code: KeptText; readonly groups: KeptText },
  ) {
    const original: ListDevice = {
      createShaderModule: device.createShaderModule,
      createBindGroupLayout: device.createBindGroupLayout,
      createPipelineLayout: device.createPipelineLayout,
      createRenderPipeline: device.createRenderPipeline,
      createRenderPipelineAsync: device.createRenderPipelineAsync,
    };
    this.original = original;
    device.createShaderModule = (d) => {
      const module = original.createShaderModule.call(device, d);
      if (typeof d?.code === "string") {
        const hash = textHash(d.code);
        this.modules.set(module, hash);
        this.keep(`m:${hash}`, () => ({ vertexCode: d.code, fragmentCode: "", context: null }));
      }
      return module;
    };
    device.createBindGroupLayout = (d) => {
      const layout = original.createBindGroupLayout.call(device, d);
      try {
        this.groupLayouts.set(layout, JSON.stringify(d.entries));
      } catch {
        // entries that aren't plain data: pipelines with this layout aren't described
      }
      return layout;
    };
    device.createPipelineLayout = (d) => {
      const layout = original.createPipelineLayout.call(device, d);
      const groups = d.bindGroupLayouts.map((g) => this.groupLayouts.get(g));
      if (groups.every((g) => g !== undefined)) this.layouts.set(layout, groups as string[]);
      return layout;
    };
    device.createRenderPipeline = (d) => {
      const name = this.name(d);
      if (name === null) return original.createRenderPipeline.call(device, d);
      const have = this.made.get(name);
      if (have) return have;
      const pipeline = original.createRenderPipeline.call(device, d);
      this.made.set(name, pipeline);
      return pipeline;
    };
    device.createRenderPipelineAsync = (d) => {
      const name = this.name(d);
      if (name === null) return original.createRenderPipelineAsync.call(device, d);
      const have = this.made.get(name);
      if (have) return Promise.resolve(have);
      return this.making.get(name) ?? this.compile(name, d);
    };
    void Promise.all([stores.code.ready, stores.groups.ready]).then(() => {
      if (this.disposed) return;
      this.live = true;
      if (this.groupName !== null) this.open(this.groupName);
    });
  }

  /**
   * What is on screen from now on (a scene in a tier, by any name that is the same in the next run): pipelines asked
   * for are listed under it, and those on its list that this device hasn't made are made now.
   */
  use(group: string): void {
    if (this.disposed || group === this.groupName) return;
    this.write();
    // What the last group still had waiting isn't made: it is on its list for the run that shows it again.
    for (const pipeline of this.queue) this.unasked.delete(pipeline);
    this.finished += this.queue.length;
    this.queue = [];
    this.groupName = group;
    this.group = null;
    this.counts = { opened: false, listed: 0, made: 0, dropped: 0, asked: 0 };
    if (this.live) this.open(group);
  }

  /** Listed pipelines not finished yet. */
  get pending(): number {
    return this.listed - this.finished;
  }

  /**
   * The pipeline this device already made for `descriptor`, or null: for a caller that would otherwise skip a draw
   * while it asks asynchronously.
   */
  ready(descriptor: PipelineDescriptor): Handle | null {
    const name = this.name(descriptor, false);
    const have = name === null ? undefined : this.made.get(name);
    if (!have) return null;
    this.ask(name!);
    return have;
  }

  dispose(): void {
    if (this.disposed) return;
    this.write();
    this.disposed = true;
    this.queue = [];
    this.built.clear();
    Object.assign(this.device, this.original);
  }

  // --- describing ----------------------------------------------------------------------------------

  /** `descriptor`'s name, with its description kept and the name listed (`ask`); null for one that can't be described. */
  private name(descriptor: PipelineDescriptor, ask = true): string | null {
    let plain: string;
    try {
      const layout = typeof descriptor.layout === "string" ? undefined : this.layouts.get(descriptor.layout);
      const vertex = this.modules.get(descriptor.vertex.module);
      const fragment = descriptor.fragment ? this.modules.get(descriptor.fragment.module) : "";
      if (!layout || vertex === undefined || fragment === undefined) return null;
      plain = JSON.stringify({ ...descriptor, layout, vertex: { ...descriptor.vertex, module: vertex }, ...(descriptor.fragment ? { fragment: { ...descriptor.fragment, module: fragment } } : {}) });
    } catch {
      return null;
    }
    const name = textHash(plain);
    this.keep(`p:${name}`, () => ({ ...EMPTY, context: plain }));
    if (ask) this.ask(name);
    return name;
  }

  /** Keep `entry()` under `key` unless it is kept already. */
  private keep(key: string, entry: () => { vertexCode: string; fragmentCode: string; context: unknown }): void {
    if (this.kept.has(key)) return;
    this.kept.add(key);
    if (!this.stores.code.get(key)) this.stores.code.set(key, entry());
  }

  /** The renderer asked for `name`: it is on the group's list as of this run. */
  private ask(name: string): void {
    if (this.unasked.delete(name)) {
      this.asked++;
      this.counts.asked++;
    }
    const group = this.group;
    if (!group) {
      if (this.early.length < 100_000) this.early.push(name);
      return;
    }
    if (group.last[name] === group.run) return;
    group.last[name] = group.run;
    this.changed();
  }

  // --- a group's list ------------------------------------------------------------------------------

  private open(name: string): void {
    const kept = this.stores.groups.get(`g:${name}`)?.context as Partial<GroupList> | null | undefined;
    const before = kept && typeof kept.run === "number" && kept.last && typeof kept.last === "object" ? (kept as GroupList) : null;
    const run = (before?.run ?? 0) + 1;
    const last: Record<string, number> = {};
    for (const [pipeline, at] of Object.entries(before?.last ?? {})) if (typeof at === "number" && run - at <= KEEP_RUNS) last[pipeline] = at;
    this.group = { name, run, last };
    this.counts.opened = true;
    for (const pipeline of Object.keys(last)) {
      if (this.made.has(pipeline) || this.making.has(pipeline) || this.unasked.has(pipeline)) continue;
      this.unasked.add(pipeline);
      this.queue.push(pipeline);
      this.listed++;
      this.counts.listed++;
    }
    for (const pipeline of this.early) last[pipeline] = run;
    this.early = [];
    this.changed(); // its run count, at least
    this.pump();
  }

  private changed(): void {
    if (this.timer !== null || this.disposed) return;
    this.timer = setTimeout(() => this.write(), WRITE_MS);
    (this.timer as { unref?: () => void }).unref?.(); // a headless run doesn't wait for it
  }

  private write(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    const changed = this.timer !== null;
    this.timer = null;
    const group = this.group;
    if (!group || !changed) return;
    this.stores.groups.set(`g:${group.name}`, { ...EMPTY, context: { name: group.name, run: group.run, last: { ...group.last } } });
  }

  // --- making the listed ---------------------------------------------------------------------------

  private pump(): void {
    const counts = this.counts; // the group these were listed for: a compile can end after the next `use`
    while (!this.disposed && this.flying < WINDOW && this.queue.length) {
      const name = this.queue.shift()!;
      const descriptor = this.made.has(name) || this.making.has(name) ? null : this.descriptor(name);
      if (!descriptor) {
        if (!this.made.has(name) && !this.making.has(name)) {
          this.drop(name); // its description or code is gone
          counts.dropped++;
        } else counts.made++; // the renderer asked for it meanwhile
        this.finished++;
        continue;
      }
      this.flying++;
      const done = () => {
        this.flying--;
        this.finished++;
        this.pump();
      };
      this.compile(name, descriptor).then(
        () => {
          counts.made++;
          done();
        },
        () => {
          this.drop(name); // it doesn't compile on this device now
          counts.dropped++;
          done();
        },
      );
    }
    if (!this.flying && !this.queue.length) this.built = new Map();
  }

  private compile(name: string, descriptor: PipelineDescriptor): Promise<Handle> {
    const compiling = this.original.createRenderPipelineAsync.call(this.device, descriptor).then(
      (pipeline) => {
        this.making.delete(name);
        this.made.set(name, pipeline);
        return pipeline;
      },
      (err: unknown) => {
        this.making.delete(name);
        throw err;
      },
    );
    this.making.set(name, compiling);
    return compiling;
  }

  private drop(name: string): void {
    this.unasked.delete(name);
    if (!this.group || !(name in this.group.last)) return;
    delete this.group.last[name];
    this.changed();
  }

  /** The descriptor of the kept description `name`, with its modules and layout made on this device; null when part of it is gone. */
  private descriptor(name: string): PipelineDescriptor | null {
    try {
      const kept = this.stores.code.get(`p:${name}`)?.context;
      if (typeof kept !== "string") return null;
      const plain = JSON.parse(kept) as { layout: string[]; vertex: { module: string }; fragment?: { module: string } } & Record<string, unknown>;
      const vertex = this.module(plain.vertex.module);
      const fragment = plain.fragment ? this.module(plain.fragment.module) : null;
      if (!vertex || (plain.fragment && !fragment)) return null;
      const bindGroupLayouts = plain.layout.map((entries) => this.once(`g:${entries}`, () => this.original.createBindGroupLayout.call(this.device, { entries: JSON.parse(entries) as unknown })));
      const layout = this.once(`l:${plain.layout.join("\n")}`, () => this.original.createPipelineLayout.call(this.device, { bindGroupLayouts }));
      const descriptor: PipelineDescriptor = { ...plain, layout, vertex: { ...plain.vertex, module: vertex }, fragment: undefined };
      if (plain.fragment) descriptor.fragment = { ...plain.fragment, module: fragment! };
      else delete descriptor.fragment;
      return descriptor;
    } catch {
      return null;
    }
  }

  private module(hash: string): Handle | null {
    const key = `m:${hash}`;
    const have = this.built.get(key);
    if (have) return have;
    const code = this.stores.code.get(key)?.vertexCode;
    if (!code) return null;
    return this.once(key, () => this.original.createShaderModule.call(this.device, { code }));
  }

  private once(key: string, make: () => Handle): Handle {
    let have = this.built.get(key);
    if (!have) this.built.set(key, (have = make()));
    return have;
  }
}

/** @internal `device`'s pipeline list over `stores`, or null for a device without the calls it replaces. */
export function gpuPipelineList(device: unknown, stores: { readonly code: KeptText; readonly groups: KeptText } | null): GpuPipelineList | null {
  const d = device as Partial<ListDevice> | null | undefined;
  if (!stores || !d) return null;
  for (const call of ["createShaderModule", "createBindGroupLayout", "createPipelineLayout", "createRenderPipeline", "createRenderPipelineAsync"] as const) if (typeof d[call] !== "function") return null;
  return new GpuPipelineList(d as ListDevice, stores);
}
