// ADR 0695 (as amended 2026-12-07): lightmap UVs stored beside the model (`<model>.lightmapuv`), only for lightmapped
// models. Loading a model never generates them on its own; `storeLightmapUvs` (what the editor runs for a model a
// lightmapped renderer uses, and the bake for every model it bakes) generates and stores them, and the model loads again
// with them. A stored file marks the model as lightmapped, so the editor and the export generate its stale entries again;
// a game never generates; `keep` and `off` remove the file. Driven through `loadMeshes`, `storeLightmapUvs`,
// `bakeModelFile` and the file's codec.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../../scene/Assets";
import { LIGHTMAP_UV_SUFFIX } from "../../scene/importSettings";
import { loadMeshes, storeLightmapUvs } from "../../scene/models";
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

/** The editor's host: xatlas inline, with a store that keeps what it's handed and serves it, as the editor's project does. */
function editorHost() {
  const stored = new Map<string, Uint8Array | null>();
  const generate = vi.fn((s: Parameters<typeof lightmapUvsFor>[0]) => lightmapUvsFor(s));
  const host: LightmapUvHost = {
    generate,
    cache: memoryLightmapUvCache(),
    store: async (path, bytes) => {
      stored.set(path, bytes);
      if (bytes) Assets.addSource(Assets.fromObject({ [path]: dataUrl(bytes) }));
    },
  };
  return { host, generate, stored };
}

const warnings = () => (vi.mocked(console.warn).mock.calls ?? []).map((c) => c.join(" "));

describe("stored lightmap UVs", () => {
  afterEach(() => {
    setLightmapUvHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("aren't made when a model only loads, even in the editor (no lightmapped renderer asked)", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/plain.obj": BOX });
    const [mesh] = await loadMeshes("asset:models/plain.obj");
    expect(mesh.data.uvs2 ?? null).toBeNull();
    expect(editor.generate).not.toHaveBeenCalled();
    expect(editor.stored.size).toBe(0);
  });

  it("are stored for a lightmapped model, which loads again with them, and read by a game without generating", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/a.obj": BOX });
    await loadMeshes("asset:models/a.obj");
    expect(await storeLightmapUvs("asset:models/a.obj")).toBe(true);
    expect(editor.generate).toHaveBeenCalledTimes(1);
    const bytes = editor.stored.get(`models/a.obj${LIGHTMAP_UV_SUFFIX}`)!;
    expect(bytes).toBeInstanceOf(Uint8Array);
    const [inEditor] = await loadMeshes("asset:models/a.obj"); // the stored file is new, so the model loads again
    expect(inEditor.data.uvs2).toBeInstanceOf(Float32Array);
    expect(isLightmapLayout(inEditor.data.uvs2!, inEditor.data.indices, inEditor.data.positions, LIGHTMAP_UV_OPTIONS.keepPadding)).toBe(true);

    // Asking again with the file current: nothing generated, nothing stored.
    editor.stored.clear();
    expect(await storeLightmapUvs("asset:models/a.obj")).toBe(false);
    expect(editor.generate).toHaveBeenCalledTimes(1);
    expect(editor.stored.size).toBe(0);

    // A game: no host at all.
    setLightmapUvHost(null);
    use({ "models/a.obj": BOX, [`models/a.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    expect(await storeLightmapUvs("asset:models/a.obj")).toBe(false);
    const [inGame] = await loadMeshes("asset:models/a.obj");
    expect(Array.from(inGame.data.uvs2!)).toEqual(Array.from(inEditor.data.uvs2!));
    expect(Array.from(inGame.data.positions)).toEqual(Array.from(inEditor.data.positions));
    expect(Array.from(inGame.data.indices)).toEqual(Array.from(inEditor.data.indices));
  });

  it("are ignored when stale: a game keeps the mesh's own UVs and says so, the editor generates and stores again", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/b.obj": BOX });
    await storeLightmapUvs("models/b.obj");
    const forSmallBox = editor.stored.get(`models/b.obj${LIGHTMAP_UV_SUFFIX}`)!;

    // The model changed (a bigger box) but its stored file didn't.
    setLightmapUvHost(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/stale.obj": BIG_BOX, [`models/stale.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(forSmallBox) });
    const [inGame] = await loadMeshes("asset:models/stale.obj");
    expect(inGame.data.uvs2 ?? null).toBeNull();
    expect(warnings().some((w) => w.includes(`models/stale.obj${LIGHTMAP_UV_SUFFIX} is out of date for Crate`))).toBe(true);

    // The editor: the file marks the model as lightmapped, so loading it brings the file up to date.
    setLightmapUvHost(editor.host);
    editor.stored.clear();
    use({ "models/stale2.obj": BIG_BOX, [`models/stale2.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(forSmallBox) });
    const [inEditor] = await loadMeshes("asset:models/stale2.obj");
    expect(inEditor.data.uvs2).toBeInstanceOf(Float32Array);
    expect(editor.generate).toHaveBeenCalledTimes(2);
    expect(editor.stored.get(`models/stale2.obj${LIGHTMAP_UV_SUFFIX}`)).not.toEqual(forSmallBox);
  });

  it("say nothing in a game when a model has none (it isn't lightmapped)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/never.obj": BOX });
    const [mesh] = await loadMeshes("asset:models/never.obj");
    expect(mesh.data.uvs2 ?? null).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("are what the export bakes; it generates only for a lightmapped model whose file is stale, with a warning", async () => {
    const editor = editorHost();
    setLightmapUvHost(editor.host);
    use({ "models/c.obj": BOX });
    await storeLightmapUvs("models/c.obj");
    const [inEditor] = await loadMeshes("asset:models/c.obj");
    const bytes = editor.stored.get(`models/c.obj${LIGHTMAP_UV_SUFFIX}`)!;
    setLightmapUvHost(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    use({ "models/c.obj": BOX, [`models/c.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    const baked = await bakeModelFile("models/c.obj");
    const [mesh] = decodeBakedModel(baked.bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes;
    expect(Array.from(mesh.data.uvs2!)).toEqual(Array.from(inEditor.data.uvs2!));

    // Not lightmapped (no file): baked as it is, nothing generated.
    use({ "models/unstored.obj": BOX });
    const plain = await bakeModelFile("models/unstored.obj");
    expect(decodeBakedModel(plain.bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes[0]!.data.uvs2).toBeNull();
    expect(warnings().filter((w) => w.includes("the build generates them"))).toEqual([]);

    // Lightmapped, but the model changed since: generated again, with a warning.
    use({ "models/changed.obj": BIG_BOX, [`models/changed.obj${LIGHTMAP_UV_SUFFIX}`]: dataUrl(bytes) });
    const regenerated = await bakeModelFile("models/changed.obj");
    expect(decodeBakedModel(regenerated.bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes[0]!.data.uvs2).toBeInstanceOf(Float32Array);
    expect(warnings().filter((w) => w.includes("models/changed.obj: its stored lightmap UVs are out of date, so the build generates them again"))).toHaveLength(1);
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
