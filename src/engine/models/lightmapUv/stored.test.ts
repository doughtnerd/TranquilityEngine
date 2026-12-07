// ADR 0695: lightmap UVs stored beside the model (`<model>.lightmapuv`). The editor's import writes them through its
// host's `store`; a game reads them without generating; the export reads them and generates only where they're missing
// or stale; `keep` and `off` remove them. Driven through `loadMeshes`, `bakeModelFile` and the file's codec.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../../scene/Assets";
import { LIGHTMAP_UV_SUFFIX } from "../../scene/importSettings";
import { loadMeshes } from "../../scene/models";
import { defaultImportSettings } from "../../scene/importSettings";
import { decodeBakedModel } from "../bakedModel";
import { bakeModelFile } from "../parse";
import { memoryLightmapUvCache, setLightmapUvHost, type LightmapUvHost } from "./cache";
import { isLightmapLayout, lightmapUvsFor } from "./generate";
import { LIGHTMAP_UV_OPTIONS } from "./layout";
import { decodeStoredLightmapUvs, encodeStoredLightmapUvs } from "./stored";

/** A box as an OBJ whose texture UVs overlap on every face, with no second set (so `auto` generates one). */
function boxObj(size: number): string {
  const lines = ["o Crate"];
  for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) lines.push(`v ${x * size} ${y * size} ${z * size}`);
  lines.push("vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1");
  for (const f of [[1, 2, 3, 4], [6, 5, 8, 7], [5, 1, 4, 8], [2, 6, 7, 3], [4, 3, 7, 8], [5, 6, 2, 1]]) lines.push(`f ${f.map((v, i) => `${v}/${i + 1}`).join(" ")}`);
  return `${lines.join("\n")}\n`;
}
const dataUrl = (bytes: Uint8Array | string) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
const BOX = dataUrl(boxObj(1));
const BIG_BOX = dataUrl(boxObj(2));

