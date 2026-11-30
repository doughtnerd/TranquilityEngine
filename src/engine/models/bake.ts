// Baking a loaded three.js scene into model data (ADR 0044, 0088, 0118, 0164, 0371): each mesh's place in the file and
// the import settings (scale, up axis, normals, facing) baked into copies of its geometry, with its surfaces, node
// pose, skin, morph targets and the file's takes.
import type { BufferAttribute, BufferGeometry, Material, Matrix4, Mesh, Object3D, Texture } from "three";
import type { MeshData, ModelCamera, ModelData, ModelLight, ModelMesh, ModelNode, NodePose, SurfaceInfo } from "../scene/models";
import type { ImportSettings } from "../scene/importSettings";
import type { GltfAnimationSource } from "./gltf";
import { ancestry, meshName, safeName, separateSiblingNames } from "./names";
import { uniqueName } from "../core/uniqueName";
import { importSkeleton, importTakes, markAnimatedTextureTransforms, meshMorphs, meshSkin, meshTangents } from "./rig";
import { sharedSurface, standardMaterial } from "./surfaces";
import { lib, warnOnce } from "./three";
import type { ModelAnimation } from "./types";

/** A float attribute as a tightly packed array (copied only when interleaved or not float). */
function packed(attr: BufferAttribute | undefined): Float32Array | null {
  if (!attr) return null;
  const a = attr as BufferAttribute & { isInterleavedBufferAttribute?: boolean };
  if (!a.isInterleavedBufferAttribute && attr.array instanceof Float32Array && attr.array.length === attr.count * attr.itemSize) return attr.array;
  const out = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
  return out;
}

/** Vertex colours as r, g, b, a floats (three gives 3 or 4 components, maybe normalized integers). */
function packedColors(attr: BufferAttribute | undefined): Float32Array | null {
  if (!attr) return null;
  const out = new Float32Array(attr.count * 4);
  for (let i = 0; i < attr.count; i++) {
    out[i * 4] = attr.getX(i);
    out[i * 4 + 1] = attr.getY(i);
    out[i * 4 + 2] = attr.getZ(i);
    out[i * 4 + 3] = attr.itemSize > 3 ? attr.getW(i) : 1;
  }
  return out;
}

/** @internal The renderer-neutral views of a geometry and its materials. */
function neutralMesh(geometry: BufferGeometry, materials: readonly Material[]): { data: MeshData; surfaces: SurfaceInfo[] } {
  const positions = packed(geometry.getAttribute("position") as BufferAttribute) ?? new Float32Array(0);
  const count = positions.length / 3;
  const index = geometry.getIndex();
  const indices = index ? Uint32Array.from(index.array as ArrayLike<number>) : Uint32Array.from({ length: count - (count % 3) }, (_, i) => i);
  const surfaces = materials.map(sharedSurface);
  const data: MeshData = {
    positions,
    normals: packed(geometry.getAttribute("normal") as BufferAttribute | undefined),
    uvs: packed(geometry.getAttribute("uv") as BufferAttribute | undefined),
    uvs2: packed(geometry.getAttribute("uv1") as BufferAttribute | undefined),
    colors: surfaces.some((s) => s.vertexColors) ? packedColors(geometry.getAttribute("color") as BufferAttribute | undefined) : null,
    indices,
    groups: geometry.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex ?? 0 })),
  };
  return { data, surfaces };
}

/** @internal How a format's meshes bake, beyond the import settings. */
export interface BakeOptions {
  /** Flip V in the UVs (glTF puts v = 0 at the image's top; the engine's meshes put it at the bottom). */
  readonly flipV?: boolean;
  /** A glTF's animations (ADR 0371); without it, the root's three.js `animations` (FBX) are read. */
  readonly gltf?: GltfAnimationSource;
  /** Where import warnings go (once each). */
  readonly warn?: (message: string) => void;
}

/**
 * @internal The model's meshes with their place in the file and the import settings baked into copies of their geometry.
 *
 * Model files are right-handed; the engine is left-handed (ADR 0164). The import matrix mirrors x
 * (`facing: "forward"`, the file's +Z faces forward) or z (`"back"`). Mirrored triangles keep their
 * index order: front faces are then clockwise, the renderer's default. Node poses are the mirror on
 * both sides of the node's matrix, so they stay proper rotations: positions mirrored, quaternions
 * (x, -y, -z, w) for x, (-x, -y, z, w) for z.
 */
