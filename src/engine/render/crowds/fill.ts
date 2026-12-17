/**
 * The crowd draws' vertex fill (ADR 0786 §4.5 step 3; T19): the WGSL a crowd bin's vertex stage reads its agent and its
 * skinned vertex from, renderer-neutral. The Babylon materials' crowd variant (`babylon/crowdVertexPull.ts`) puts it in
 * front of a material's own vertex stage through our Babylon patch (`MYCO_CROWD`), as 0781's cluster pull does.
 *
 * **What a vertex reads.** A bin is one `drawIndexedIndirect` of an ordinary indexed mesh (a crowd mesh keeps its index
 * and UV buffers), `instance_index` a slot of the bin's run of the visible list (`indirect-first-instance`), which gives
 * the agent row (`render/crowds/culling.ts`'s scatter). From the row:
 * - the agent's world matrix (render space): a rotation by its heading about +Y (yaw 0 faces +Z, as the simulation's
 *   `atan2(x, z)`), then its feet (`crowdWorldColumn`); an impostor card turns to the eye instead (`crowdCardYaw`);
 * - the vertex, by the carrier's mode (its header in `crowdVerts`, `CROWD_VERTS`):
 *   - **skinned** (tiers 1–2): `mycoSkin` (0370, `render/skinning/skinKernel.ts`: one skinning model) over the mesh's
 *     rest vertices and joints (`packSkinVertices`' rows) with the agent's palette, which the palette pass wrote at palette
 *     row = agent row (`palette.ts`, the host's `rowAgents` being the identity), in this frame's half;
 *   - **vertex-animated** (tier 3): the VAT's texels around the phase (`CROWD_FAR_RULES`' `crowdVatTexel`, `CROWD_RULES`'
 *     frames), positions then normals, as `models/crowd/vat.ts` bakes them; one clip, no blend (§4.4);
 *   - **impostor** (tier 4): a card corner from `vertex_index` (4 vertices), `halfWidth`, `bottom` and `top`, its UV the
 *     tile of the view and frame (`crowdImpostorDirection`, `crowdImpostorFrame`, `crowdImpostorTile`, `crowdImpostorRect`).
 * - the tint: the vertex colour's red channel picks the slot (`crowdTintSlot`) of the agent's variant; the colour input
 *   becomes that tint, which the material multiplies its albedo by (white without variants).
 *
 * **Motion vectors** (§4.5, T25): Babylon reads `previousWorld × position`. The fill folds the agent's last-frame row
 * (`crowdPrevious`, the same row last frame, moved into this frame's render space by the host) and last frame's palette
 * half into a per-vertex previous matrix: this frame's rotation with its translation moved by `before − now`
 * (`crowdPreviousTranslation`), so `previousWorld × position` is where the vertex was. A row with no history
 * (`crowdHasHistory`: past last frame's count, a reused slot, or hidden last frame) reads still.
 *
 * **Bindings** (`CROWD_FILL_BINDINGS`, read-only storage in the vertex stage, one group of their own): the agent rows,
 * last frame's rows, the visible list, the palettes (vec4 rows), the carrier's vertices (`crowdVerts`) and the frame's
 * table (`crowdTable`, `CROWD_TABLE`: eye, parity, counts, archetypes' tints and clip base, clips' VAT and impostor
 * entries, tint colours). Six of the eight WebGPU guarantees a stage.
 *
 * Renderer-neutral, no Babylon. Internal: not public API.
 *
 * References: Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2 (instanced skinning from palettes per instance); SideFX
 * Labs "Vertex Animation Textures"; Kavan et al., "Polypostors" (I3D 2008, animated impostor atlases).
 */
import { MYCO_SKIN } from "../skinning/skinKernel";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { CROWD_FAR_RULES } from "./impostor";
import { AGENT_FLAGS, crowdWgsl } from "./layout";
import { CROWD_RULES } from "./rules";

