// ADR 0680 on the wire: the codec encodes every number width and booleans, inputs take numbers and booleans only,
// and replication sends a data component's leaves at any depth (nested numbers with quantize, booleans as bits,
// list lengths and slots, string bytes) through the layout.
import { afterEach, describe, expect, it, vi } from "vitest";
import { bool, defineComponent, defineInput, f32, f64, i8, i16, i32, list, ref, str16, u8, u16, u32, replicate } from "../index";
import { World } from "../core/World";
import { GameObject } from "../core/GameObject";
import { Replicated } from "../net/Replicated";
import { createBitReader, createBitWriter, recordCodec } from "../net/codec";
import { applyState, bind, interpolate, layoutOf, predictedPlan, readState, specOf } from "../net/replication/layout";
import { readSpawn, writeSpawn } from "../net/replication/wire";

afterEach(() => vi.restoreAllMocks());

describe("the codec's field kinds (ADR 0680)", () => {
  const schema = { a: f64, b: i8, c: i16, d: u16, e: u32, f: bool, g: i32, h: u8, q: f32 };
  const codec = recordCodec(schema, { q: { quantize: 0.5 } });
  const roundtrip = (values: Record<string, number>, baseline?: Record<string, number>) => {
    const w = createBitWriter();
    codec.write(w, values as never, baseline as never);
    return codec.read(createBitReader(w.finish()), baseline as never);
  };

  it("sends each kind as its column stores it", () => {
    const v = { a: Math.PI, b: -100, c: -30000, d: 65535, e: 4_000_000_000, f: 1, g: -7, h: 200, q: 2.4 };
    expect(roundtrip(v)).toEqual({ ...v, q: 2.5 });
    expect(roundtrip({ ...v, b: 200, d: -1, e: -1, f: 5 })).toMatchObject({ b: -56, d: 65535, e: 2 ** 32 - 1, f: 1 });
  });

  it("delta-encodes against a baseline, wrapping as the storage does", () => {
    const base = { a: 1, b: 127, c: 0, d: 65535, e: 2 ** 32 - 1, f: 0, g: 0, h: 0, q: 0 };
    const next = { a: 1, b: -128, c: 5, d: 0, e: 0, f: 1, g: 0, h: 0, q: 0 };
    expect(roundtrip(next, base)).toEqual(next);
  });

  it("names the kinds in its signature, and refuses what it can't encode", () => {
    expect(codec.signature).toBe("a:f64,b:i8,c:i16,d:u16,e:u32,f:bool,g:i32,h:u8,q:f32~0.5");
    expect(() => recordCodec({ s: str16 } as never)).toThrow(/only numbers and booleans/);
    expect(codec.sameAt(5, 1, 7)).toBe(true); // both true
  });
});

describe("inputs hold numbers and booleans only (ADR 0680)", () => {
  it("accept every number kind and bool", () => {
    expect(() => defineInput("test.netfields.In", { x: f32, n: u16, jump: bool })).not.toThrow();
  });

  it("refuse strings, objects and lists, pointing at RPCs", () => {
    expect(() => defineInput("test.netfields.Bad1", { name: str16 } as never)).toThrow(/numbers and booleans only.*RPC/);
    expect(() => defineInput("test.netfields.Bad2", { pos: { x: f32 } } as never)).toThrow(/numbers and booleans only/);
    expect(() => defineInput("test.netfields.Bad3", { l: list(f32, 2) } as never)).toThrow(/numbers and booleans only/);
  });
});

const Ship = defineComponent("test.netfields.Ship", {
  name: str16,
  sinking: bool,
  hull: { hp: f32, max: f32 },
  crew: list({ role: u8, age: i16 }, 3),
  score: i32,
});
replicate(Ship, { encoding: { hull: { quantize: 0.25 } }, predicted: ["hull.hp", "sinking"] });

/** `state` as a client receives it: through the layout's codec. */
function received(layout: ReturnType<typeof layoutOf>, state: readonly number[]): number[] {
  const fields = layout.codec.fields;
  const w = createBitWriter();
  layout.codec.write(w, Object.fromEntries(state.map((v, i) => [fields[i], v])));
  const back = layout.codec.read(createBitReader(w.finish()));
  return fields.map((f) => back[f]!);
}

function serverNode() {
  const world = new World("runtime", {}, { name: "Server", tags: ["server"] });
  return World._runIn(world, () => {
    const n = GameObject.create("Ship");
    const rep = n.addBehavior(Replicated);
    rep.replicateTransform = false;
    return { world, node: n, rep };
  });
}

function clientNode() {
  const world = new World("runtime", {}, { name: "Client", tags: ["client"] });
  return World._runIn(world, () => {
    const n = GameObject.create("Ghost");
    return { world, node: n, rep: n.addBehavior(Replicated) };
  });
}

