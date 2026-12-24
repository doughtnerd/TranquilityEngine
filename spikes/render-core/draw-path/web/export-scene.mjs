// node export-scene.mjs <N> <out.bin>: the scene for the native exe. Blobs, each u32 length + bytes:
// wgsl, [w,h], [nmesh], per mesh (verts, idx), draws, uniforms, instance draws, instance data.
import { writeFileSync } from "node:fs";
import { W, H, wgsl, meshes, drawList, instanceList } from "./scene.js";
const n = Number(process.argv[2]);
const parts = [];
const blob = (b) => { const h = Buffer.alloc(4); h.writeUInt32LE(b.byteLength); parts.push(h, Buffer.from(b.buffer ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : b)); };
blob(Buffer.from(wgsl())); blob(new Uint32Array([W, H]));
const ms = meshes(); blob(new Uint32Array([ms.length]));
for (const m of ms) { blob(m.verts); blob(m.idx); }
const d = drawList(n); blob(d.draws); blob(d.uniforms);
const inst = instanceList(); blob(inst.draws); blob(inst.data);
writeFileSync(process.argv[3], Buffer.concat(parts));