/** The fill's bindings in binding order: the WGSL name and type. */
export const CROWD_FILL_BINDINGS: readonly { readonly binding: number; readonly name: string; readonly type: string }[] = [
  { binding: 0, name: "crowdAgents", type: "array<CrowdAgent>" },
  { binding: 1, name: "crowdPrevious", type: "array<CrowdAgent>" },
  { binding: 2, name: "crowdVisible", type: "array<u32>" },
  { binding: 3, name: "crowdPalettes", type: "array<vec4f>" },
  { binding: 4, name: "crowdVerts", type: "array<vec4f>" },
  { binding: 5, name: "crowdTable", type: "array<vec4f>" },
];

/** A carrier's mode (`crowdVerts` row 0's x). */
export const CROWD_MODE = { SKINNED: 0, VAT: 1, IMPOSTOR: 2 } as const;

/**
 * A carrier's `crowdVerts` (vec4 rows):
 * - row 0: mode, influences (skinned: 4 or 8), vertices, 0;
 * - row 1: VAT: width, rows a frame, the carrier's first vertex in the VAT, texels a set (normals start that far after
 *   the positions); impostor: half width, bottom, top, 0;
 * - row 2: impostor: columns, rows, directions, frames;
 * - from row `DATA`: skinned, `packSkinVertices`' rows; VAT, its positions' texels then its normals'.
 */
export const CROWD_VERTS = { MODE: 0, FAR: 1, ATLAS: 2, DATA: 3 } as const;

/**
 * The frame's `crowdTable` (vec4 rows):
 * - row 0: the eye (render space), the palette half written this frame (0 or 1);
 * - row 1: palette rows a half (capacity), bones a row (stride), last frame's agent count, archetypes;
 * - from row `ARCHETYPES`, one per archetype: its first tint row, slots, variants, its first clip (`clipBase`);
 * - then, from row `ARCHETYPES + archetypes`, one per clip of the clip table: its VAT first frame and frames (0: none),
 *   its impostor clip (−1: none), 0;
 * - then the tints (linear RGB, 1), at the rows the archetypes name.
 */
export const CROWD_TABLE = { EYE: 0, COUNTS: 1, ARCHETYPES: 2 } as const;

/**
 * The fill's decisions, in KSL (tested as JavaScript):
 * - `crowdWorldColumn(heading, position, column)`: column `column` of the agent's world matrix (column-major).
 * - `crowdCardYaw(position, eye)`: the yaw that turns a card's +Z to the eye.
 * - `crowdTintSlot(mask, slots)`: the tint slot of a vertex colour channel (⌊mask × slots⌋, 1 the last).
 * - `crowdVatIndex(vertex, frame, width, rowsPerFrame)`: the VAT texel of a vertex and baked frame, as an index.
 * - `crowdCardCorner(vertex)`, `crowdCardPoint(corner, halfWidth, bottom, top)`, `crowdCardUv(corner, rect)`: a card's
 *   corner of its four vertices (0 bottom left, 1 bottom right, 2 top left, 3 top right), its point and its atlas UV
 *   (the tile's first row is the card's top).
 * - `crowdPreviousTranslation(translation, now, before)`: the previous matrix's translation that takes the vertex to
 *   where it was.
 * - `crowdHasHistory(row, previousCount, flags, previousFlags)`: whether last frame's row `row` was this agent: within
 *   last frame's count, the row not flagged `NEW` (its slot was reused) and last frame's not hidden (nothing drawn there).
 */
