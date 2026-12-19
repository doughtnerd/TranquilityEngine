import { describe, expect, it } from "vitest";
import { decodeCrowdClips } from "../../../engine/models/crowd/clipsFile";
import { decodeImpostor } from "../../../engine/models/crowd/impostor";
import { decodeVat } from "../../../engine/models/crowd/vat";
import { addArchetype } from "./crowdSetEdits";
import { emptyCrowdSet } from "../runtime/format";
import { bakeCrowd, mergeSkinnedParts, type CrowdBakeModel } from "./bakeCrowd";

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const rest = { position: [0, 0, 0] as const, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const };
// A 1 m quad standing on one bone that walks 2 m in 1 s.
const quad = mergeSkinnedParts([
  {
    positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]),
    normals: null,
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    joints: new Uint16Array(16),
    weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    influences: 4,
  },
])!;
const model: CrowdBakeModel = {
  skeleton: { bones: [{ name: "Hips", parent: -1, rest }], inverseBinds: new Float32Array(I), roles: ["Hips"] },
  clips: [
    { name: "Walk", source: { duration: 1, tracks: [{ kind: "bone", bone: "Hips", translation: [[0, 0, 0, 0], [1, 0, 0, 2]], rotation: [], scale: [] } as never] } },
    { name: "Idle", source: { duration: 2, tracks: [] } },
  ],
  mesh: quad,
};

describe("Bake crowd", () => {
  it("bakes each model once, writes its three files and measures the clips back into the set", async () => {
    let set = addArchetype(emptyCrowdSet(), "asset:people/a.glb");
    set = { ...set, archetypes: [{ ...set.archetypes[0]!, clips: [{ name: "idle", clip: "people/a.glb#Anim/Idle", speed: 0 }, { name: "walk", clip: "people/a.glb#Anim/Walk", speed: 1 }] }] };
    set = { ...set, archetypes: [...set.archetypes, set.archetypes[0]!, { ...set.archetypes[0]!, model: "asset:people/b.glb" }] };
    const written = new Map<string, Uint8Array>();
    const loads: string[] = [];
    const progress: string[] = [];
    const result = await bakeCrowd(set, {
      loadModel: async (ref) => (loads.push(ref), ref.includes("b.glb") ? { skeleton: null, clips: [], mesh: null } : model),
      loadClip: async () => null,
      writeBinary: async (path, bytes) => void written.set(path, bytes),
      progress: (done, total) => progress.push(`${done}/${total}`),
    });
    expect(loads).toEqual(["asset:people/a.glb", "asset:people/b.glb"]);
    expect(progress).toEqual(["1/2", "2/2"]);
    expect([...written.keys()]).toEqual(["people/a.glb.crowdclips", "people/a.glb.crowdvat", "people/a.glb.crowdimpostor"]);
    expect(result.problems).toEqual(["asset:people/b.glb: not a skinned model; skipped"]);
    expect(result.set.archetypes[0]!.clips).toEqual([
      { name: "idle", clip: "people/a.glb#Anim/Idle", speed: 0, duration: 2 },
      { name: "walk", clip: "people/a.glb#Anim/Walk", speed: 2, duration: 1 },
    ]);
    expect(result.set.archetypes[2]!.clips[1]!.duration).toBeUndefined();
    const clips = decodeCrowdClips(written.get("people/a.glb.crowdclips")!)!;
    expect(clips.palettes.clips.map((c) => c.name)).toEqual(["people/a.glb#Anim/Idle", "people/a.glb#Anim/Walk"]);
    expect(Array.from(clips.reduced!.kept)).toEqual([0]);
    expect(decodeVat(written.get("people/a.glb.crowdvat")!)!.vertices).toBe(4);
    expect(decodeImpostor(written.get("people/a.glb.crowdimpostor")!)!.clips.length).toBe(2);
  });

  it("reports clips the model doesn't have and bakes the rest", async () => {
    let set = addArchetype(emptyCrowdSet(), "a.glb");
    set = { ...set, archetypes: [{ ...set.archetypes[0]!, clips: [{ name: "walk", clip: "a.glb#Anim/Walk", speed: 1 }, { name: "run", clip: "a.glb#Anim/Run", speed: 3 }] }] };
    const result = await bakeCrowd(set, { loadModel: async () => model, loadClip: async () => null, writeBinary: async () => {} });
    expect(result.problems).toEqual(['a.glb: crowd bake: the model has no clip "a.glb#Anim/Run"']);
    expect(result.files.length).toBe(3);
  });

  it("bakes authored clip assets over the model's skeleton", async () => {
    let set = addArchetype(emptyCrowdSet(), "a.glb");
    const jog = "asset:clips/jog.anim.json";
    set = { ...set, archetypes: [{ ...set.archetypes[0]!, clips: [{ name: "walk", clip: "a.glb#Anim/Walk", speed: 1 }, { name: "jog", clip: jog, speed: 1 }] }] };
    const asked: string[] = [];
    const written = new Map<string, Uint8Array>();
    const result = await bakeCrowd(set, {
      loadModel: async () => model,
      loadClip: async (ref) => (asked.push(ref), ref === jog ? { name: "clips/jog.anim.json", source: { duration: 0.5, tracks: [{ kind: "bone", bone: "Hips", translation: [[0, 0, 0, 0], [0.5, 0, 0, 1.5]], rotation: [], scale: [] } as never] } } : null),
      writeBinary: async (path, bytes) => void written.set(path, bytes),
    });
    expect(asked).toEqual([jog]); // the model's own clip isn't asked for
    expect(result.problems).toEqual([]);
    expect(result.set.archetypes[0]!.clips[1]).toEqual({ name: "jog", clip: jog, speed: 3, duration: 0.5 });
    expect(decodeCrowdClips(written.get("a.glb.crowdclips")!)!.palettes.clips.map((c) => c.name)).toEqual(["a.glb#Anim/Walk", jog]);
  });

  it("merges skinned parts, giving normals and colours to parts without", () => {
    const m = mergeSkinnedParts([
      { positions: new Float32Array(3), normals: null, colors: new Float32Array([1, 0, 0, 1]), indices: new Uint32Array([0, 0, 0]), joints: new Uint16Array(4), weights: new Float32Array([1, 0, 0, 0]), influences: 4 },
      { positions: new Float32Array(3), normals: new Float32Array([1, 0, 0]), indices: new Uint32Array([0, 0, 0]), joints: new Uint16Array(4), weights: new Float32Array([1, 0, 0, 0]), influences: 4 },
      { positions: new Float32Array(3), normals: null, indices: new Uint32Array([0, 0, 0]), joints: new Uint16Array(8), weights: new Float32Array(8), influences: 8 },
    ])!;
    expect(Array.from(m.indices)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(Array.from(m.normals!)).toEqual([0, 1, 0, 1, 0, 0]);
    expect(Array.from(m.colors!)).toEqual([1, 0, 0, 1, 1, 1, 1, 1]);
  });
});
