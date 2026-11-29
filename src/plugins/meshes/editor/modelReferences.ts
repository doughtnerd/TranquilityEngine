// The files a model names in its own format (ADR 0148), and rewriting them when files move (ADR 0314), contributed
// through the Meshes plugin's asset kinds as their `references`: an .obj's material libraries, an .mtl's texture
// maps and a .gltf's external buffers and images (ADR 0088). Each format finds its reference tokens in the text
// once; `read` resolves them against the file's folder, `rewrite` splices new relative paths into the same places,
// so the rest of the file (layout, comments, options) is kept byte for byte. A binary .glb or .fbx isn't read.
import type { AssetReferences, ReferenceMoves } from "../../../editor/sdk";
import { isTextureMapStatement, readTextureMap, wavefrontStatements } from "../../../engine/models/wavefront";
import { resolveRelative } from "../../../engine/core/projectPath";
import { isRelativeReference, relativePath } from "./relativePaths";

/** One reference in a file's text: where it is written, and the relative path it holds (decoded). */
interface Token {
  readonly start: number;
  readonly end: number;
  readonly ref: string;
}

/** A model format's references: where they are, and how a relative path is written in one's place. */
interface ReferenceFormat {
  tokens(text: string): Token[];
  write(ref: string): string;
}

/**
 * An .obj's material libraries (every file of every `mtllib`) and an .mtl's texture maps (`map_Kd`, `bump`…, the one
 * file after the statement's options), read as the Wavefront specifications define them (ADR 0394), the same reading
 * the model loader uses (`engine/models/wavefront.ts`). A file name is one word: the format has no quoting.
 */
const wavefront: ReferenceFormat = {
  tokens(text) {
    const out: Token[] = [];
    for (const s of wavefrontStatements(text)) {
      const files = s.keyword.text.toLowerCase() === "mtllib" ? s.args : isTextureMapStatement(s.keyword.text) ? [readTextureMap(s.args).file] : [];
      for (const f of files) if (f) out.push({ start: f.start, end: f.end, ref: f.text });
    }
    return out;
  },
  write: (ref) => ref,
};

/** A .gltf's `uri`s (buffers, images), URI-encoded in a JSON string; `data:` URIs aren't references. */
const gltf: ReferenceFormat = {
  tokens(text) {
    const out: Token[] = [];
    const uri = /"uri"\s*:\s*("(?:[^"\\]|\\.)*")/g;
    for (let m = uri.exec(text); m; m = uri.exec(text)) {
      let value: string;
      try {
        value = JSON.parse(m[1]) as string;
      } catch {
        continue;
      }
      let ref = value;
      try {
        ref = decodeURIComponent(value);
      } catch {
        // kept as written
      }
      const start = m.index + m[0].length - m[1].length;
      out.push({ start, end: start + m[1].length, ref });
    }
    return out;
  },
  write: (ref) => JSON.stringify(ref.split("/").map(encodeURIComponent).join("/")),
};

const formatOf = (path: string): ReferenceFormat | null => {
  const lower = path.toLowerCase();
  return lower.endsWith(".gltf") ? gltf : lower.endsWith(".obj") || lower.endsWith(".mtl") ? wavefront : null;
};

/** The project path a relative reference in the file at `path` names, the loader's way (ADR 0466); null for none (one above the project folder). */
const projectReference = (path: string, ref: string): string | null => (isRelativeReference(ref) ? resolveRelative(path, ref) : null);

function read(path: string, text: string): string[] {
  const format = formatOf(path);
  if (!format) return [];
  return format.tokens(text).flatMap((t) => projectReference(path, t.ref) ?? []);
}

function rewrite(path: string, text: string, moves: ReferenceMoves): string | null {
  const format = formatOf(path);
  if (!format) return null;
  let out = "";
  let at = 0;
  let changed = false;
  for (const token of format.tokens(text)) {
    const named = projectReference(moves.from, token.ref);
    if (named === null) continue; // not a project file: left as written
    const target = moves.to(named);
    if (projectReference(path, token.ref) === target) continue; // still names it from here
    out += text.slice(at, token.start) + format.write(relativePath(path, target));
    at = token.end;
    changed = true;
  }
  return changed ? out + text.slice(at) : null;
}

/** The `model` kind's references: Wavefront for .obj, glTF for .gltf (binary .glb and .fbx aren't read). */
export const modelReferences: AssetReferences = { extensions: [".obj", ".gltf"], read, rewrite };

/** The `mtl` kind's references: an .mtl's texture maps. */
export const materialLibraryReferences: AssetReferences = { read, rewrite };
