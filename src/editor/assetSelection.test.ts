import { beforeEach, describe, expect, it } from "vitest";
import { canGoBack, canGoForward, folderPath, goBack, goForward, moveCursor, openFolder, resetAssetBrowser, selectedAssets } from "./assetSelection";
import { selectAssets } from "./inspectorTarget";

const items = ["a/", "b/", "x.png", "y.png", "z.png"];

// Clicks (one rule for every list with a Shift anchor) are selectMode.test.ts's.
describe("selecting", () => {
  it("moves the cursor by arrow keys in a grid", () => {
    expect(moveCursor(items, null, "ArrowDown", 2)).toBe("a/");
    expect(moveCursor(items, "a/", "ArrowRight", 2)).toBe("b/");
    expect(moveCursor(items, "a/", "ArrowDown", 2)).toBe("x.png");
    expect(moveCursor(items, "y.png", "ArrowDown", 2)).toBe("y.png"); // no row below that column
    expect(moveCursor(items, "x.png", "ArrowUp", 2)).toBe("a/");
    expect(moveCursor(items, "x.png", "End", 2)).toBe("z.png");
    expect(moveCursor(items, "x.png", "Enter", 2)).toBeNull();
  });
});

describe("folders", () => {
  beforeEach(resetAssetBrowser);

  it("goes back and forward, and keeps the selection only where it was made", () => {
    openFolder("images");
    selectAssets(["images/a.png"]);
    openFolder("music");
    expect(selectedAssets.value).toEqual([]);
    expect(canGoBack()).toBe(true);
    goBack();
    expect(folderPath.value).toBe("images");
    expect(canGoForward()).toBe(true);
    goForward();
    expect(folderPath.value).toBe("music");
    openFolder("prefabs");
    expect(canGoForward()).toBe(false);
  });
});
