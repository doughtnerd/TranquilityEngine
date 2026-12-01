// Listing the samples served beside the editor (ADR 0031): none ship, a list, or a listing that failed and says why.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findSample, listSamples, listSamplesForScreen } from "./samples";

const respond = (status: number, body: unknown = null) => vi.fn(async () => new Response(body === null ? null : JSON.stringify(body), { status }));
const FLAPPY = { id: "flappy", name: "Flappy", files: [] };

beforeEach(() => vi.stubGlobal("document", { baseURI: "http://localhost/editor.html" }));
afterEach(() => vi.unstubAllGlobals());

describe("listing the samples", () => {
  it("lists them, or none when the editor serves no list", async () => {
    vi.stubGlobal("fetch", respond(200, { samples: [FLAPPY] }));
    expect(await listSamples()).toEqual([FLAPPY]);
    vi.stubGlobal("fetch", respond(404));
    expect(await listSamples()).toEqual([]);
  });

  it("a listing that fails says why, rather than that none ship", async () => {
    vi.stubGlobal("fetch", respond(500));
    await expect(listSamples()).rejects.toThrow("Couldn't read http://localhost/samples/index.json: HTTP 500");
    expect(await listSamplesForScreen()).toEqual({ failed: "Couldn't read http://localhost/samples/index.json: HTTP 500" });
    vi.stubGlobal("fetch", respond(200, { other: 1 }));
    expect(await listSamplesForScreen()).toEqual({ failed: "http://localhost/samples/index.json has no list of samples" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await listSamplesForScreen()).toEqual({ failed: "Failed to fetch" });
    await expect(findSample("flappy")).rejects.toThrow("Failed to fetch");
  });
});