export const CROWD_FILL_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KV4, crowdWorldColumn, KF heading, KV3 position, KI column) {
  VAR(KF, c) = cos(heading);
  VAR(KF, s) = sin(heading);
  if (column == 0) {
    return KV4(c, 0.0, -s, 0.0);
  }
  if (column == 1) {
    return KV4(0.0, 1.0, 0.0, 0.0);
  }
  if (column == 2) {
    return KV4(s, 0.0, c, 0.0);
  }
  return KV4(position, 1.0);
}
FN(KF, crowdCardYaw, KV3 position, KV3 eye) {
  VAR(KV3, d) = eye - position;
  return atan2(d.x, d.z);
}
FN(KU, crowdTintSlot, KF mask, KU slots) {
  VAR(KU, n) = max(slots, 1u);
  return min(KU(floor(clamp(mask, 0.0, 1.0) * KF(n))), n - 1u);
}
FN(KU, crowdVatIndex, KU vertex, KU frame, KU width, KU rowsPerFrame) {
  VAR(KV2, t) = crowdVatTexel(vertex, frame, width, rowsPerFrame);
  return KU(t.y) * max(width, 1u) + KU(t.x);
}
FN(KV2, crowdCardCorner, KU vertex) {
  return KV2(KF(vertex & 1u), KF((vertex >> 1u) & 1u));
}
FN(KV3, crowdCardPoint, KV2 corner, KF halfWidth, KF bottom, KF top) {
  return KV3(((corner.x * 2.0) - 1.0) * halfWidth, mix(bottom, top, corner.y), 0.0);
}
FN(KV2, crowdCardUv, KV2 corner, KV4 rect) {
  return KV2(rect.x + (corner.x * rect.z), rect.y + ((1.0 - corner.y) * rect.w));
}
FN(KV3, crowdPreviousTranslation, KV3 translation, KV3 now, KV3 before) {
  return translation + (before - now);
}
FN(KB, crowdHasHistory, KU row, KU previousCount, KU flags, KU previousFlags) {
  if (row >= previousCount) {
    return false;
  }
  if ((flags & ${AGENT_FLAGS.NEW}u) != 0u) {
    return false;
  }
  return (previousFlags & ${AGENT_FLAGS.HIDDEN}u) == 0u;
}
`);

/** Every KSL part the fill compiles: the frame rules, the far tiers' rules, its own and `mycoSkin`. */
export const CROWD_FILL_KSL: ShaderSource = shaderSource(CROWD_RULES, CROWD_FAR_RULES, CROWD_FILL_RULES, "GLOBAL(KI, SKIN_INFLUENCES);\nGLOBAL(KI, SKIN_VERTEX_ROWS);\n", MYCO_SKIN);

/** The WGSL that reads the buffers (the rest is KSL). `crowdPulled` holds what the inputs are filled from. */
const FILL = `
struct CrowdPulled {
  position: vec3f,
  normal: vec3f,
  tangent: vec4f,
  world: array<vec4f, 4>,
  previous: array<vec4f, 4>,
  agent: u32,
  corner: vec2f,
};
var<private> crowdPulled: CrowdPulled;
var<private> crowdVertBase: i32;
var<private> crowdBoneBase: i32;
var<private> crowdVertexCount: f32;

fn in_verts(j: i32) -> vec4f { return crowdVerts[crowdVertBase + j]; }
fn in_bones(j: i32) -> vec4f { return crowdPalettes[crowdBoneBase + j]; }
fn in_params(j: i32) -> vec4f { return select(vec4f(0.0), vec4f(crowdVertexCount, 0.0, 0.0, 0.0), j == 0); }
fn in_morphs(j: i32) -> vec4f { return vec4f(0.0); }

/** The clip-table row of the agent's clip A. */
fn crowdClipRow(a: CrowdAgent) -> vec4f {
  let archetypes = u32(crowdTable[${CROWD_TABLE.COUNTS}].w);
  return crowdTable[${CROWD_TABLE.ARCHETYPES}u + archetypes + crowdClipA(a)];
}

/** The skinned vertex of agent row \`row\` in palette half \`parity\` (into \`skinPosition\`, \`skinNormal\`, \`skinTangent\`). */
fn crowdSkin(vertex: u32, row: u32, parity: u32) {
  let counts = crowdTable[${CROWD_TABLE.COUNTS}];
  let capacity = u32(counts.x);
  let stride = u32(counts.y);
  crowdBoneBase = i32(((parity * capacity + row) * stride) * 3u);
  mycoSkin(i32(vertex));
}

/** The VAT position (w = 1) or normal (w = 0) of a vertex at agent \`a\`'s phase. */
fn crowdVat(vertex: u32, a: CrowdAgent, normal: bool) -> vec3f {
  let far = crowdVerts[${CROWD_VERTS.FAR}];
  let clip = crowdClipRow(a);
  let frames = u32(clip.y);
  if (frames == 0u) { return vec3f(0.0); }
  let phase = crowdPhaseA(a);
  let width = u32(far.x);
  let rows = u32(far.y);
  let v = u32(far.z) + vertex;
  let offset = select(0u, u32(far.w), normal);
  let f0 = u32(clip.x) + crowdFrame0(phase, frames);
  let f1 = u32(clip.x) + crowdFrame1(phase, frames);
  let p0 = crowdVerts[${CROWD_VERTS.DATA}u + offset + crowdVatIndex(v, f0, width, rows)].xyz;
  let p1 = crowdVerts[${CROWD_VERTS.DATA}u + offset + crowdVatIndex(v, f1, width, rows)].xyz;
  return mix(p0, p1, vec3f(crowdFrameT(phase, frames)));
}

