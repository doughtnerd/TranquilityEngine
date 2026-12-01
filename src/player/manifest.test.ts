// ADR 0631: the player's game.json read gives a readable refusal naming the file, which the player screen shows.
import { describe, expect, it } from "vitest";
import { readManifest } from "./manifest";

describe("readManifest", () => {
  it("reads a manifest of the player's format", () => {
    expect(readManifest(JSON.stringify({ format: 1, name: "Flappy" })).name).toBe("Flappy");
  });

  it("names game.json when the file isn't valid JSON, and says what to do", () => {
    expect(() => readManifest('{"format": 1,')).toThrow(/^game\.json isn't valid JSON \(.+\)\. Export the game again\.$/);
  });

  it("says when the server sent a web page instead of the file", () => {
    expect(() => readManifest("<!doctype html><title>404</title>")).toThrow(/^game\.json came back as a web page/);
  });

  it("refuses JSON that isn't a manifest object, and another format", () => {
    expect(() => readManifest("null")).toThrow(/^game\.json doesn't hold a game manifest/);
    expect(() => readManifest("[1]")).toThrow(/^game\.json doesn't hold a game manifest/);
    expect(() => readManifest('{"format": 2}')).toThrow("This player reads game.json format 1, but the game is format 2. Export it again.");
  });
});