export function bakeMeshes(root: Object3D, settings: Pick<ImportSettings, "scale" | "upAxis" | "normals"> & Partial<Pick<ImportSettings, "facing" | "animation">>, options: BakeOptions = {}): ModelData {
  const { Matrix4 } = lib();
  separateSiblingNames(root);
  root.updateMatrixWorld(true);
  const back = settings.facing === "back";
  const mirror = new Matrix4().makeScale(back ? 1 : -1, 1, back ? -1 : 1);
  const importMatrix = mirror.clone().multiply(new Matrix4().makeScale(settings.scale, settings.scale, settings.scale));
  if (settings.upAxis === "z") importMatrix.multiply(new Matrix4().makeRotationX(-Math.PI / 2));
  // Lights and cameras point along their node's -Z in the file and +Z in the engine. Mirroring z
  // turns one into the other; mirroring x needs a half turn about the node's Y as well.
  const lensTurn = back ? null : new Matrix4().makeRotationY(Math.PI);
  const meshes: ModelMesh[] = [];
  const used = new Set<string>();
  const converted = new Map<Material, Material>();
  const matrix = new Matrix4();
  const instance = new (lib().Matrix4)();
  // ADR 0118: every node's model-space pose, the group nodes on mesh paths, lights and cameras.
  const poseOf = (o: Object3D, lens = false): NodePose => {
    matrix.multiplyMatrices(importMatrix, o.matrixWorld).multiply(mirror);
    if (lens && lensTurn) matrix.multiply(lensTurn);
    const { Vector3, Quaternion } = lib();
    const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
    matrix.decompose(p, q, sc);
    return { position: [p.x, p.y, p.z], rotation: [q.x, q.y, q.z, q.w], scale: [sc.x, sc.y, sc.z] };
  };
  const nodes: ModelNode[] = [];
  const groupKeys = new Set<string>();
  const addGroups = (o: Object3D) => {
    const chain: Object3D[] = [];
    for (let p = o.parent; p && p !== root; p = p.parent) if (p.name) chain.unshift(p);
    chain.forEach((g, i) => {
      const path = chain.slice(0, i).map((c) => safeName(c.name));
      const key = [...path, safeName(g.name)].join("/");
      if (groupKeys.has(key)) return;
      groupKeys.add(key);
      nodes.push({ name: safeName(g.name), path, pose: poseOf(g), ...(g.userData.mycoHidden ? { hidden: true as const } : {}) });
    });
  };
  const variantNames = (root.userData.mycoVariants as string[] | undefined) ?? [];
  // Material slots are keyed by name (ADR 0089): an unnamed material's `Material N` skips names the file gives its own.
  const materialNames = new Set<string>();
  root.traverse((o) => {
    if ((o as Mesh).isMesh) for (const m of sourceMaterials(o as Mesh)) if (m.name) materialNames.add(m.name);
  });
  const convert = (m: Material) => {
    let c = converted.get(m);
    if (!c) {
      converted.set(m, (c = standardMaterial(m)));
      if (!c.name) {
        c.name = uniqueName("Material", materialNames, { format: (stem, n) => `${stem} ${n}`, first: converted.size, always: true });
        materialNames.add(c.name);
      }
    }
    return c;
  };
  root.traverse((o) => {
    const special = o.userData as { mycoLight?: ModelLight; mycoCamera?: ModelCamera };
    if (special.mycoLight || special.mycoCamera) {
      addGroups(o);
      const k = settings.scale;
      const light = special.mycoLight && { ...special.mycoLight, range: special.mycoLight.range * k };
      const camera = special.mycoCamera && { ...special.mycoCamera, near: special.mycoCamera.near * k, far: special.mycoCamera.far * k, orthographicSize: special.mycoCamera.orthographicSize * k };
      nodes.push({ name: safeName(o.name) || (light ? "Light" : "Camera"), path: ancestry(o, root), pose: poseOf(o, true), ...(light ? { light } : {}), ...(camera ? { camera } : {}), ...(o.userData.mycoHidden ? { hidden: true as const } : {}) });
    }
  });
  // ADR 0371: the skeleton (every skin's joints, parents first) and the materials whose texture transform is animated.
  const rig = importSkeleton(root, importMatrix);
  if (options.gltf) markAnimatedTextureTransforms(root, options.gltf);
  const meshObjects = new Map<Object3D, string>();
  root.traverse((o) => {
    const mesh = o as Mesh & { isInstancedMesh?: boolean; count?: number; getMatrixAt?(i: number, m: Matrix4): void };
    if (!mesh.isMesh || !mesh.geometry?.getAttribute("position")) return;
    const sources = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    const variantSources = mesh.userData.mycoVariantMaterials as Record<string, (Material | null)[]> | undefined;
    const allSources = sourceMaterials(mesh);
    // UV transforms (KHR_texture_transform) are baked into the copy's UVs, in the file's UV space.
    const uvTransforms = options.flipV ? uvTransformsOf(allSources.filter((m) => !m.userData.mycoAnimatedTextureTransform), mesh.name) : null;
    // EXT_mesh_gpu_instancing: every instance baked into one geometry.
    const copies = mesh.isInstancedMesh && mesh.getMatrixAt ? Array.from({ length: mesh.count ?? 0 }, (_, i) => (mesh.getMatrixAt!(i, instance), instance.clone())) : [null];
    const calculate = settings.normals === "calculate" || !mesh.geometry.getAttribute("normal");
    let flipped = false;
    let linear: Matrix4 | null = null;
    const parts = copies.map((at) => {
      const geometry = floatCopy(mesh.geometry);
      // Normals from the file's winding, before the mirror (whose triangles keep their order).
      if (calculate) {
        geometry.deleteAttribute("normal");
        geometry.computeVertexNormals();
      }
      matrix.multiplyMatrices(importMatrix, mesh.matrixWorld);
      if (at) matrix.multiply(at);
      geometry.applyMatrix4(matrix);
      // The handedness mirror keeps index order; a node mirrored in the file (det < 0) rewinds.
      if (matrix.determinant() > 0) {
        flipWinding(geometry);
        flipped = true;
      }
      linear ??= matrix.clone();
      return geometry;
    });
    let geometry = parts[0];
    if (parts.length > 1) geometry = concatInstances(parts) ?? parts[0];
    if (!parts.length) return;
    if (uvTransforms) applyUvTransforms(geometry, uvTransforms);
    if (options.flipV) for (const name of ["uv", "uv1"]) flipV(geometry.getAttribute(name) as BufferAttribute | undefined);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const materials = sources.map(convert);
    const neutral = neutralMesh(geometry, materials);
    let variantSurfaces: Record<string, SurfaceInfo[]> | undefined;
    if (variantSources) {
      for (const name of variantNames) {
        const list = variantSources[name];
        if (!list) continue;
        variantSurfaces ??= {};
        variantSurfaces[name] = neutral.surfaces.map((s, i) => (list[i] ? sharedSurface(convert(list[i]!)) : s));
      }
    }
    addGroups(mesh);
    // ADR 0371: skin, morph targets and tangents (instanced meshes have none of these).
    const single = parts.length === 1 && linear !== null;
    const skin = single && rig ? meshSkin(mesh, geometry, rig, importMatrix, settings.animation?.influences ?? 4) : null;
    const morphTargets = single ? meshMorphs(mesh, linear!, flipped && !geometry.getIndex()) : [];
    const tangents = single ? meshTangents(geometry, linear!) : null;
    const name = meshName(mesh.name || mesh.parent?.name || "mesh", used);
    meshObjects.set(mesh, name);
    meshes.push({
      name,
      geometry,
      materials,
      ...neutral,
      path: ancestry(mesh, root),
      pose: poseOf(mesh),
      ...(variantSurfaces ? { variantSurfaces } : {}),
      ...(mesh.userData.mycoHidden ? { hidden: true as const } : {}),
      ...(skin ? { skin } : {}),
      ...(morphTargets.length ? { morphTargets } : {}),
      ...(tangents ? { tangents } : {}),
    });
  });
  const takes = importTakes(root, { meshes, nodes, meshObjects, rig, importMatrix, mirror, scale: settings.scale, gltf: options.gltf, warn: options.warn });
  const animation: ModelAnimation | undefined = rig || takes.length ? { skeleton: rig?.skeleton ?? null, takes, clips: [], boneMap: {}, boneMapSource: "none" } : undefined;
  return { meshes, ...(nodes.length ? { nodes } : {}), ...(variantNames.length ? { variants: [...variantNames] } : {}), ...(animation ? { animation } : {}) };
}