describe("replicating nested, boolean, string and list fields (ADR 0680)", () => {
  it("describes every leaf's slot in the spawn's shapes, with quantize on nested f32 leaves", () => {
    const { world, node, rep } = serverNode();
    node.addData(Ship, { name: "Anne" });
    const spec = specOf(world, node, rep);
    const shapes = spec.data.find((d) => d.id === Ship.id)!.fields;
    expect(shapes.length).toBe(16 + 1 + 2 + 1 + 3 + 3 + 1);
    expect(shapes.slice(0, 16).every((s) => s.kind === "u8")).toBe(true); // the name's bytes
    expect(shapes[16]).toEqual({ kind: "bool", quantize: 0 });
    expect(shapes[17]).toEqual({ kind: "f32", quantize: 0.25 });
    expect(shapes[19]).toEqual({ kind: "u16", quantize: 0 }); // the crew's length
    // The shapes travel in the spawn and come back the same (4 bits of kind).
    const w = createBitWriter();
    writeSpawn(w, { kind: 0, path: "p.prefab" } as never, spec, (wr, s) => wr.writeString(s));
    const back = readSpawn(createBitReader(w.finish()), (r) => r.readString());
    expect(back.spec).toEqual(spec);
  });

  it("reads a node's values and writes them to a ghost, which reads them back as JSON", () => {
    const server = serverNode();
    server.node.addData(Ship, { name: "Anne Bonny", sinking: true, hull: { hp: 70.3, max: 100 }, crew: [{ role: 2, age: -3 }], score: 12 });
    const spec = specOf(server.world, server.node, server.rep);
    const layout = layoutOf(spec);
    const state = readState(layout, server.node, server.rep, () => 0);

    const client = clientNode();
    const binding = bind(layout, client.node, client.rep, () => null);
    const store = client.world._dataStore(Ship);
    applyState(layout, binding, received(layout, state));
    expect(store.read(client.node.entity)).toEqual({ name: "Anne Bonny", sinking: true, hull: { hp: 70.25, max: 100 }, crew: [{ role: 2, age: -3 }], score: 12 });
    const version = store.changeVersion(client.node.entity);
    applyState(layout, binding, state);
    applyState(layout, binding, state);
    // Applying the same values again isn't a change.
    const settled = store.changeVersion(client.node.entity);
    applyState(layout, binding, state);
    expect(store.changeVersion(client.node.entity)).toBe(settled);
    expect(version).toBeGreaterThan(0);
  });

  it("predicts nested leaves and booleans named by path, and interpolates only floats", () => {
    const server = serverNode();
    server.node.addData(Ship, { sinking: true, hull: { hp: 50, max: 80 } });
    const layout = layoutOf(specOf(server.world, server.node, server.rep));
    const plan = predictedPlan(layout);
    const state = readState(layout, server.node, server.rep, () => 0);
    expect(plan.pick(state)).toEqual([1, 50]); // sinking, hull.hp, in layout order
    const client = clientNode();
    const binding = bind(layout, client.node, client.rep, () => null);
    plan.apply(binding, [0, 12.5]);
    const s = client.node.getData(Ship)!;
    expect(s.sinking).toBe(false);
    expect(s.hull.hp).toBe(12.5);
    expect(plan.read(binding)).toEqual([0, 12.5]);

    const a = [...state];
    const b = [...state];
    const hp = 2 + 16 + 1; // ownerId, mode, name bytes, sinking
    b[hp] = 60;
    b[2] = 99; // a name byte: snapped
    const out = interpolate(layout, a, b, 0.5, new Array(state.length));
    expect(out[hp]).toBe(55);
    expect(out[2]).toBe(a[2]);
  });

  it("warns once when a replicated row is over 64 bytes, with the worst case per tick", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const Wide = defineComponent("test.netfields.Wide", { values: list(f64, 10) });
    replicate(Wide);
    expect(warn.mock.calls.some(([m]) => /test\.netfields\.Wide.*82 bytes.*at worst \d+ bytes per node per tick/.test(String(m)))).toBe(true);
  });

  it("refuses replicating a field that isn't there, by name or path", () => {
    expect(() => replicate(Ship, { fields: ["hull.nope"] })).toThrow(/isn't a field/);
    expect(() => replicate(Ship, { encoding: { nope: { quantize: 1 } } })).toThrow(/isn't a field/);
  });
});

const Flag = defineComponent("test.netfields.Flag", { holder: ref(GameObject), team: i32, past: list(ref(GameObject), 2) });
replicate(Flag);

describe("replicating references (ADR 0683)", () => {
  it("sends the ghost id a reference points at, and points the client's at its node of that ghost", () => {
    const server = serverNode();
    const [carrier, unsent] = World._runIn(server.world, () => [GameObject.create("Carrier"), GameObject.create("Plain")]);
    server.node.addData(Flag, { holder: carrier, team: 2, past: [unsent!, carrier!] });
    const layout = layoutOf(specOf(server.world, server.node, server.rep));
    const state = readState(layout, server.node, server.rep, (n) => (n === carrier ? 41 : 0));
    // ownerId, mode, then holder's ghost id and generation, team, past's length, past's ghost ids, past's generations
    expect(state.slice(2)).toEqual([41, 0, 2, 2, 0, 41, 0, 0]);

    const client = clientNode();
    const mine = World._runIn(client.world, () => GameObject.create("Carrier ghost"));
    let shown: GameObject | null = null; // ghost 41 isn't on the client yet
    const binding = bind(layout, client.node, client.rep, (id) => (id === 41 ? shown : null));
    const flag = client.node.getData(Flag)!;
    applyState(layout, binding, received(layout, state));
    expect(flag.holder).toBeNull();
    expect(flag.team).toBe(2);
    shown = mine;
    applyState(layout, binding, received(layout, state));
    expect(flag.holder).toBe(mine);
    expect([...flag.past]).toEqual([null, mine]);
  });

  it("refuses predicting a reference", () => {
    expect(() => replicate(Flag, { predicted: ["holder", "team"] })).toThrow(/references can't be predicted \(holder\)/);
  });
});