/** Agent \`a\`'s vertex, model space, in palette half \`parity\` (skinned), into \`crowdPulled\`'s position, normal, tangent. */
fn crowdLocal(vertex: u32, row: u32, a: CrowdAgent, parity: u32) {
  let head = crowdVerts[${CROWD_VERTS.MODE}];
  let mode = u32(head.x);
  if (mode == ${CROWD_MODE.SKINNED}u) {
    SKIN_INFLUENCES = i32(head.y);
    SKIN_VERTEX_ROWS = select(5, 7, SKIN_INFLUENCES > 4);
    crowdVertBase = ${CROWD_VERTS.DATA};
    crowdVertexCount = head.z;
    crowdSkin(vertex, row, parity);
    crowdPulled.position = skinPosition.xyz;
    crowdPulled.normal = skinNormal.xyz;
    crowdPulled.tangent = skinTangent;
    return;
  }
  if (mode == ${CROWD_MODE.VAT}u) {
    crowdPulled.position = crowdVat(vertex, a, false);
    crowdPulled.normal = crowdVat(vertex, a, true);
    crowdPulled.tangent = vec4f(1.0, 0.0, 0.0, 1.0);
    return;
  }
  let card = crowdVerts[${CROWD_VERTS.FAR}];
  crowdPulled.corner = crowdCardCorner(vertex);
  crowdPulled.position = crowdCardPoint(crowdPulled.corner, card.x, card.y, card.z);
  crowdPulled.normal = vec3f(0.0, 0.0, 1.0);
  crowdPulled.tangent = vec4f(1.0, 0.0, 0.0, 1.0);
}

/** The agent's yaw: its heading, or for a card the one facing the eye. */
fn crowdYaw(a: CrowdAgent) -> f32 {
  if (u32(crowdVerts[${CROWD_VERTS.MODE}].x) == ${CROWD_MODE.IMPOSTOR}u) {
    return crowdCardYaw(a.position, crowdTable[${CROWD_TABLE.EYE}].xyz);
  }
  return a.heading;
}

/** Fills \`crowdPulled\` for vertex \`vertex\` of visible slot \`instance\`; \`previous\`: also the previous matrix (motion vectors). */
fn crowdFill(vertex: u32, instance: u32, previous: bool) {
  let row = crowdVisible[instance];
  let a = crowdAgents[row];
  crowdPulled.agent = row;
  let parity = u32(crowdTable[${CROWD_TABLE.EYE}].w);
  let yaw = crowdYaw(a);
  for (var c = 0; c < 4; c++) { crowdPulled.world[c] = crowdWorldColumn(yaw, a.position, c); }
  crowdPulled.previous = crowdPulled.world;
  if (previous && crowdHasHistory(row, u32(crowdTable[${CROWD_TABLE.COUNTS}].z), crowdFlags(a), crowdFlags(crowdPrevious[row]))) {
    let b = crowdPrevious[row];
    crowdLocal(vertex, row, b, 1u - parity);
    let local0 = crowdPulled.position;
    let yaw0 = crowdYaw(b);
    var before = b.position;
    for (var c = 0; c < 3; c++) { before += crowdWorldColumn(yaw0, b.position, c).xyz * local0[c]; }
    crowdLocal(vertex, row, a, parity);
    let p = crowdPulled.position;
    var now = a.position;
    for (var c = 0; c < 3; c++) { now += crowdPulled.world[c].xyz * p[c]; }
    crowdPulled.previous[3] = vec4f(crowdPreviousTranslation(crowdPulled.world[3].xyz, now, before), 1.0);
    return;
  }
  crowdLocal(vertex, row, a, parity);
}

