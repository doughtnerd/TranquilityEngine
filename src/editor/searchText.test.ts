import { describe, expect, it } from "vitest";
import { foldForSearch, matchesSearch, searchWords } from "./searchText";

describe("search text (ADR 0620)", () => {
  it("folds case and accents, both ways", () => {
    expect(foldForSearch("Écho Réseau")).toBe("echo reseau");
    expect(matchesSearch(searchWords("echo"), "Écho")).toBe(true);
    expect(matchesSearch(searchWords("ÉCHO"), "echo")).toBe(true);
    expect(matchesSearch(searchWords("Naïve"), "game.NaiveBayes")).toBe(true);
  });

  it("needs every word, each in any field; a blank query has no words and matches everything", () => {
    expect(searchWords("  Sprite   rend ")).toEqual(["sprite", "rend"]);
    expect(matchesSearch(searchWords("sprite engine"), "Sprite Renderer", "engine.SpriteRenderer")).toBe(true);
    expect(matchesSearch(searchWords("sprite light"), "Sprite Renderer", "engine.SpriteRenderer")).toBe(false);
    expect(searchWords("   ")).toEqual([]);
    expect(matchesSearch([], "anything")).toBe(true);
  });
});
