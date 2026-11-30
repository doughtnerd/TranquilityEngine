/**
 * An imported skeleton as a `myco.skel@1` file (ADR 0370, 0371), the layout `native/anim/crates/anim-format/src/
 * skeleton.rs` documents and its writer produces: the shared container and string table (`../binaryWriter.ts`), then `STRINGS` (the bone names, then the skeleton's name), `INFO` and `BONES`. Roles,
 * joint ranges and mirror maps are the compile's (T19) to add; the import writes this file to ask the core for a bone
 * map (`guess_bone_map`), which reads names, parents and the rest pose.
 *
 * Pure. Internal: not public API.
 */
import { encodeStringTable, writeContainer } from "../binaryWriter";
import type { ImportedSkeleton } from "./skeleton";

const MAGIC = "MYCOSKEL";
const VERSION = 1;
const NONE = 0xffffffff;
const NO_PARENT = 0xffff;
const SECTION = { STRINGS: 1, INFO: 2, BONES: 3 } as const;

/** @internal The skeleton as `myco.skel@1` bytes, named `name` (or nameless). */
export function encodeSkeleton(skeleton: ImportedSkeleton, name = ""): Uint8Array {
  const bones = skeleton.bones;
  const strings = [...bones.map((b) => b.name), ...(name ? [name] : [])];
  const info = new Uint8Array(16);
  const iv = new DataView(info.buffer);
  iv.setUint32(0, name ? bones.length : NONE, true);
  iv.setUint32(4, NONE, true);
  iv.setUint32(8, 0, true); // mirror axis x
  iv.setUint32(12, bones.length, true);
  const records = new Uint8Array(bones.length * 96);
  const bv = new DataView(records.buffer);
  bones.forEach((b, i) => {
    const at = i * 96;
    bv.setUint32(at, i, true);
    bv.setUint16(at + 4, b.parent < 0 ? NO_PARENT : b.parent, true);
    bv.setUint16(at + 6, 0, true);
    const f = [...b.rest.position, ...b.rest.rotation, ...b.rest.scale, ...skeleton.inverseBinds.subarray(i * 12, i * 12 + 12)];
    f.forEach((v, k) => bv.setFloat32(at + 8 + k * 4, v, true));
  });
  return writeContainer(MAGIC, VERSION, 0, [
    { kind: SECTION.STRINGS, count: strings.length, data: encodeStringTable(strings) },
    { kind: SECTION.INFO, count: 1, data: info },
    { kind: SECTION.BONES, count: bones.length, data: records },
  ]);
}
