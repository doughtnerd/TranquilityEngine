// One third-party node module, instantiated (ADR 0370 "Third-party graph and rig nodes"; T45t). The host duties of
// `anim-plugin-sdk`'s ABI (`native/anim/crates/anim-plugin-sdk/src/abi.rs`) for a *metered* module:
//
// - **Load:** compile, refuse any import, instantiate with none, check the ABI version (`myco_node_abi_version`), read
//   the descriptor (`myco_node_describe`: the blob's length is at offset 8 of its header) and copy it out. The fuel
//   counter starts at 0 in a fresh instance (D64), so it is set before every call into the module, setup calls too.
// - **Per call** (`PLUGIN_CALL`, one record from the core): lay the call's buffers out in one block of the module's
//   memory (allocated once, and again larger when a call needs more: blocks never move or free), copy the inputs,
//   parameters, state and parent indices in, set the fuel to `budget × count + base`, evaluate, and on status 0 copy the
//   output pose and the state back into the core's memory.
// - **Faults:** a trap (out of fuel included: `myco_fuel_get() < 0`) answers `FAULT_TRAP`, and the instance, whose memory
//   may be half-written, is replaced by a fresh one before the next call. A non-zero status is answered as it is. The
//   core then passes input 0 through, keeps the state, and reports the node instance's first fault (D62, D78).
//
// No wasm type leaves this folder. Internal to the animation plugin.
import { callFuel, NODE_FUEL } from "../../../../../engine/animation/pluginNodes";
import { NODE_ABI_VERSION, readPluginDescriptor, type PluginModuleDescriptor } from "../../../../../engine/animation/pluginDescriptor";
import { FAULT_NO_ROOM, FAULT_TRAP, PLUGIN_CALL } from "../../wasm/wire/plugin";
import { recordNodeFuel } from "../../core/frameMeter";

interface NodeExports {
  readonly memory: WebAssembly.Memory;
  myco_node_abi_version(): number;
  myco_node_describe(): number;
  myco_node_alloc(bytes: number): number;
  myco_node_evaluate(kind: number, count: number, bones: number, parents: number, input: number, output: number, params: number, state: number, dt: number): number;
  myco_fuel_set(fuel: bigint): void;
  myco_fuel_get(): bigint;
}

const REQUIRED = ["memory", "myco_node_abi_version", "myco_node_describe", "myco_node_alloc", "myco_node_evaluate", "myco_fuel_set", "myco_fuel_get"] as const;
/** Fuel for setup calls (version, descriptor, allocation): generous, they run once per instance. */
const SETUP_FUEL = 1n << 32n;
/** `abi::BONE_BYTES`; state blocks are 16-aligned (`abi::state_stride`). */
const BONE_BYTES = 40;
const align16 = (n: number) => Math.ceil(n / 16) * 16;
const F = PLUGIN_CALL.fields;

/**
 * Copies `n` bytes from `src` in one buffer to `dst` in another (each given as byte and word views over it), by words
 * when both are 4-aligned: `to.set(from.subarray(src, src + n), dst)` without the view (a destination past the end
 * throws a `RangeError`, as `set` does).
 */
function copyBytes(from8: Uint8Array, from32: Uint32Array, src: number, to8: Uint8Array, to32: Uint32Array, dst: number, n: number): void {
  n = Math.min(n, from8.length - src); // a source range past the end is cut short, as `subarray` cuts it
  if (n <= 0) return;
  if (dst + n > to8.length) throw new RangeError("offset is out of bounds");
  let i = 0;
  if (((src | dst) & 3) === 0) {
    const s = src >>> 2, d = dst >>> 2, words = n >>> 2;
    for (let w = 0; w < words; w++) to32[d + w] = from32[s + w]!;
    i = words << 2;
  }
  for (; i < n; i++) to8[dst + i] = from8[src + i]!;
}

/** @internal Whether `module`'s exports say it was metered (`anim-meter` adds `myco_fuel_set` and its marker). */
export function isMeteredModule(module: WebAssembly.Module): boolean {
  return WebAssembly.Module.customSections(module, "myco.metered").length > 0 || WebAssembly.Module.exports(module).some((e) => e.name === "myco_fuel_set");
}

/** @internal Why the last call faulted, for the warning. */
export interface NodeTrap {
  readonly outOfFuel: boolean;
  readonly message: string;
}

