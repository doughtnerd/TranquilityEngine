// Writes the 23 WGSL files of the boot spike's "Tint against naga" check (spikes/render-core/boot/README.md section 6)
// into vectors/spike/, exactly as the spike wrote them (spikes/render-core/boot/native.mjs, `runNative`): the 20
// generated 1,518-line variants (`genWgsl(100003 + i)`), the scene shader, and the two deliberately broken files.
// render-shader's tests compose them, check them and build a shader pack from them (task C5).
//
// The folder is named `vectors` so the render module's source hash skips it (native/render/build.mjs, SKIPPED_DIRS):
// this text is test data, not something the module is built from.
//
// Run from the repository root: node native/render/testdata/shaders/write-spike.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { genWgsl } from "../../../../spikes/render-core/boot/web/shaders.js";
import { WGSL as SCENE } from "../../../../spikes/render-core/boot/web/jsscene.js";

const out = join(dirname(fileURLToPath(import.meta.url)), "vectors", "spike");
mkdirSync(out, { recursive: true });
// The spike's own count (P.wgslCount) and seed (1 * 100003 + i).
for (let i = 0; i < 20; i++) writeFileSync(join(out, `variant-${i}.wgsl`), genWgsl(1 * 100003 + i));
writeFileSync(join(out, "scene.wgsl"), SCENE);
writeFileSync(join(out, "bad-syntax.wgsl"), "fn main( { }");
writeFileSync(join(out, "bad-type.wgsl"), "@fragment fn fs() -> @location(0) vec4<f32> { return 1.0; }");
console.log(`wrote 23 files to ${out}`);
