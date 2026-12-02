import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Color, Engine, GameObject, Input } from "../../../engine/index";
import { World } from "../../../engine/core/World";
import { UIButton, UIText } from "../../../engine/ui/components";
import { UIPointer } from "../../../engine/tests/uiPointer";
import { UIView } from "./UIView";
import * as HudModule from "./testComponents/Hud.svelte";

// ADR 0667 part 6: `UIView.maxUpdateRate` caps how often a view's UI updates (its queued Svelte changes and its
// restyles), as Ultralight's `set_max_render_fps`; input, a resize and enabling the view update it at once.

const DT = 1 / 60;
let engine: Engine;
let pointer: UIPointer | null = null;

beforeEach(async () => {
  Input.reset();
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "ui/hud.svelte": HudModule }));
  engine = await Engine.create({ headless: true });
});

afterEach(() => {
  pointer?.dispose();
  pointer = null;
  engine.dispose();
  Assets.clearSources();
  Input.reset();
  vi.restoreAllMocks();
});

interface Shop {
  title: string;
  coins: number;
  items: { id: string; label: string; price: number }[];
}

async function hud(maxUpdateRate: number): Promise<{ v: UIView; shop: Shop }> {
  const items = [
    { id: "a", label: "Apple", price: 2 },
    { id: "b", label: "Bow", price: 3 },
    { id: "c", label: "Crown", price: 50 },
  ];
  const v = GameObject.create("UI").addBehavior(UIView, { component: "asset:ui/hud.svelte", props: { shop: { title: "Shop", coins: 10, items } }, maxUpdateRate });
  await v.ready;
  return { v, shop: v.props.shop as Shop };
}

const title = (v: UIView) => v.query("#title")!.as(UIText).text;
const crownPrice = (v: UIView) => v.query("#item-c span")!.as(UIText).color;
const RED = Color.from("#ff0000");

/** Step frames, returning for each whether `title` read `expected` after it. */
function frames(n: number, v: UIView, expected: string): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) {
    engine.step(DT);
    out.push(title(v) === expected);
  }
  return out;
}

describe("UIView.maxUpdateRate", () => {
  it("is 0 by default: a change shows in the frame after it", async () => {
    const { v, shop } = await hud(0);
    expect(v.maxUpdateRate).toBe(0);
    engine.step(DT);
    shop.title = "Store";
    engine.step(DT);
    expect(title(v)).toBe("Store (10 left)");
    shop.coins = 100; // `.dear` goes: a class change, restyled
    engine.step(DT);
    expect(crownPrice(v)).not.toEqual(RED);
  });

  it("at 10 a second over 60 frames a second, shows queued changes and restyles on every sixth frame only", async () => {
    const { v, shop } = await hud(10);
    engine.step(DT); // its first frame updates
    shop.title = "Store";
    shop.coins = 100;
    expect(frames(6, v, "Store (100 left)")).toEqual([false, false, false, false, false, true]);
    // Between updates nothing changed, then everything at once: the text and the restyle from the class change.
    expect(crownPrice(v)).not.toEqual(RED);

    shop.coins = 10; // `.dear` again
    for (let i = 0; i < 5; i++) {
      engine.step(DT);
      expect(crownPrice(v)).not.toEqual(RED);
    }
    engine.step(DT);
    expect(crownPrice(v)).toEqual(RED);

    // A new rate applies at once; 0 updates every frame.
    v.maxUpdateRate = 0;
    shop.title = "Bazaar";
    expect(frames(1, v, "Bazaar (10 left)")).toEqual([true]);
  });

  it("keeps updating while the game is paused (it counts unscaled time)", async () => {
    const { v, shop } = await hud(20);
    World.require().time.timeScale = 0;
    engine.step(DT);
    shop.title = "Paused";
    expect(frames(3, v, "Paused (10 left)")).toEqual([false, false, true]);
  });

  it("updates at once when input reaches one of its elements", async () => {
    const { v, shop } = await hud(10);
    pointer = await UIPointer.create(World.require());
    engine.step(DT);
    engine.step(DT);
    shop.title = "Store";
    pointer.click(v.query("#item-b")!.as(UIButton)); // a frame between updates
    engine.step(DT);
    expect(title(v)).toBe("Store (7 left)");
    expect(v.query("#item-b")!.as(UIButton).backgroundColor).toEqual(Color.from("#00ff00")); // `.picked`, restyled
    // Then on its schedule again, from the input's update.
    shop.title = "Shop";
    expect(frames(6, v, "Shop (7 left)")).toEqual([false, false, false, false, false, true]);
  });

  it("updates at once when its canvas is resized", async () => {
    const { v, shop } = await hud(10);
    pointer = await UIPointer.create(World.require());
    pointer.leave(); // off every element: the resize moves nothing under it (that would be input)
    engine.step(DT);
    engine.step(DT);
    shop.title = "Store";
    engine.step(DT);
    expect(title(v)).toBe("Shop (10 left)");
    pointer.core.sync(World.require(), 1920, 1080); // the same aspect: a new scale, the same UI size
    engine.step(DT);
    expect(title(v)).toBe("Store (10 left)");
  });

  it("updates in its first frame once enabled again", async () => {
    const { v } = await hud(10);
    engine.step(DT);
    engine.step(DT);
    v.enabled = false;
    v.enabled = true;
    await v.ready;
    const shop = v.props.shop as Shop;
    shop.title = "Again";
    engine.step(DT);
    expect(title(v)).toBe("Again (10 left)");
    shop.title = "Later";
    expect(frames(6, v, "Later (10 left)")).toEqual([false, false, false, false, false, true]);
  });
});