/** A mesh's materials, its variants' (KHR_materials_variants) included. */
function sourceMaterials(mesh: Mesh): Material[] {
  const sources = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
  const variants = mesh.userData.mycoVariantMaterials as Record<string, (Material | null)[]> | undefined;
  return variants ? [...sources, ...Object.values(variants).flatMap((list) => list.filter((m): m is Material => !!m))] : sources;
}

/** A copy of a geometry with float attributes (quantized glTF meshes would lose precision when transformed in place). */
function floatCopy(source: BufferGeometry): BufferGeometry {
  const { BufferAttribute } = lib();
  const g = source.clone();
  for (const name of Object.keys(g.attributes)) {
    const attr = g.getAttribute(name) as BufferAttribute & { isInterleavedBufferAttribute?: boolean };
    if (attr.array instanceof Float32Array && !attr.isInterleavedBufferAttribute) continue;
    const out = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
    g.setAttribute(name, new BufferAttribute(out, attr.itemSize));
  }
  g.morphAttributes = {};
  return g;
}

/** Instances of one geometry as one geometry (null if it can't be merged). */
function concatInstances(parts: BufferGeometry[]): BufferGeometry | null {
  const { BufferAttribute, BufferGeometry } = lib();
  const first = parts[0];
  const names = Object.keys(first.attributes);
  const vertices = first.getAttribute("position").count;
  const out = new BufferGeometry();
  for (const name of names) {
    const size = first.getAttribute(name).itemSize;
    const array = new Float32Array(vertices * size * parts.length);
    parts.forEach((p, i) => array.set((p.getAttribute(name) as BufferAttribute).array as Float32Array, i * vertices * size));
    out.setAttribute(name, new BufferAttribute(array, size));
  }
  const index = first.getIndex();
  const per = index ? index.count : vertices;
  const indices = new Uint32Array(per * parts.length);
  parts.forEach((p, i) => {
    const own = p.getIndex();
    for (let k = 0; k < per; k++) indices[i * per + k] = i * vertices + (own ? own.getX(k) : k);
  });
  out.setIndex(new BufferAttribute(indices, 1));
  for (const g of first.groups) parts.forEach((_, i) => out.addGroup(i * per + g.start, g.count, g.materialIndex));
  return out;
}

