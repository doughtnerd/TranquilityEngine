// Layout revision 8's material columns (task C16), through what a renderer calls: `MeshWriter.writeMaterialSurface`
// writes a material's surface whole into its row of table 5, in the table's log, and the core's memory holds every
// value in the column the layout names. Against the built module, as `CoreHost.test.ts` tests the other writes.
import { afterEach, describe, expect, it } from "vitest";
import { MATERIAL, MATERIAL_SAMPLER, MATERIAL_SAMPLER_BITS, MATERIAL_TEXTURE_NORMAL, SURFACE_FLAGS } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK, type MaterialSurface } from "./MeshWriter";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

const row = (handle: number): number => handle & HANDLE_INDEX_MASK;

describe("a material's surface (layout revision 8)", () => {
  it("is written whole into the material's row, in the table's log, and read back from the core's memory", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    host.beginFrame(capacities({ materials: 2 }), settings(1));
    const [a, b] = [...host.allocRun(MATERIAL.id, 2)];
    const nearestNormal = MATERIAL_SAMPLER.NEAREST << (MATERIAL_TEXTURE_NORMAL * MATERIAL_SAMPLER_BITS);
    // one object, filled again for the second material, as a writer keeps it
    const surface: MaterialSurface = {
      baseColor: [0.5, 0.25, 1, 0.75],
      metallic: 0.875,
      roughness: 0.375,
      normalScale: 1.5,
      emissive: [2, 1, 0.5],
      baseColorTexture: 11,
      normalTexture: 12,
      metalRoughTexture: 13,
      emissiveTexture: 14,
      uvTransform: [2, 2, 0.5, 0.25],
      sampler: MATERIAL_SAMPLER.CLAMP_U | nearestNormal,
      surfaceFlags: SURFACE_FLAGS.CORE_COMPOSES | SURFACE_FLAGS.VERTEX_COLOR,
      geometryFlags: 3,
      reactive: 0.625,
      f0Factor: 0.7,
    };
    host.meshes.writeMaterialSurface(a!, surface);
    surface.metallic = 0;
    surface.baseColorTexture = 0;
    surface.surfaceFlags = 0;
    delete surface.f0Factor;
    host.meshes.writeMaterialSurface(b!, surface);
    expect(host.memory.log(MATERIAL.id)[0]).toBe(2);

    const m = host.memory.views(MATERIAL);
    const r = row(a!);
    expect([...m.baseColor.subarray(r * 4, r * 4 + 4)]).toEqual([0.5, 0.25, 1, 0.75]);
    expect([m.metallic[r], m.roughness[r], m.normalScale[r], m.reactive[r]]).toEqual([0.875, 0.375, 1.5, 0.625]);
    expect(m.f0Factor[r]).toBeCloseTo(0.7, 6);
    expect([...m.emissive.subarray(r * 4, r * 4 + 4)]).toEqual([2, 1, 0.5, 0]);
    expect([m.baseColorTexture[r], m.normalTexture[r], m.metalRoughTexture[r], m.emissiveTexture[r]]).toEqual([11, 12, 13, 14]);
    expect([...m.uvTransform.subarray(r * 4, r * 4 + 4)]).toEqual([2, 2, 0.5, 0.25]);
    expect([m.sampler[r], m.surfaceFlags[r], m.geometryFlags[r]]).toEqual([MATERIAL_SAMPLER.CLAMP_U | nearestNormal, SURFACE_FLAGS.CORE_COMPOSES | SURFACE_FLAGS.VERTEX_COLOR, 3]);
    const s = row(b!);
    expect([m.metallic[s], m.baseColorTexture[s], m.surfaceFlags[s], m.normalTexture[s]]).toEqual([0, 0, 0, 12]);
    // a surface that names no F0 factor has Babylon's default, 1
    expect(m.f0Factor[s]).toBe(1);

    host.plan();
    expect(host.diagnostics().rowsLive[MATERIAL.id]).toBe(2);
  });

  it("carries the UV rotation (layout revision 9), 0 when the surface names none", async () => {
    const host = await CoreHost.create([]);
    made.push(host);
    host.beginFrame(capacities({ materials: 2 }), settings(1));
    const [a, b] = [...host.allocRun(MATERIAL.id, 2)];
    const surface: MaterialSurface = {
      baseColor: [1, 1, 1, 1],
      metallic: 0,
      roughness: 1,
      normalScale: 1,
      emissive: [0, 0, 0],
      baseColorTexture: 0,
      normalTexture: 0,
      metalRoughTexture: 0,
      emissiveTexture: 0,
      uvTransform: [1, 1, 0, 0],
      sampler: 0,
      surfaceFlags: 0,
      geometryFlags: 0,
      reactive: 0,
      uvRotation: Math.PI / 4,
    };
    host.meshes.writeMaterialSurface(a!, surface);
    delete surface.uvRotation;
    host.meshes.writeMaterialSurface(b!, surface);
    const m = host.memory.views(MATERIAL);
    expect(m.uvRotation[row(a!)]).toBeCloseTo(Math.PI / 4, 6);
    expect(m.uvRotation[row(b!)]).toBe(0);
    // the column is the table's last, after the F0 factor
    expect(MATERIAL.column.uvRotation).toBe(MATERIAL.column.f0Factor + 1);
  });
});