/** The tint a vertex colour \`color\` stands for: its red channel picks the slot of the agent's variant. */
fn crowdTint(color: vec4f) -> vec4f {
  let a = crowdAgents[crowdPulled.agent];
  let arch = crowdTable[${CROWD_TABLE.ARCHETYPES}u + crowdArchetype(a)];
  let variants = u32(arch.z);
  if (variants == 0u) { return vec4f(1.0, 1.0, 1.0, color.a); }
  let slots = max(u32(arch.y), 1u);
  let variant = min(crowdVariant(a), variants - 1u);
  let tint = crowdTable[u32(arch.x) + variant * slots + crowdTintSlot(color.r, slots)];
  return vec4f(tint.xyz, color.a);
}

/** A card's atlas UV for the agent's view and phase; other carriers keep theirs. */
fn crowdUv(uv: vec2f) -> vec2f {
  if (u32(crowdVerts[${CROWD_VERTS.MODE}].x) != ${CROWD_MODE.IMPOSTOR}u) { return uv; }
  let a = crowdAgents[crowdPulled.agent];
  let atlas = crowdVerts[${CROWD_VERTS.ATLAS}];
  let clip = crowdClipRow(a);
  if (clip.z < 0.0) { return vec2f(0.0); }
  let directions = u32(atlas.z);
  let frames = u32(atlas.w);
  let eye = crowdTable[${CROWD_TABLE.EYE}].xyz - a.position;
  let direction = crowdImpostorDirection(a.heading, eye.xz, directions);
  let frame = crowdImpostorFrame(crowdPhaseA(a), frames);
  let tile = crowdImpostorTile(u32(clip.z), direction, frame, directions, frames);
  return crowdCardUv(crowdPulled.corner, crowdImpostorRect(tile, u32(atlas.x), u32(atlas.y)));
}
`;

const fills = new Map<number, string>();

/** The fill's module-scope WGSL with its bindings in group `group`: the records, the bindings, the KSL and `crowdFill`. */
export function crowdFillWgsl(group: number): string {
  let code = fills.get(group);
  if (!code) {
    const bindings = CROWD_FILL_BINDINGS.map((b) => `@group(${group}) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    fills.set(group, (code = [crowdWgsl(), ...bindings, CROWD_FILL_KSL.text("wgsl"), FILL].join("\n\n") + "\n"));
  }
  return code;
}

/** The input each pulled field fills; any other input keeps its vertex buffer. */
const PULLED: Readonly<Record<string, string>> = {
  position: "crowdPulled.position",
  normal: "crowdPulled.normal",
  tangent: "crowdPulled.tangent",
  world0: "crowdPulled.world[0]",
  world1: "crowdPulled.world[1]",
  world2: "crowdPulled.world[2]",
  world3: "crowdPulled.world[3]",
  previousWorld0: "crowdPulled.previous[0]",
  previousWorld1: "crowdPulled.previous[1]",
  previousWorld2: "crowdPulled.previous[2]",
  previousWorld3: "crowdPulled.previous[3]",
};

/** The statement that fills input `name` from the crowd buffers, or null: it keeps its vertex buffer. */
export function crowdAttribute(name: string, _type: string): string | null {
  const field = PULLED[name];
  return field ? `vertexInputs.${name} = ${field};` : null;
}

/** The first statement of `main` (Babylon's private inputs are `vertexInputs_`, the builtins, and `vertexInputs`): the fill. */
export function crowdMain(inputs: Readonly<Record<string, string>>): string {
  return `crowdFill(vertexInputs_.vertexIndex, vertexInputs_.instanceIndex, ${"previousWorld0" in inputs});`;
}

/** The statements after the inputs are converted: the tint over the vertex colour, the card's UV. */
export function crowdAfter(inputs: Readonly<Record<string, string>>): string {
  const out: string[] = [];
  const color = inputs["color"];
  if (color === "vec4<f32>" || color === "vec4f") out.push("vertexInputs.color = crowdTint(vertexInputs.color);");
  else if (color === "vec3<f32>" || color === "vec3f") out.push("vertexInputs.color = crowdTint(vec4f(vertexInputs.color, 1.0)).xyz;");
  if (inputs["uv"]) out.push("vertexInputs.uv = crowdUv(vertexInputs.uv);");
  return out.join("\n");
}