type UvTransform = { channel: number; m: number[] };

/** Each UV set's transform (KHR_texture_transform) from the material's textures; mismatched ones warn once. */
function uvTransformsOf(materials: readonly Material[], meshName: string): UvTransform[] | null {
  const found = new Map<number, number[]>();
  for (const material of materials) {
    for (const key of ["map", "normalMap", "emissiveMap", "roughnessMap", "metalnessMap", "aoMap"]) {
      const t = (material as unknown as Record<string, Texture | null | undefined>)[key];
      if (!t) continue;
      if (t.offset.x === 0 && t.offset.y === 0 && t.repeat.x === 1 && t.repeat.y === 1 && t.rotation === 0) continue;
      t.updateMatrix();
      const m = t.matrix.elements.slice();
      const channel = (t as Texture & { channel?: number }).channel ?? 0;
      const had = found.get(channel);
      if (!had) found.set(channel, m);
      else if (had.some((v, i) => Math.abs(v - m[i]) > 1e-6)) warnOnce(`Mesh "${meshName}": textures sharing a UV set have different texture transforms; the first is used for all.`);
    }
  }
  return found.size ? [...found].map(([channel, m]) => ({ channel, m })) : null;
}

function applyUvTransforms(g: BufferGeometry, transforms: UvTransform[]): void {
  for (const { channel, m } of transforms) {
    const attr = g.getAttribute(channel === 0 ? "uv" : `uv${channel}`) as BufferAttribute | undefined;
    if (!attr) continue;
    for (let i = 0; i < attr.count; i++) {
      const u = attr.getX(i), v = attr.getY(i);
      attr.setXY(i, m[0] * u + m[3] * v + m[6], m[1] * u + m[4] * v + m[7]); // three's Matrix3 is column-major
    }
  }
}

function flipV(attr: BufferAttribute | undefined): void {
  if (!attr) return;
  for (let i = 0; i < attr.count; i++) attr.setY(i, 1 - attr.getY(i));
}

/** Reverse each triangle (a mirrored mesh would otherwise draw inside out). */
function flipWinding(g: BufferGeometry): void {
  const index = g.getIndex();
  if (index) {
    const a = index.array;
    for (let i = 0; i + 2 < a.length; i += 3) [a[i + 1], a[i + 2]] = [a[i + 2], a[i + 1]];
    index.needsUpdate = true;
    return;
  }
  for (const name of Object.keys(g.attributes)) {
    const attr = g.getAttribute(name) as BufferAttribute;
    const n = attr.itemSize, a = attr.array;
    for (let i = 0; i + 2 < attr.count; i += 3) {
      for (let k = 0; k < n; k++) [a[(i + 1) * n + k], a[(i + 2) * n + k]] = [a[(i + 2) * n + k], a[(i + 1) * n + k]];
    }
    attr.needsUpdate = true;
  }
}

