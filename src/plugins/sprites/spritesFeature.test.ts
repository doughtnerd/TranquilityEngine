// ADR 0827 stage (a), task A6: the Sprites plugin's render feature asks its host for the `sprites` built-in drawer and
// declares it in its registration, so the feature set loads the drawer before building the feature. (Through the Babylon
// backend: `render/babylon/spritesFeature.test.ts`.)
import { describe, expect, it } from "vitest";
import { Assets, Engine } from "../../myco";
import { isRenderFeatureFactory, type RenderFeature, type RenderHost } from "../../engine/render/feature";
import { _registeredRenderFeatures } from "../../engine/render/renderFeatures";

describe("the Sprites render feature (ADR 0827 A6)", () => {
  it("declares the `sprites` drawer and makes it, with no options, from the host", async () => {
    Assets.clearSources();
    await Engine.create({ headless: true });
    const registration = _registeredRenderFeatures().find((r) => r.spec.name === "sprites")!;
    expect(registration.builtins).toEqual(["sprites"]);
    const factory = await registration.load();
    expect(isRenderFeatureFactory(factory)).toBe(true);
    const drawer = { sync: () => undefined, dispose: () => undefined } satisfies RenderFeature;
    const asked: [string, unknown][] = [];
    const host = { makeBuiltin: (key: string, options: unknown) => (asked.push([key, options]), drawer) } as unknown as RenderHost;
    expect((factory as (h: RenderHost) => RenderFeature)(host)).toBe(drawer);
    expect(asked).toEqual([["sprites", {}]]);
  });
});
