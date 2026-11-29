import { describe, expect, it } from "vitest";
import { componentShortName, componentTitle, sameComponent } from "./componentNames";

describe("component names", () => {
  it("titles a card without the built-in namespaces, and shortens any namespace in messages", () => {
    expect(componentTitle("engine.Camera")).toBe("Camera");
    expect(componentTitle("game.Bird")).toBe("Bird");
    expect(componentTitle("particles.ParticleSystem")).toBe("particles.ParticleSystem");
    expect(componentShortName("particles.ParticleSystem")).toBe("ParticleSystem");
    expect(componentShortName("Plain")).toBe("Plain");
  });

  it("tells components apart by type and index", () => {
    expect(sameComponent({ type: "game.A", index: 1 }, { type: "game.A", index: 1 })).toBe(true);
    expect(sameComponent({ type: "game.A", index: 0 }, { type: "game.A", index: 1 })).toBe(false);
  });
});
