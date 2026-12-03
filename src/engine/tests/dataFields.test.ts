// ADR 0680: data component fields cover JSON values (numbers of every width, booleans, fixed-size strings, nested
// objects, fixed-capacity lists), through views that are made once and allocate nothing to read, change versions,
// columns for hot loops and byte comparisons of strings.
import { afterEach, describe, expect, it, vi } from "vitest";
import { bool, defineComponent, f32, f64, i8, i16, i32, list, str16, str32, str512, u8, u16, u32, type Columns, type DataView, type ListView } from "../index";
import { World } from "../core/World";
import { WorldData } from "../core/worldData";
import { sharedIntern } from "../core/layout";
import { listComponents, writeField } from "../editor/sceneNodes";

const Ship = defineComponent("test.fields.Ship", {
  captain: str32,
  sinking: bool,
  hull: { hp: f32, max: f32 },
  crew: list({ name: str16, role: u8 }, 4),
});
const Numbers = defineComponent("test.fields.Numbers", { a: f64, b: i8, c: i16, d: i32, e: u8, f: u16, g: u32, h: f32 });
const Tags = defineComponent("test.fields.Tags", { tags: list(str16, 3), grid: list(list(u8, 2), 2), on: list(bool, 2) });

function node(world = new World()) {
  return world._createNode("n", world.root.entity);
}

afterEach(() => vi.restoreAllMocks());

describe("data component fields as JSON values (ADR 0680)", () => {
  it("adds from plain JSON and reads plain values back; missing fields take their defaults", () => {
    const n = node();
    const s = n.addData(Ship, { captain: "Anne Bonny", hull: { hp: 100, max: 100 }, crew: [{ name: "Mary", role: 2 }] });
    expect(s.captain).toBe("Anne Bonny");
    expect(s.sinking).toBe(false);
    expect(s.hull.hp).toBe(100);
    expect(s.crew.length).toBe(1);
    expect(s.crew[0]!.name).toBe("Mary");
    expect(s.crew[0]!.role).toBe(2);
    expect(JSON.parse(JSON.stringify(s))).toEqual({ captain: "Anne Bonny", sinking: false, hull: { hp: 100, max: 100 }, crew: [{ name: "Mary", role: 2 }] });
    expect(n.addData(Tags)).toMatchObject({});
    expect(JSON.parse(JSON.stringify(n.getData(Tags)))).toEqual({ tags: [], grid: [], on: [] });
  });

  it("writes through nested objects, lists and strings as the ADR's example does", () => {
    const s = node().addData(Ship, { captain: "Anne Bonny", hull: { hp: 100, max: 100 } });
    s.hull.hp -= 10;
    expect(s.crew.push({ name: "Mary", role: 2 })).toBe(true);
    s.captain = "Calico Jack";
    s.sinking = true;
    expect(s.hull.hp).toBe(90);
    expect(s.crew[0]!.name).toBe("Mary");
    expect(s.captain).toBe("Calico Jack");
    expect(s.sinking).toBe(true);
    s.hull = { hp: 1, max: 2 };
    expect(s.hull.max).toBe(2);
  });

  it("stores every number width as its typed array does", () => {
    const v = node().addData(Numbers, { a: 0.1, b: 130, c: 40000, d: 2 ** 31, e: 300, f: -1, g: -1, h: 0.1 });
    expect([v.a, v.b, v.c, v.d, v.e, v.f, v.g, v.h]).toEqual([0.1, -126, -25536, -(2 ** 31), 44, 65535, 2 ** 32 - 1, Math.fround(0.1)]);
  });

  it("reads booleans as booleans", () => {
    const s = node().addData(Ship, { sinking: true });
    expect(s.sinking).toBe(true);
    s.sinking = false;
    expect(s.sinking).toBe(false);
  });

  it("lists: index, iterate, set, clear; push past capacity drops and warns once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = node().addData(Tags, { tags: ["a"], grid: [[1], [2, 3]], on: [true, false] });
    expect([...t.tags]).toEqual(["a"]);
    expect(t.tags.push("b")).toBe(true);
    expect(t.tags.push("c")).toBe(true);
    expect(t.tags.push("d")).toBe(false);
    expect(t.tags.push("e")).toBe(false);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("tags")).length).toBe(1);
    expect(t.tags.length).toBe(3);
    expect(t.tags.capacity).toBe(3);
    t.tags.set(1, "B");
    t.tags[2] = "C";
    expect([...t.tags]).toEqual(["a", "B", "C"]);
    expect(t.tags[3]).toBeUndefined();
    expect(() => t.tags.set(5, "x")).toThrow(RangeError);
    expect([...t.grid].map((row) => [...row])).toEqual([[1], [2, 3]]);
    expect([...t.on]).toEqual([true, false]);
    t.tags.clear();
    expect(t.tags.length).toBe(0);
    expect([...t.tags]).toEqual([]);
  });

  it("strings: cut at the last whole UTF-8 character that fits, warned once per component and field", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = node().addData(Ship);
    s.captain = "€".repeat(20); // 60 bytes into 31
    expect(s.captain).toBe("€".repeat(10));
    s.captain = "x".repeat(50);
    expect(s.captain).toBe("x".repeat(31));
    expect(warn.mock.calls.filter(([m]) => String(m).includes("captain")).length).toBe(1);
    s.crew.push({ name: "a very long sailor name", role: 1 });
    expect(s.crew[0]!.name).toBe("a very long sai");
  });
});