function use(files: Record<string, unknown>): void {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

/** The editor's host: xatlas inline, with a store that keeps what it's handed. */
function editorHost() {
  const stored = new Map<string, Uint8Array | null>();
  const generate = vi.fn((s: Parameters<typeof lightmapUvsFor>[0]) => lightmapUvsFor(s));
  const host: LightmapUvHost = { generate, cache: memoryLightmapUvCache(), store: async (path, bytes) => void stored.set(path, bytes) };
  return { host, generate, stored };
}

const warnings = () => (vi.mocked(console.warn).mock.calls ?? []).map((c) => c.join(" "));

describe("stored lightmap UVs", () => {
  afterEach(() => {
    setLightmapUvHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("are written by the editor's import and read by a game, which then has the same layout without generating", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/a.obj": BOX });
    const [inEditor] = await loadMeshes("asset:models/a.obj");
    expect(editor.generate).toHaveBeenCalledTimes(1);
    const bytes = editor.stored.get(`models/a.obj${LIGHTMAP_UV_SUFFIX}`)!;
    expect(bytes).toBeInstanceOf(Uint8Array);

    // Loading again with the file there: nothing generated, nothing stored again.
    editor.stored.clear();
    use({ "models/a.obj": BOX, [`models/a.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    await loadMeshes("asset:models/a.obj");
    expect(editor.generate).toHaveBeenCalledTimes(1);
    expect(editor.stored.size).toBe(0);

    // A game: no host at all.
    setLightmapUvHost(null);
    use({ "models/a.obj": BOX, [`models/a.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    const [inGame] = await loadMeshes("asset:models/a.obj");
    expect(Array.from(inGame.data.uvs2!)).toEqual(Array.from(inEditor.data.uvs2!));
    expect(Array.from(inGame.data.positions)).toEqual(Array.from(inEditor.data.positions));
    expect(Array.from(inGame.data.indices)).toEqual(Array.from(inEditor.data.indices));
    expect(isLightmapLayout(inGame.data.uvs2!, inGame.data.indices, inGame.data.positions, LIGHTMAP_UV_OPTIONS.keepPadding)).toBe(true);
  });

  it("are ignored when stale: a game keeps the mesh's own UVs and says so, the editor generates and stores again", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/b.obj": BOX });
    await loadMeshes("asset:models/b.obj");
    const forSmallBox = editor.stored.get(`models/b.obj${LIGHTMAP_UV_SUFFIX}`)!;

    // The model changed (a bigger box) but its stored file didn't.
    setLightmapUvHost(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/stale.obj": BIG_BOX, [`models/stale.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(forSmallBox) });
    const [inGame] = await loadMeshes("asset:models/stale.obj");
    expect(inGame.data.uvs2 ?? null).toBeNull();
    expect(warnings().some((w) => w.includes(`models/stale.obj${LIGHTMAP_UV_SUFFIX} is out of date for Crate`))).toBe(true);

    setLightmapUvHost(editor.host);
    editor.stored.clear();
    use({ "models/stale2.obj": BIG_BOX, [`models/stale2.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(forSmallBox) });
    const [inEditor] = await loadMeshes("asset:models/stale2.obj");
    expect(inEditor.data.uvs2).toBeInstanceOf(Float32Array);
    expect(editor.generate).toHaveBeenCalledTimes(2);
    const fresh = editor.stored.get(`models/stale2.obj${LIGHTMAP_UV_SUFFIX}`)!;
    expect(fresh).not.toEqual(forSmallBox);
  });

  it("say nothing in a game when a model has none (never imported in a saved project)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/never.obj": BOX });
    const [mesh] = await loadMeshes("asset:models/never.obj");
    expect(mesh.data.uvs2 ?? null).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("are what the export bakes, generating only for a model without them, with a warning", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/c.obj": BOX });
    const [inEditor] = await loadMeshes("asset:models/c.obj");
    const bytes = editor.stored.get(`models/c.obj${LIGHTMAP_UV_SUFFIX}`)!;
    setLightmapUvHost(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    use({ "models/c.obj": BOX, [`models/c.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    const baked = await bakeModelFile("models/c.obj");
    const [mesh] = decodeBakedModel(baked.bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes;
    expect(Array.from(mesh.data.uvs2!)).toEqual(Array.from(inEditor.data.uvs2!));
    expect(warnings().filter((w) => w.includes("the build generates them"))).toEqual([]);

    use({ "models/unstored.obj": BOX });
    const generated = await bakeModelFile("models/unstored.obj");
    const [genMesh] = decodeBakedModel(generated.bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes;
    expect(Array.from(genMesh.data.uvs2!)).toEqual(Array.from(inEditor.data.uvs2!));
    expect(warnings().filter((w) => w.includes("models/unstored.obj: its lightmap UVs aren't stored"))).toHaveLength(1);
  }, 60_000);

  it("are removed by the editor when the model is set to keep or off", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/d.obj": BOX, "models/d.obj.meta.json": { format: "myco.import@1", lightmapUVs: "off" }, [`models/d.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(new Uint8Array(8)) });
    await loadMeshes("asset:models/d.obj");
    expect(editor.stored.has(`models/d.obj${LIGHTMAP_UV_SUFFIX}`)).toBe(true);
    expect(editor.stored.get(`models/d.obj${LIGHTMAP_UV_SUFFIX}`)).toBeNull();
    expect(editor.generate).not.toHaveBeenCalled();
  });

  it("round-trip every kind of result through the file, and reject other or cut-short bytes", async () => {
    const generated = { kind: "generated" as const, uvs: Float32Array.of(0, 0.5, 1, 0.25), source: Uint32Array.of(0, 2), indices: Uint32Array.of(0, 1, 1) };
    const bytes = await encodeStoredLightmapUvs([{ key: "a:1:3", result: generated }, { key: "b:4:6", result: { kind: "kept" } }, { key: "c:4:6", result: { kind: "inUse" } }]);
    const back = (await decodeStoredLightmapUvs(bytes))!;
    expect([...back.keys()]).toEqual(["a:1:3", "b:4:6", "c:4:6"]);
    expect(back.get("a:1:3")).toEqual(generated);
    expect(back.get("b:4:6")).toEqual({ kind: "kept" });
    expect(back.get("c:4:6")).toEqual({ kind: "inUse" });
    expect(await decodeStoredLightmapUvs(bytes.subarray(0, bytes.length - 4))).toBeNull();
    expect(await decodeStoredLightmapUvs(new Uint8Array(8))).toBeNull();
    expect(await decodeStoredLightmapUvs(new TextEncoder().encode("{}"))).toBeNull();
  });
});
