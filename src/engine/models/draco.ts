// Draco-compressed glTF primitives (`KHR_draco_mesh_compression`, ADR 0088): what three's GLTFLoader asks of a
// DRACOLoader, done in-thread with Google's pure-JavaScript decoder (`vendor/draco_decoder.js`, loaded only for a Draco
// file), so it also works headless where workers and wasm paths don't. Internal.
import type { BufferGeometry } from "three";
import { lib } from "./three";

type DracoModule = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let draco: Promise<DracoModule> | null = null;

/** Google's Draco decoder (pure JavaScript, no wasm file to serve), loaded once, on the first Draco file. */
function dracoModule(): Promise<DracoModule> {
  if (draco) return draco;
  const loading = (async () => {
    const factory = (await import("./vendor/draco_decoder.js")).default as unknown as (config: object) => unknown;
    // The module is promise-like itself, so it's resolved wrapped.
    const wrapped = await new Promise<{ m: DracoModule }>((resolve) => {
      factory({ onModuleLoaded: (m: DracoModule) => resolve({ m }) });
    });
    return wrapped.m;
  })();
  draco = loading;
  loading.catch(() => {
    if (draco === loading) draco = null;
  });
  return loading;
}

const TYPED: Record<string, { array: new (n: number) => ArrayLike<number> & { buffer: ArrayBufferLike }; draco: string }> = {
  Float32Array: { array: Float32Array, draco: "DT_FLOAT32" },
  Int8Array: { array: Int8Array, draco: "DT_INT8" },
  Int16Array: { array: Int16Array, draco: "DT_INT16" },
  Int32Array: { array: Int32Array, draco: "DT_INT32" },
  Uint8Array: { array: Uint8Array, draco: "DT_UINT8" },
  Uint16Array: { array: Uint16Array, draco: "DT_UINT16" },
  Uint32Array: { array: Uint32Array, draco: "DT_UINT32" },
};

/** What GLTFLoader asks of a DRACOLoader, done in-thread. */
export function dracoDecoder() {
  return {
    preload() {
      return this;
    },
    decodeDracoFile(buffer: ArrayBuffer, done: (g: BufferGeometry) => void, attributeIds: Record<string, number>, attributeTypes: Record<string, string>, _colorSpace: unknown, fail: (e: unknown) => void) {
      dracoModule()
        .then((d) => done(decodeDraco(d, new Int8Array(buffer), attributeIds, attributeTypes)))
        .catch(fail);
    },
  };
}

function decodeDraco(d: DracoModule, array: Int8Array, attributeIds: Record<string, number>, attributeTypes: Record<string, string>): BufferGeometry {
  const decoder = new d.Decoder();
  const mesh = new d.Mesh();
  try {
    if (decoder.GetEncodedGeometryType(array) !== d.TRIANGULAR_MESH) throw new Error("a Draco primitive isn't a triangle mesh");
    const status = decoder.DecodeArrayToMesh(array, array.byteLength, mesh);
    if (!status.ok() || mesh.ptr === 0) throw new Error(`Draco decoding failed: ${status.error_msg()}`);
    const { BufferAttribute, BufferGeometry } = lib();
    const geometry = new BufferGeometry();
    const count = mesh.num_points();
    for (const [name, id] of Object.entries(attributeIds)) {
      const type = TYPED[attributeTypes[name]] ?? TYPED.Float32Array;
      const attribute = decoder.GetAttributeByUniqueId(mesh, id);
      const size = attribute.num_components();
      const n = count * size;
      const bytes = n * (type.array as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT;
      const ptr = d._malloc(bytes);
      decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, d[type.draco], bytes, ptr);
      const view = new (type.array as unknown as new (b: ArrayBufferLike, o: number, n: number) => ArrayLike<number> & { slice(): ArrayLike<number> })(d.HEAPF32.buffer, ptr, n);
      geometry.setAttribute(name, new BufferAttribute(view.slice() as unknown as Float32Array, size));
      d._free(ptr);
    }
    const faces = mesh.num_faces();
    const ptr = d._malloc(faces * 12);
    decoder.GetTrianglesUInt32Array(mesh, faces * 12, ptr);
    geometry.setIndex(new BufferAttribute(new Uint32Array(d.HEAPF32.buffer, ptr, faces * 3).slice(), 1));
    d._free(ptr);
    return geometry;
  } finally {
    d.destroy(mesh);
    d.destroy(decoder);
  }
}