describe("zero allocation in steady state (ADR 0680)", () => {
  it("makes nested object and list views once and keeps them", () => {
    const n = node();
    const s = n.addData(Ship, { crew: [{ name: "M", role: 1 }, { name: "J", role: 2 }] });
    expect(s.hull).toBe(s.hull);
    expect(s.crew).toBe(s.crew);
    expect(s.crew[1]).toBe(s.crew[1]);
    expect(n.getData(Ship)!.crew).toBe(s.crew);
  });

  it("iterates a list with one reused iterator; a nested loop over the same list gets its own", () => {
    const t = node().addData(Tags, { tags: ["a", "b"] });
    const it1 = t.tags[Symbol.iterator]();
    while (!it1.next().done);
    const it2 = t.tags[Symbol.iterator]();
    expect(it2).toBe(it1);
    while (!it2.next().done);
    const pairs: string[] = [];
    for (const x of t.tags) for (const y of t.tags) pairs.push(x + y);
    expect(pairs).toEqual(["aa", "ab", "ba", "bb"]);
  });

  it("decodes a string once per change: unchanged reads return the same string without decoding", () => {
    const s = node().addData(Ship, { captain: "Steady Captain" });
    const first = s.captain;
    const decodes = sharedIntern.decodes;
    for (let i = 0; i < 100; i++) expect(s.captain).toBe(first);
    expect(sharedIntern.decodes).toBe(decodes);
    s.hull.hp = 5; // another field changed: the row's version moved, the intern table finds the value
    expect(s.captain).toBe(first);
    expect(sharedIntern.decodes).toBe(decodes);
  });

  it("shares one string between rows holding the same bytes (interned)", () => {
    const world = new World();
    const a = node(world).addData(Ship, { captain: "Team Red" });
    const b = node(world).addData(Ship, { captain: "Team Red" });
    expect(a.captain).toBe(b.captain);
  });
});

