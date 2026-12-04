import { afterEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Transform, any, defineComponent, defineSystem, f32, i32, none, type SystemState } from "../index";

// ADR 0684: `any(…)` (at least one of them, each view or null) and `none(…)` (none of them) query terms, matched in one
// pass with the query's other terms.

const Spot = defineComponent("test.anyNone.Spot", { size: f32 });
const Boat = defineComponent("test.anyNone.Boat", { team: i32 });
const Rock = defineComponent("test.anyNone.Rock", { radius: f32 });
const Claimed = defineComponent("test.anyNone.Claimed", { by: i32 });

let body: ((state: SystemState) => void) | null = null;
defineSystem({
  name: "test.anyNone.run",
  onUpdate: (_q, state) => body?.(state),
});

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  body = null;
});

/** The names of a query's rows (the row object is reused: read each as it comes). */
function names(q: Iterable<{ readonly node: GameObject }>): string[] {
  const out: string[] = [];
  for (const r of q) out.push(r.node.name);
  return out;
}

/** Step once, running `fn` inside the system; returns what it returned. */
async function inSystem<T>(setup: () => void, fn: (state: SystemState) => T): Promise<T> {
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  setup();
  let out!: T;
  body = (state) => {
    out = fn(state);
  };
  engine.step(1 / 60);
  return out;
}

describe("any(…) and none(…) query terms (ADR 0684)", () => {
  it("any: nodes with at least one, each view or null, in one pass", async () => {
    const seen = await inSystem(
      () => {
        const boat = GameObject.create("boat");
        boat.addData(Spot, { size: 1 });
        boat.addData(Boat, { team: 2 });
        const rock = GameObject.create("rock");
        rock.addData(Spot, { size: 3 });
        rock.addData(Rock, { radius: 5 });
        GameObject.create("bare").addData(Spot); // neither: not matched
        GameObject.create("noSpot").addData(Boat); // no Spot: not matched
      },
      (state) => {
        const out: string[] = [];
        for (const r of state.query(Transform, Spot, any(Boat, Rock))) {
          // r.boat: BoatView | null, narrowed by the check
          if (r.boat) out.push(`${r.node.name} boat ${r.boat.team} size ${r.spot.size}`);
          else if (r.rock) out.push(`${r.node.name} rock ${r.rock.radius}`);
          if (r.boat && r.rock) out.push("both?");
          void r.transform;
        }
        return out;
      },
    );
    expect(seen.sort()).toEqual(["boat boat 2 size 1", "rock rock 5"]);
  });

  it("a node with several of them has every view; columns say which row has which", async () => {
    const out = await inSystem(
      () => {
        const both = GameObject.create("both");
        both.addData(Spot);
        both.addData(Boat, { team: 7 });
        both.addData(Rock, { radius: 1.5 });
        const rock = GameObject.create("rock");
        rock.addData(Spot);
        rock.addData(Rock, { radius: 4 });
      },
      (state) => {
        const q = state.query(Spot, any(Boat, Rock));
        const rows: unknown[][] = [];
        for (const r of q) rows.push([r.node.name, r.boat?.team ?? null, r.rock?.radius ?? null]);
        const boats = q.column(Boat);
        const has = [...q.indices].map((i) => [q.node(i).name, boats.has(i)]);
        return { rows, has };
      },
    );
    expect(out.rows.sort()).toEqual([["both", 7, 1.5], ["rock", null, 4]]);
    expect(out.has.sort()).toEqual([["both", true], ["rock", false]]);
  });

  it("none: leaves out nodes with any of them; their views aren't in the row", async () => {
    const free = await inSystem(
      () => {
        GameObject.create("free").addData(Boat);
        const taken = GameObject.create("taken");
        taken.addData(Boat);
        taken.addData(Claimed, { by: 0 });
      },
      (state) => names(state.query(Boat, none(Claimed))),
    );
    expect(free).toEqual(["free"]);
  });

  it("any without required data walks every node; none with Transform only walks the transforms", async () => {
    const out = await inSystem(
      () => {
        GameObject.create("boat").addData(Boat);
        GameObject.create("rock").addData(Rock);
        GameObject.create("plain");
      },
      (state) => ({
        any: names(state.query(any(Boat, Rock))).sort(),
        none: names(state.query(Transform, none(Boat, Rock))).filter((n) => n === "plain" || n === "boat" || n === "rock"),
      }),
    );
    expect(out.any).toEqual(["boat", "rock"]);
    expect(out.none).toEqual(["plain"]);
  });

  it("is cached by what the terms name, so a query made every frame is the same one", async () => {
    const same = await inSystem(
      () => {},
      (state) => state.query(Spot, any(Boat, Rock), none(Claimed)) === state.query(Spot, any(Boat, Rock), none(Claimed)) && (state.query(Spot, any(Boat, Rock)) as unknown) !== state.query(Spot, any(Rock, Boat)),
    );
    expect(same).toBe(true);
  });

  it("rows see data removed earlier in the run", async () => {
    let a!: GameObject;
    const out = await inSystem(
      () => {
        a = GameObject.create("a");
        a.addData(Spot);
        a.addData(Boat);
      },
      (state) => {
        const q = state.query(Spot, any(Boat, Rock));
        const matched = q.count;
        a.removeData(Boat);
        return [matched, names(q).length];
      },
    );
    expect(out).toEqual([1, 0]);
  });

  it("refuses what it can't match, and types the rows", async () => {
    expect(() => any()).toThrow(/at least one/);
    expect(() => any(Transform as never)).toThrow(/data component/);
    expect(() => none(Boat, Boat)).toThrow(/twice/);
    await inSystem(
      () => {},
      (state) => {
        const q = state.query(Spot, any(Boat), none(Claimed));
        for (const r of q) {
          // @ts-expect-error an any(…) view may be null
          void r.boat.team;
          // @ts-expect-error none(…) components aren't in the row
          void r.claimed;
        }
        // @ts-expect-error none(…) components have no columns here
        expect(() => q.column(Claimed)).toThrow(/none/);
      },
    );
  });

  it("refuses a field named has (columns have a has method)", () => {
    expect(() => defineComponent("test.anyNone.Bad", { has: i32 })).toThrow(/reserved/);
  });
});