/** @internal A metered node module, instantiated, with its descriptor. */
export class NodeModule {
  /**
   * The module from metered bytes, or why it was refused: imports, missing ABI exports, no fuel counter (not metered),
   * another ABI version, a descriptor that doesn't read, or a trap in a setup call.
   */
  static async create(bytes: Uint8Array, budget: number = NODE_FUEL.default): Promise<{ readonly module: NodeModule } | { readonly error: string }> {
    let compiled: WebAssembly.Module;
    try {
      compiled = await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>);
    } catch (err) {
      return { error: `it isn't a valid wasm module (${err instanceof Error ? err.message : String(err)})` };
    }
    const imports = WebAssembly.Module.imports(compiled);
    if (imports.length > 0) return { error: `node modules import nothing; it imports ${imports[0]!.module}.${imports[0]!.name}` };
    const names = new Set(WebAssembly.Module.exports(compiled).map((e) => e.name));
    if (!names.has("myco_fuel_set")) return { error: "it isn't metered (the editor meters project modules; builds ship them metered)" };
    const missing = REQUIRED.find((n) => !names.has(n));
    if (missing) return { error: `it doesn't export ${missing}` };
    try {
      const exports = (await WebAssembly.instantiate(compiled, {})).exports as unknown as NodeExports;
      exports.myco_fuel_set(SETUP_FUEL);
      const version = exports.myco_node_abi_version() >>> 0;
      if (version !== NODE_ABI_VERSION) return { error: `it implements node ABI ${version}; this engine calls ${NODE_ABI_VERSION}` };
      exports.myco_fuel_set(SETUP_FUEL);
      const at = exports.myco_node_describe() >>> 0;
      const buffer = exports.memory.buffer;
      if (at === 0 || at + 16 > buffer.byteLength) return { error: "its descriptor pointer is out of its memory" };
      const length = new DataView(buffer).getUint32(at + 8, true);
      if (length < 16 || at + length > buffer.byteLength) return { error: "its descriptor runs out of its memory" };
      const blob = new Uint8Array(buffer, at, length).slice();
      const read = readPluginDescriptor(blob);
      if ("error" in read) return { error: read.error };
      return { module: new NodeModule(compiled, exports, blob, read.descriptor, budget) };
    } catch (err) {
      return { error: `it trapped while loading (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  /** The block the call buffers sit in, and its size (0: none yet in this instance). */
  private block = 0;
  private capacity = 0;
  /** Why the last call faulted (null after a success). */
  lastTrap: NodeTrap | null = null;

  private constructor(
    private readonly compiled: WebAssembly.Module,
    private exports: NodeExports,
    /** The descriptor blob as the module returned it (what `plugin_register` takes). */
    readonly descriptorBytes: Uint8Array,
    readonly descriptor: PluginModuleDescriptor,
    /** Fuel per node instance per call (the plugin's declared `budget`). */
    public budget: number,
  ) {}

  /** A fresh instance after a trap (synchronous: the module is compiled already, and at most 8 MiB, the meter's limit). */
  private reinstantiate(): void {
    this.exports = new WebAssembly.Instance(this.compiled, {}).exports as unknown as NodeExports;
    this.block = 0;
    this.capacity = 0;
  }

  /** At least `bytes` of call buffer in the module's memory; 0 when the module can't give them. */
  private room(bytes: number): number {
    if (bytes <= this.capacity) return this.block;
    const want = Math.max(bytes, this.capacity * 2, 4096);
    this.exports.myco_fuel_set(SETUP_FUEL);
    const at = this.exports.myco_node_alloc(want) >>> 0;
    if (at === 0) return 0;
    this.block = at;
    this.capacity = want;
    return at;
  }

  /** Views over the core's memory, rebuilt only when it moves (it grows by replacing its buffer). */
  private core: ArrayBuffer | null = null;
  private coreView: DataView | null = null;
  private core8 = new Uint8Array(0);
  private core32 = new Uint32Array(0);
  /** Views over this instance's memory, rebuilt when it grows or the instance is replaced. */
  private own: ArrayBuffer | null = null;
  private own8 = new Uint8Array(0);
  private own32 = new Uint32Array(0);
  /** The fuel of the last call's (budget, count), so a steady call reuses its bigint. */
  private fuelBudget = -1;
  private fuelCount = -1;
  private fuel = 0n;
  private fuelNumber = 0;

  private coreViews(core: ArrayBuffer): DataView {
    if (this.core !== core || !this.coreView) {
      this.core = core;
      this.coreView = new DataView(core);
      this.core8 = new Uint8Array(core);
      this.core32 = new Uint32Array(core, 0, core.byteLength >>> 2);
    }
    return this.coreView;
  }

  private ownViews(): void {
    const buffer = this.exports.memory.buffer;
    if (this.own === buffer) return;
    this.own = buffer;
    this.own8 = new Uint8Array(buffer);
    this.own32 = new Uint32Array(buffer, 0, buffer.byteLength >>> 2);
  }

  /**
   * Answers the core's host call: the `PLUGIN_CALL` record at byte `record` of the core's memory `core`. Returns 0, the
   * module's non-zero status, or a `FAULT_*`. Allocates nothing in steady state: the views are cached per buffer and
   * the copies run over them.
   */
  call(core: ArrayBuffer, record: number): number {
    const view = this.coreViews(core);
    const kind = view.getUint32(record + F.kind.offset, true), count = view.getUint32(record + F.count.offset, true);
    const bones = view.getUint32(record + F.bones.offset, true), inputs = view.getUint32(record + F.inputs.offset, true);
    const paramWords = view.getUint32(record + F.paramWords.offset, true), stateBytes = view.getUint32(record + F.stateBytes.offset, true);
    const parents = view.getUint32(record + F.parents.offset, true);
    const dt = view.getFloat32(record + F.dt.offset, true);
    const pose = bones * BONE_BYTES;
    const inputSize = count * inputs * pose, outputSize = count * pose, paramsSize = count * paramWords * 4;
    const stateSize = count * align16(stateBytes), parentsSize = parents ? bones * 2 : 0;
    const total = align16(inputSize) + align16(outputSize) + align16(paramsSize) + stateSize + align16(parentsSize);
    try {
      const base = this.room(total);
      if (base === 0) return this.fault(FAULT_NO_ROOM, false, `it couldn't allocate ${total} bytes for the call`);
      // The buffers in a row, each 16-aligned.
      const pInput = base;
      const pOutput = pInput + align16(inputSize);
      const pParams = pOutput + align16(outputSize);
      const pState = pParams + align16(paramsSize);
      const pParents = pState + align16(stateSize);
      this.ownViews();
      const from8 = this.core8, from32 = this.core32, to8 = this.own8, to32 = this.own32;
      copyBytes(from8, from32, view.getUint32(record + F.input.offset, true), to8, to32, pInput, inputSize);
      copyBytes(from8, from32, view.getUint32(record + F.params.offset, true), to8, to32, pParams, paramsSize);
      copyBytes(from8, from32, view.getUint32(record + F.state.offset, true), to8, to32, pState, stateSize);
      copyBytes(from8, from32, parents, to8, to32, pParents, parentsSize);
      if (this.fuelBudget !== this.budget || this.fuelCount !== count) {
        this.fuelBudget = this.budget;
        this.fuelCount = count;
        this.fuel = callFuel(this.budget, count);
        this.fuelNumber = Number(this.fuel);
      }
      const fuel = this.fuel;
      this.exports.myco_fuel_set(fuel);
      let status: number;
      try {
        status = this.exports.myco_node_evaluate(kind, count, bones, parents ? pParents : 0, inputSize ? pInput : 0, pOutput, paramsSize ? pParams : 0, stateSize ? pState : 0, dt) >>> 0;
      } catch (err) {
        const outOfFuel = this.exports.myco_fuel_get() < 0n;
        this.reinstantiate();
        return this.fault(FAULT_TRAP, outOfFuel, outOfFuel ? `it ran out of its instruction budget (${fuel} for ${count} instance${count === 1 ? "" : "s"})` : `it trapped (${err instanceof Error ? err.message : String(err)})`);
      }
      recordNodeFuel(this.fuelNumber - Number(this.exports.myco_fuel_get()));
      if (status !== 0) return this.fault(status, false, `it returned status ${status}`);
      this.ownViews(); // the evaluate may have grown the module's memory
      const back8 = this.own8, back32 = this.own32;
      copyBytes(back8, back32, pOutput, from8, from32, view.getUint32(record + F.output.offset, true), outputSize);
      if (stateSize > 0) copyBytes(back8, back32, pState, from8, from32, view.getUint32(record + F.state.offset, true), stateSize);
      this.lastTrap = null;
      return 0;
    } catch (err) {
      // A trap in a setup call (allocation) or a copy out of range: the instance can't be trusted either.
      this.reinstantiate();
      return this.fault(FAULT_TRAP, false, `it trapped (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private fault(status: number, outOfFuel: boolean, message: string): number {
    this.lastTrap = { outOfFuel, message };
    return status;
  }
}