describe("change versions (ADR 0680)", () => {
  it("move on a write through a view that changes a value, and on add; raw column writes need markChanged", () => {
    const world = new World();
    const n = node(world);
    const store = world._dataStore(Ship);
    const s = n.addData(Ship);
    const v0 = store.changeVersion(n.entity);
    expect(v0).toBeGreaterThan(0);
    s.hull.hp = 3;
    const v1 = store.changeVersion(n.entity);
    expect(v1).not.toBe(v0);
    s.crew.push({ name: "x", role: 1 });
    s.captain = "y";
    expect(store.changeVersion(n.entity)).not.toBe(v1);
    const cols = store.columns() as unknown as Columns<typeof Ship.schema>;
    const before = cols.changeVersion(n.entity);
    cols["hull.max"][n.entity] = 9;
    expect(cols.changeVersion(n.entity)).toBe(before);
    cols.markChanged(n.entity);
    expect(cols.changeVersion(n.entity)).not.toBe(before);
    expect(s.hull.max).toBe(9);
  });

  it("stay put when a write leaves every stored value as it was", () => {
    const world = new World();
    const n = node(world);
    const store = world._dataStore(Ship);
    const s = n.addData(Ship, { captain: "Anne", sinking: true, hull: { hp: 0.1, max: 5 }, crew: [{ name: "Mary", role: 2 }] });
    const nums = n.addData(Numbers, { d: 7, e: 1 });
    const numStore = world._dataStore(Numbers);
    const version = store.changeVersion(n.entity);
    const numVersion = numStore.changeVersion(n.entity);
    s.hull.hp = 0.1; // an f32 holds Math.fround(0.1): writing 0.1 again is the same stored value
    s.hull.max = 5;
    s.sinking = true;
    s.captain = "Anne";
    s.crew[0]!.name = "Mary";
    s.crew.set(0, { name: "Mary", role: 2 });
    s.hull = { hp: 0.1, max: 5 };
    nums.d = 7;
    nums.e = 257; // wraps to 1 in a u8
    expect(store.changeVersion(n.entity)).toBe(version);
    expect(numStore.changeVersion(n.entity)).toBe(numVersion);
    s.captain = "x".repeat(40); // cut to 30 bytes: a change
    const cut = store.changeVersion(n.entity);
    expect(cut).not.toBe(version);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    s.captain = "x".repeat(50); // cut to the same 30 bytes: no change
    expect(store.changeVersion(n.entity)).toBe(cut);
    s.crew[0]!.role = 3;
    const moved = store.changeVersion(n.entity);
    expect(moved).not.toBe(cut);
    s.crew.clear();
    const cleared = store.changeVersion(n.entity);
    expect(cleared).not.toBe(moved);
    s.crew.clear(); // already empty
    expect(store.changeVersion(n.entity)).toBe(cleared);
    s.crew.push({ name: "", role: 0 }); // the length changed, though the element holds defaults
    expect(store.changeVersion(n.entity)).not.toBe(cleared);
  });

  it("let a cached string see a raw byte write once it's marked changed", () => {
    const world = new World();
    const n = node(world);
    const s = n.addData(Ship, { captain: "Anne" });
    expect(s.captain).toBe("Anne");
    const cols = world._dataStore(Ship).columns() as unknown as Columns<typeof Ship.schema>;
    cols.captain.bytes[n.entity * cols.captain.stride + 1] = "B".charCodeAt(0);
    expect(s.captain).toBe("Anne"); // not marked: the cache still holds the old value
    cols.markChanged(n.entity);
    expect(s.captain).toBe("Bnne");
  });
});

describe("columns for hot loops (ADR 0064, 0680)", () => {
  it("expose numeric leaves by path, list lengths and slots, and strings as bytes with a stride", () => {
    const world = new World();
    const n = node(world);
    n.addData(Ship, { captain: "Anne", hull: { hp: 7, max: 8 }, crew: [{ name: "M", role: 3 }] });
    const cols = world._dataStore(Ship).columns() as unknown as Columns<typeof Ship.schema>;
    expect(cols["hull.hp"]).toBeInstanceOf(Float32Array);
    expect(cols["hull.hp"][n.entity]).toBe(7);
    expect(cols["crew.$length"][n.entity]).toBe(1);
    expect(cols["crew.role"][n.entity * 4]).toBe(3);
    expect(cols.captain.stride).toBe(32);
    expect(cols.captain.bytes[n.entity * 32]).toBe(4);
    expect(cols.captain.equals(n.entity, "Anne")).toBe(true);
    expect(cols.captain.equals(n.entity, "Ann")).toBe(false);
    expect(cols["crew.name"].equals(n.entity, "M", 0)).toBe(true);
    expect(Object.keys(cols)).not.toContain("markChanged");
  });

  it("keep the flat `arrays` record of numeric code working", () => {
    const world = new World();
    const n = node(world);
    n.addData(Numbers, { h: 2 });
    expect(world._dataStore(Numbers).arrays.h![n.entity]).toBe(2);
  });

  it("are the same object until the arrays are replaced", () => {
    const world = new World();
    node(world).addData(Ship);
    const store = world._dataStore(Ship);
    expect(store.columns()).toBe(store.columns());
  });
});

