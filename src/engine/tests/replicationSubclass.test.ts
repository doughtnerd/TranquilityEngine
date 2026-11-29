import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameBehavior, GameObject, Replicated, behavior, field, type BootstrapConfig, type LinkConfig } from "../index";
import { World } from "../core/World";

// ADR 0551: a replicated node whose components include a subclass before its base class
// (a Boss extends Enemy before an Enemy). Server and client number "the nth component of exactly
// type T" the same way, so each component's replicated values, strings and enabled state reach
// the matching component on the ghost, and the ghost keeps the server's components.

let clock = 0;
const now = () => clock;
const DT = 1 / 60;
const engines: Engine[] = [];

afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

function step(engine: Engine, frames = 1): void {
  for (let i = 0; i < frames; i++) {
    clock += DT * 1000;
    engine.step(DT);
  }
}

@behavior("test.sub.Enemy")
class Enemy extends GameBehavior {
  @field(Number, { replicate: true }) hp = 0;
  @field(String, { replicate: true }) label = "";
}

@behavior("test.sub.Boss")
class Boss extends Enemy {
  @field(Number, { replicate: true }) rage = 0;
}

Assets.addSource(
  Assets.fromObject({
    "prefabs/subclassPair.json": {
      format: "myco.scene@1",
      nodes: [
        {
          id: "pair",
          name: "Pair",
          components: [
            { type: "net.Replicated" },
            { type: "test.sub.Boss", data: { hp: 100, label: "boss", rage: 3 } },
            { type: "test.sub.Enemy", data: { hp: 5, label: "minion" } },
          ],
        },
      ],
    },
  }),
);

function bootstrap(): BootstrapConfig {
  const links: LinkConfig[] = [{ from: "P1", to: "Server", transport: "loopback", options: { now } }];
  return { worlds: [{ name: "P1", tags: ["client"] }, { name: "Server", tags: ["server"] }], links };
}

/** The node's components whose class is exactly `type`. */
const exactly = <T extends Enemy>(node: GameObject, type: new () => T): T[] => node.getBehaviors(Enemy).filter((c): c is T => c.constructor === type);

function ghostOf(client: World, node: GameObject): GameObject | null {
  const id = node.getBehavior(Replicated)!.ghostId;
  for (const rep of client._componentsOfType(Replicated)) if (rep.isGhost && rep.ghostId === id && rep.node.isValid) return rep.node;
  return null;
}

describe("replicating a subclass beside its base class (ADR 0551)", () => {
  it("each component's values, strings and enabled state reach the matching ghost component", async () => {
    const engine = await Engine.create({ headless: true, bootstrap: bootstrap() });
    engines.push(engine);
    const server = engine._world("Server")!;
    const client = engine._world("P1")!;
    step(engine, 10);
    const pair = World._runIn(server, () => GameObject.instantiate("prefabs/subclassPair.json"));
    step(engine, 30);

    const ghost = ghostOf(client, pair)!;
    expect(ghost).not.toBeNull();
    // The ghost keeps the server's components: one Boss, one Enemy.
    expect(exactly(ghost, Boss)).toHaveLength(1);
    expect(exactly(ghost, Enemy)).toHaveLength(1);
    const [boss] = exactly(ghost, Boss);
    const [enemy] = exactly(ghost, Enemy);
    expect([boss.hp, boss.label, boss.rage]).toEqual([100, "boss", 3]);
    expect([enemy.hp, enemy.label]).toEqual([5, "minion"]);

    World._runIn(server, () => {
      const serverEnemy = exactly(pair, Enemy)[0];
      serverEnemy.hp = 7;
      serverEnemy.label = "grunt";
      serverEnemy.enabled = false;
    });
    step(engine, 30);
    expect([enemy.hp, enemy.label, enemy.enabled]).toEqual([7, "grunt", false]);
    expect([boss.hp, boss.label, boss.enabled]).toEqual([100, "boss", true]);
  });
});