describe("string comparisons without decoding (ADR 0680)", () => {
  it("compare a view's string field, or a list element's, with a literal", () => {
    const s = node().addData(Ship, { captain: "Anne", crew: [{ name: "Mary", role: 1 }] });
    expect(Ship.equals(s, "captain", "Anne")).toBe(true);
    expect(Ship.equals(s, "captain", "anne")).toBe(false);
    expect(Ship.equals(s.crew[0]!, "name", "Mary")).toBe(true);
    expect(() => Ship.equals(s, "sinking", "x")).toThrow(/isn't a string field/);
  });
});

describe("sizes (ADR 0680)", () => {
  it("knows each component's row size", () => {
    expect(Ship.rowBytes).toBe(32 + 1 + 8 + 2 + 4 * 16 + 4);
  });

  it("warns once at definition for a row over 256 bytes, a str512 and a list over 256 bytes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    defineComponent("test.fields.Big", { note: str512, many: list(f32, 100) });
    const messages = warn.mock.calls.map(([m]) => String(m));
    expect(messages.some((m) => m.includes("test.fields.Big: a row takes"))).toBe(true);
    expect(messages.some((m) => m.includes("test.fields.Big.note is str512"))).toBe(true);
    expect(messages.some((m) => m.includes("test.fields.Big.many is list(f32, 100)"))).toBe(true);
    warn.mockClear();
    defineComponent("test.fields.Small", { a: f32, s: str32 });
    expect(warn).not.toHaveBeenCalled();
  });

  it("refuses the RPC string and other non-field types with what to use instead", () => {
    expect(() => defineComponent("test.fields.Bad", { s: { kind: "str" } } as never)).toThrow(/str16, str32/);
    expect(() => defineComponent("test.fields.Bad2", { s: "f32" } as never)).toThrow(/isn't a field type/);
  });
});

describe("script reloads keep values (ADR 0125, 0680)", () => {
  it("move rows to the new definition through the layouts, keeping what fits", () => {
    const Old = defineComponent("test.fields.ReloadOld", { name: str32, hp: f32, crew: list(u8, 4) });
    const New = defineComponent("test.fields.ReloadNew", { name: str16, hp: i32, crew: list(u8, 2), added: bool });
    const data = new WorldData(4);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    data.store(Old).add(2, { name: "A name longer than fifteen", hp: 3.7, crew: [1, 2, 3] });
    data.swapDefinitions((d) => (d === Old ? New : undefined));
    expect(data.store(New).read(2)).toEqual({ name: "A name longer t", hp: 3, crew: [1, 2], added: false });
  });
});

describe("the editor's view of data fields (ADR 0680)", () => {
  it("lists values as plain JSON with row size and string/list usage, and writes JSON back", () => {
    const n = node();
    n.addData(Ship, { captain: "Anne", crew: [{ name: "M", role: 1 }] });
    const info = listComponents(n).find((c) => c.type === Ship.id)!;
    expect(info.rowBytes).toBe(Ship.rowBytes);
    const byName = Object.fromEntries(info.fields.map((f) => [f.name, f]));
    expect(byName.hull!.value).toEqual({ hp: 0, max: 0 });
    expect(byName.crew!.value).toEqual([{ name: "M", role: 1 }]);
    expect(byName.captain!.usage).toEqual({ used: 4, capacity: 31, unit: "bytes" });
    expect(byName.crew!.usage).toEqual({ used: 1, capacity: 4, unit: "elements" });
    expect(writeField(n, Ship.id, 0, "hull", { hp: 5, max: 6 })).toBe(true);
    expect(writeField(n, Ship.id, 0, "captain", "Mary")).toBe(true);
    expect(writeField(n, Ship.id, 0, "nope", 1)).toBe(false);
    const s = n.getData(Ship)!;
    expect(s.hull.hp).toBe(5);
    expect(s.captain).toBe("Mary");
  });
});

// Types follow the schema (compile-time checks).
function _types(s: DataView<typeof Ship.schema>): void {
  const name: string = s.captain;
  const flag: boolean = s.sinking;
  const hp: number = s.hull.hp;
  const crew: ListView = s.crew as unknown as ListView;
  void [name, flag, hp, crew];
}
void _types;
