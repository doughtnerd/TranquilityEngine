import { Fragment } from "preact";
import { Color } from "../../../engine";
import { compileShaderGraph } from "../../../engine/render/shaderGraph/compile";
import { MATERIAL_MAPS, MATERIAL_PARALLAX_MODES, SUBSURFACE_MODES, colorHex, materialGraph, withShader, type SubsurfaceMode, type MaterialAlphaMode, type MaterialInstancing, type MaterialMapKey, type MaterialParallax, type MaterialSettings } from "../../../engine/scene/material";
import { isShaderAssetPath, type ShaderAsset } from "../../../engine/scene/shaderAsset";
import { RENDER_PRIORITY_MAX, RENDER_PRIORITY_MIN, wholePriority, type SurfaceBlendMode } from "../../../engine/scene/surfaceSettings";
import { propertyOverride, type GraphProperty, type GraphValue, type ShaderGraph } from "../../../engine/scene/shaderGraph";
import { formatHex } from "../../../engine/core/colorSpace";
import type { ShaderKeyword } from "../../../engine/scene/shaderKeywords";
import { materialShaderFile, sameMaterial, withKeywordValue } from "./materialAssets";
import { createMaterialForGraph } from "./shaderGraphAssets";
import { GRAPH_TARGET_LABELS } from "./graphTargets";
import { profileFileName, profileText } from "./diffusionProfileSave";
import { REACTIVE_HINT } from "./surfaceHints";
import { PropertyValue, TEXTURE_SLOT } from "./ShaderPropertyValue";
import { AssetDocumentFrame, AssetPicker, ColorField, editor, openAssetDocument, LargePreview, SliderField, EmptyState } from "../../../editor/sdk";

/**
 * A material asset's settings (ADR 0043), edited in place: each change writes the file, and every
 * mesh drawing with the material shows it straight away.
 */
export function MaterialInspector(props: { path: string }) {
  editor.project.version; // rewritten by this inspector, or on disk
  const { path } = props;
  const project = editor.project.current;
  if (!project) return <EmptyState compact title="Nothing selected" />;
  const doc = openAssetDocument<MaterialSettings>(project, path, "material");
  const settings = doc.value.value;
  const readOnly = doc.readOnly;
  const graphs = project.files.filter((f) => editor.assets.kindOf(f) === "shadergraph");
  const physical = settings.shader === "physical";
  const skin = settings.shader === "skin";
  const eye = settings.shader === "eye";
  const subsurface = settings.shader === "subsurface";
  const lit = settings.shader === "lit" || physical || skin || eye || subsurface;
  /** ADR 0785 §5.2: skin and the sclera keep their inline scattering only while they name no profile. */
  const inlineScattering = !settings.diffusionProfile;
  const hair = settings.shader === "hair";
  /** ADR 0779 §3: the blend settings apply to a surface that blends or may (`auto`); hair is always cut out. */
  const mayBlend = !hair && (settings.alphaMode === "blend" || settings.alphaMode === "auto");
  const graphPath = materialGraph(settings);
  const graphFile = materialShaderFile(settings);
  const shaders = project.files.filter(isShaderAssetPath);
  const isShaderAsset = !!graphFile && isShaderAssetPath(graphFile);
  const sourceKind = graphFile && project.files.includes(graphFile) ? editor.assets.kindOf(graphFile) : null;
  const shaderFile = sourceKind === "shader" ? editor.assets.read<ShaderAsset>(project, graphFile!).value : null;
  const graph = sourceKind === "shadergraph" || sourceKind === "shadersubgraph" ? editor.assets.read<ShaderGraph>(project, graphFile!).value : null;
  // The properties and keywords the material sets: the graph's (with the keywords its sub-graphs add), or the shader asset's.
  const graphKeywords = graph ? compileShaderGraph(graph).keywords : [];
  const source: { properties: GraphProperty[]; keywords: ShaderKeyword[]; what: string } | null = shaderFile
    ? { properties: shaderFile.properties, keywords: shaderFile.keywords, what: "shader" }
    : graph
      ? { properties: graph.properties, keywords: graphKeywords, what: "graph" }
      : null;
  const sourceExists = !!graphFile && (isShaderAsset ? shaders : graphs).includes(graphFile);

  // Edits go through the material's asset document: one undo step each, or one per slider or colour drag (`drag`, the
  // SDK controls' commit rule, ADR 0282), closed by the report that ends the drag.
  const set = (patch: Partial<MaterialSettings> | ((current: MaterialSettings) => Partial<MaterialSettings>), drag = false) => {
    const current = doc.value.peek();
    const next = { ...current, ...(typeof patch === "function" ? patch(current) : patch) };
    if (!sameMaterial(next, current)) doc.edit(next, drag ? { coalesce: true } : undefined);
    else if (!drag) void doc.flush();
  };
  const number = (label: string, value: number, onValue: (v: number, drag: boolean) => void, range?: [number, number]) => (
    <label class="import-row">
      <span>{label}</span>
      {range ? (
        <SliderField label={label} min={range[0]} max={range[1]} step={0.01} clamp value={value} disabled={readOnly} onValue={onValue} />
      ) : (
        <input
          type="number"
          step={0.05}
          aria-label={label}
          disabled={readOnly}
          value={value}
          onChange={(e) => {
            const v = Number((e.currentTarget as HTMLInputElement).value);
            if (Number.isFinite(v)) onValue(v, false);
          }}
        />
      )}
    </label>
  );
  const texture = (label: string, value: string, onValue: (v: string) => void) => (
    <label class="import-row">
      <span>{label}</span>
      <AssetPicker label={label} kinds={TEXTURE_SLOT} value={value} disabled={readOnly} onCommit={onValue} />
    </label>
  );
  /** A physical layer's texture rows (ADR 0118). */
  const layerMaps = (group: string) =>
    MATERIAL_MAPS.filter((m) => "group" in m && m.group === group).map((m) => <Fragment key={m.key}>{texture(m.label, settings[m.key as MaterialMapKey], (v) => set({ [m.key]: v } as Partial<MaterialSettings>))}</Fragment>);
  /** Save the profile the material draws with as a file beside it, and name it (ADR 0785 §5.2). */
  const saveProfile = async () => {
    const p = editor.project.peek();
    if (!p) return;
    const text = profileText(doc.value.peek(), (f) => (p.assets.has(f) ? p.assets.get(f) : undefined));
    const made = await editor.project.createFile({
      folder: editor.assets.folderOf(path),
      name: profileFileName(path),
      what: "diffusion profiles",
      write: (project, at) => project.writeText(at, text),
      created: (at) => `Created ${editor.assets.fileName(at)}; ${editor.assets.fileName(path)} draws with it.`,
    });
    if (made) set({ diffusionProfile: made });
  };
  /** The material's diffusion profile (ADR 0785 §5.2), and the button that saves the one it draws with as a file. */
  const profileRow = () => (
    <>
      <label class="import-row" title="How far light travels under the surface, per colour, and how it shines through (a profile asset or a built-in)">
        <span>Diffusion Profile</span>
        <AssetPicker label="Diffusion Profile" kinds={["diffusion"]} stored="path" none={subsurface ? "Skin (built-in)" : "None (inline scattering)"} value={settings.diffusionProfile} disabled={readOnly} onCommit={(v) => set({ diffusionProfile: v })} />
      </label>
      <div class="import-row">
        <span />
        <button title="Save the profile this material draws with as a profile asset beside it, and use that" disabled={readOnly || !project.canSave} onClick={() => void saveProfile()}>
          Save as Profile
        </button>
      </div>
    </>
  );
  /** A colour row; with `alpha` its opacity too. */
  const color = (label: string, value: Color, onValue: (c: Color, drag: boolean) => void, alpha: boolean) => (
    <label class="import-row">
      <span>{label}</span>
      <ColorField label={label} alpha={alpha} showHex value={colorHex(value)} disabled={readOnly} onValue={(hex, drag) => onValue(Color.from(hex), drag)} />
    </label>
  );

  return (
    <AssetDocumentFrame doc={doc} kind="Material" class="inspector-body asset-inspector">
      <LargePreview path={path} />
      <div class="component asset-import-card">
        <h3>Material</h3>
        <label class="import-row">
          <span>Shader</span>
          <select aria-label="Shader" disabled={readOnly} value={settings.shader} onChange={(e) => set((now) => withShader(now, (e.currentTarget as HTMLSelectElement).value as MaterialSettings["shader"]))}>
            <option value="lit">Lit (physically based)</option>
            <option value="physical">Physical (clearcoat, sheen, glass…)</option>
            <option value="hair">Hair (strands)</option>
            <option value="skin">Skin (subsurface scattering)</option>
            <option value="eye">Eye (refracting cornea)</option>
            <option value="subsurface">Subsurface (marble, wax, leaves…)</option>
            <option value="unlit">Unlit</option>
            {graphs.map((f) => (
              <option key={f} value={`asset:${f}`}>
                Shader Graph: {editor.assets.fileName(f)}
              </option>
            ))}
            {shaders.map((f) => (
              <option key={f} value={`asset:${f}`}>
                Shader: {editor.assets.fileName(f)}
              </option>
            ))}
            {graphFile && !graphs.includes(graphFile) && !shaders.includes(graphFile) && <option value={settings.shader}>{graphFile} (missing)</option>}
          </select>
        </label>
        {graphPath && (
          <>
            {source?.properties.map((p) => {
              const own = settings.properties[p.name];
              // What draws (ADR 0043): the override when it suits the property's type, else the default.
              const fit = propertyOverride(p.type, own);
              const shown = Array.isArray(fit) && p.type === "color" ? formatHex(fit, fit[3]) : (fit ?? p.value);
              const reset = () => set((now) => ({ properties: Object.fromEntries(Object.entries(now.properties).filter(([k]) => k !== p.name)) }));
              return (
                <div key={p.name} class="import-row">
                  <span title={own === undefined ? `The ${source?.what}'s default` : fit === null ? `Set by this material to a value that doesn't suit a ${p.type} property; the ${source?.what}'s default is used` : "Set by this material"}>
                    {p.name}
                    {own !== undefined && "*"}
                  </span>
                  <span class="material-pair">
                    <PropertyValue
                      name={p.name}
                      type={p.type}
                      value={shown}
                      disabled={readOnly}
                      onValue={(v: GraphValue, drag) => set((now) => ({ properties: { ...now.properties, [p.name]: v } }), drag)}
                    />
                    {own !== undefined && (
                      <button title={`Use the ${source?.what}'s default`} aria-label={`Reset ${p.name}`} disabled={readOnly} onClick={reset}>
                        Reset
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
            {source && source.properties.length === 0 && <p class="asset-inspector-note">The {source.what} has no properties to set.</p>}
            {shaderFile && (
              <p class="asset-inspector-note">
                {shaderFile.target === "lit" ? "Lit" : "Unlit"}, {shaderFile.surface}
                {shaderFile.doubleSided ? ", double-sided" : ""}; {shaderFile.properties.length} properties, {shaderFile.keywords.length} keywords.
              </p>
            )}
            {source && source.keywords.length > 0 && (
              <>
                <h4 class="material-group">Keywords</h4>
                {source.keywords.map((k) => {
                  const value = settings.keywords[k.name];
                  return k.values ? (
                    <label key={k.name} class="import-row" title={`Each value compiles its own shader variant (the first, ${k.values[0]}, is the default)`}>
                      <span>
                        {k.name}
                        {value !== undefined && "*"}
                      </span>
                      <select aria-label={`Keyword ${k.name}`} disabled={readOnly} value={typeof value === "string" && k.values.includes(value) ? value : k.values[0]} onChange={(e) => set((now) => ({ keywords: withKeywordValue(now.keywords, k, (e.currentTarget as HTMLSelectElement).value) }))}>
                        {k.values.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <label key={k.name} class="import-row" title="On compiles the variant with this keyword defined">
                      <span>
                        {k.name}
                        {value !== undefined && "*"}
                      </span>
                      <input type="checkbox" aria-label={`Keyword ${k.name}`} disabled={readOnly} checked={value === true} onChange={(e) => set((now) => ({ keywords: withKeywordValue(now.keywords, k, (e.currentTarget as HTMLInputElement).checked) }))} />
                    </label>
                  );
                })}
              </>
            )}
            {sourceExists && graphFile && !isShaderAsset && <button onClick={() => editor.assets.open(graphFile)}>Edit Shader Graph</button>}
          </>
        )}
        {!graphPath && (
          <>
        {color("Color", settings.color, (c, drag) => set({ color: c }, drag), true)}
        {texture("Texture", settings.texture, (v) => set({ texture: v }))}
        <div class="import-row">
          <span>Tiling</span>
          <span class="material-pair">
            {([0, 1] as const).map((i) => (
              <input
                key={i}
                type="number"
                step={0.5}
                aria-label={`Tiling ${i === 0 ? "X" : "Y"}`}
                disabled={readOnly}
                value={settings.tiling[i]}
                onChange={(e) => {
                  const v = Number((e.currentTarget as HTMLInputElement).value);
                  if (!Number.isFinite(v) || v === 0) return;
                  set((now) => ({ tiling: i === 0 ? [v, now.tiling[1]] : [now.tiling[0], v] }));
                }}
              />
            ))}
          </span>
        </div>
        {lit && (
          <>
            {number("Metalness", settings.metalness, (v, drag) => set({ metalness: v }, drag), [0, 1])}
            {number("Roughness", settings.roughness, (v, drag) => set({ roughness: v }, drag), [0, 1])}
            {texture("Normal Map", settings.normalMap, (v) => set({ normalMap: v }))}
            {settings.normalMap && number("Normal Scale", settings.normalScale, (v) => set({ normalScale: v }))}
            {texture("Metal/Rough Map", settings.metalRoughMap, (v) => set({ metalRoughMap: v }))}
            {texture("Occlusion Map", settings.occlusionMap, (v) => set({ occlusionMap: v }))}
            {settings.occlusionMap && number("Occlusion Strength", settings.occlusionStrength, (v, drag) => set({ occlusionStrength: v }, drag), [0, 1])}
            {color("Emission", settings.emission, (c, drag) => set({ emission: c }, drag), false)}
            {number("Emission Intensity", settings.emissionIntensity, (v) => set({ emissionIntensity: Math.max(0, v) }))}
            {texture("Emission Map", settings.emissionMap, (v) => set({ emissionMap: v }))}
            <h4 class="material-group">Parallax</h4>
            {layerMaps("Parallax")}
            {settings.heightMap && (
              <label class="import-row" title="Off; offset (one shift along the view); or occlusion (ray-marched, steps by the graphics tier)">
                <span>Parallax</span>
                <select aria-label="Parallax" disabled={readOnly} value={settings.parallax} onChange={(e) => set({ parallax: (e.currentTarget as HTMLSelectElement).value as MaterialParallax })}>
                  {MATERIAL_PARALLAX_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m === "off" ? "Off" : m === "offset" ? "Offset" : "Occlusion"}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {settings.heightMap && number("Height Scale", settings.heightScale, (v, drag) => set({ heightScale: v }, drag), [0, 1])}
          </>
        )}
        {physical && (
          <>
            <h4 class="material-group">Clearcoat</h4>
            {number("Clearcoat", settings.clearcoat, (v, drag) => set({ clearcoat: v }, drag), [0, 1])}
            {number("Clearcoat Roughness", settings.clearcoatRoughness, (v, drag) => set({ clearcoatRoughness: v }, drag), [0, 1])}
            {layerMaps("Clearcoat")}
            {settings.clearcoatNormalMap && number("Clearcoat Normal Scale", settings.clearcoatNormalScale, (v) => set({ clearcoatNormalScale: v }))}
            <h4 class="material-group">Sheen</h4>
            {number("Sheen", settings.sheen, (v, drag) => set({ sheen: v }, drag), [0, 1])}
            {color("Sheen Color", settings.sheenColor, (c, drag) => set({ sheenColor: c }, drag), false)}
            {number("Sheen Roughness", settings.sheenRoughness, (v, drag) => set({ sheenRoughness: v }, drag), [0, 1])}
            {layerMaps("Sheen")}
            <h4 class="material-group">Transmission</h4>
            {number("Transmission", settings.transmission, (v, drag) => set({ transmission: v }, drag), [0, 1])}
            {number("Thickness", settings.thickness, (v) => set({ thickness: Math.max(0, v) }))}
            {number("IOR", settings.ior, (v, drag) => set({ ior: v }, drag), [1, 2.333])}
            {color("Attenuation Color", settings.attenuationColor, (c, drag) => set({ attenuationColor: c }, drag), false)}
            {number("Attenuation Distance", settings.attenuationDistance, (v) => set({ attenuationDistance: Math.max(0, v) }))}
            {layerMaps("Transmission")}
            <h4 class="material-group">Iridescence</h4>
            {number("Iridescence", settings.iridescence, (v, drag) => set({ iridescence: v }, drag), [0, 1])}
            {number("Iridescence IOR", settings.iridescenceIOR, (v, drag) => set({ iridescenceIOR: v }, drag), [1, 2.333])}
            {number("Thickness Min (nm)", settings.iridescenceThicknessMin, (v) => set({ iridescenceThicknessMin: Math.max(0, v) }))}
            {number("Thickness Max (nm)", settings.iridescenceThicknessMax, (v) => set({ iridescenceThicknessMax: Math.max(0, v) }))}
            {layerMaps("Iridescence")}
            <h4 class="material-group">Anisotropy</h4>
            {number("Anisotropy", settings.anisotropy, (v, drag) => set({ anisotropy: v }, drag), [0, 1])}
            {number("Anisotropy Rotation", settings.anisotropyRotation, (v) => set({ anisotropyRotation: v }))}
            {layerMaps("Anisotropy")}
            <h4 class="material-group">Specular</h4>
            {number("Specular Intensity", settings.specularIntensity, (v, drag) => set({ specularIntensity: v }, drag), [0, 1])}
            {color("Specular Color", settings.specularColor, (c, drag) => set({ specularColor: c }, drag), false)}
            {layerMaps("Specular")}
          </>
        )}
        {hair && (
          <>
            {texture("Normal Map", settings.normalMap, (v) => set({ normalMap: v }))}
            {settings.normalMap && number("Normal Scale", settings.normalScale, (v) => set({ normalScale: v }))}
            <h4 class="material-group">Hair</h4>
            {number("Primary Shift", settings.primaryShift, (v, drag) => set({ primaryShift: v }, drag), [-1, 1])}
            {number("Secondary Shift", settings.secondaryShift, (v, drag) => set({ secondaryShift: v }, drag), [-1, 1])}
            {number("Primary Roughness", settings.primaryRoughness, (v, drag) => set({ primaryRoughness: v }, drag), [0, 1])}
            {number("Secondary Roughness", settings.secondaryRoughness, (v, drag) => set({ secondaryRoughness: v }, drag), [0, 1])}
            {number("Transmission", settings.transmission, (v, drag) => set({ transmission: v }, drag), [0, 1])}
            {color("Rim Tint", settings.rimTint, (c, drag) => set({ rimTint: c }, drag), false)}
            {layerMaps("Hair")}
          </>
        )}
        {skin && (
          <>
            <h4 class="material-group">Skin</h4>
            {profileRow()}
            {inlineScattering && color("Scattering Color", settings.scatteringColor, (c, drag) => set({ scatteringColor: c }, drag), false)}
            {inlineScattering && number("Scattering Radius (mm)", settings.scatteringRadius, (v) => set({ scatteringRadius: Math.max(0, v) }))}
            {number("Translucency", settings.translucency, (v, drag) => set({ translucency: v }, drag), [0, 1])}
            {texture("Thickness Map", settings.thicknessMap, (v) => set({ thicknessMap: v }))}
            {number("Specular Intensity", settings.specularIntensity, (v, drag) => set({ specularIntensity: v }, drag), [0, 1])}
            {number("Secondary Roughness", settings.secondaryRoughness, (v, drag) => set({ secondaryRoughness: v }, drag), [0, 1])}
            {number("Lobe Mix", settings.lobeMix, (v, drag) => set({ lobeMix: v }, drag), [0, 1])}
            {layerMaps("Skin")}
          </>
        )}
        {eye && (
          <>
            <h4 class="material-group">Eye</h4>
            {layerMaps("Eye")}
            {number("Iris Radius (UV)", settings.irisRadius, (v, drag) => set({ irisRadius: v }, drag), [0, 0.5])}
            {number("Iris Depth (mm)", settings.irisDepth, (v) => set({ irisDepth: Math.max(0, v) }))}
            {number("Pupil Scale", settings.pupilScale, (v) => set({ pupilScale: Math.min(100, Math.max(0.01, v)) }))}
            {number("Cornea IOR", settings.corneaIOR, (v) => set({ corneaIOR: Math.min(2.333, Math.max(1, v)) }))}
            {number("Cornea Roughness", settings.corneaRoughness, (v, drag) => set({ corneaRoughness: v }, drag), [0, 1])}
            {number("Limbal Ring Width", settings.limbalRingWidth, (v, drag) => set({ limbalRingWidth: v }, drag), [0, 1])}
            {color("Limbal Ring Color", settings.limbalRingColor, (c, drag) => set({ limbalRingColor: c }, drag), false)}
            <h4 class="material-group">Sclera</h4>
            {profileRow()}
            {inlineScattering && color("Scattering Color", settings.scatteringColor, (c, drag) => set({ scatteringColor: c }, drag), false)}
            {inlineScattering && number("Scattering Radius (mm)", settings.scatteringRadius, (v) => set({ scatteringRadius: Math.max(0, v) }))}
          </>
        )}
        {subsurface && (
          <>
            <h4 class="material-group">Subsurface</h4>
            {profileRow()}
            <label class="import-row" title="Scatter: blurred under the surface by the profile, with its transmission (marble, wax, skin-like). Transmission: only the light through it (leaves, paper), at no blur cost">
              <span>Mode</span>
              <select aria-label="Subsurface Mode" disabled={readOnly} value={settings.subsurfaceMode} onChange={(e) => set({ subsurfaceMode: (e.currentTarget as HTMLSelectElement).value as SubsurfaceMode })}>
                {SUBSURFACE_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m === "scatter" ? "Scatter" : "Transmission"}
                  </option>
                ))}
              </select>
            </label>
            {settings.subsurfaceMode === "scatter" && number("Subsurface Mask", settings.subsurfaceMask, (v, drag) => set({ subsurfaceMask: v }, drag), [0, 1])}
            {settings.subsurfaceMode === "scatter" && layerMaps("Subsurface")}
            {texture("Thickness Map", settings.thicknessMap, (v) => set({ thicknessMap: v }))}
            {number("Specular Intensity", settings.specularIntensity, (v, drag) => set({ specularIntensity: v }, drag), [0, 1])}
          </>
        )}
        <label class="import-row" title="Auto blends when the colour's alpha is below 1; Cutout cuts out pixels whose alpha is below the cutoff and stays opaque">
          <span>Alpha</span>
          <select aria-label="Alpha Mode" disabled={readOnly} value={settings.alphaMode} onChange={(e) => set({ alphaMode: (e.currentTarget as HTMLSelectElement).value as MaterialAlphaMode })}>
            <option value="auto">Auto</option>
            <option value="opaque">Opaque</option>
            <option value="blend">Blend</option>
            <option value="cutout">Cutout</option>
          </select>
        </label>
        {mayBlend && (
          <>
            <label class="import-row" title="How a see-through surface combines with what is behind it">
              <span>Blend Mode</span>
              <select aria-label="Blend Mode" disabled={readOnly} value={settings.blendMode} onChange={(e) => set({ blendMode: (e.currentTarget as HTMLSelectElement).value as SurfaceBlendMode })}>
                <option value="alpha">Alpha</option>
                <option value="premultiplied">Premultiplied</option>
                <option value="additive">Additive</option>
                <option value="multiply">Multiply</option>
              </select>
            </label>
            <label class="import-row" title="Pixels at or above the alpha cutoff also write depth and cast shadows, so they get ambient occlusion and fog like solid surfaces">
              <span>Depth Prepass</span>
              <input type="checkbox" aria-label="Depth Prepass" disabled={readOnly} checked={settings.depthPrepass} onChange={(e) => set({ depthPrepass: (e.currentTarget as HTMLInputElement).checked })} />
            </label>
            {!settings.depthPrepass && (
              <label class="import-row" title="Draws the back faces of a double-sided surface first, then its front faces, so glass and water show their far side behind their near side. Not with a depth prepass">
                <span>Back Then Front</span>
                <input type="checkbox" aria-label="Back Then Front" disabled={readOnly} checked={settings.backThenFront} onChange={(e) => set({ backThenFront: (e.currentTarget as HTMLInputElement).checked })} />
              </label>
            )}
          </>
        )}
        {(settings.alphaMode === "cutout" || hair || (mayBlend && settings.depthPrepass)) && number("Alpha Cutoff", settings.alphaCutoff, (v, drag) => set({ alphaCutoff: v }, drag), [0, 1])}
        <label class="import-row" title="Sorts the material within its render queue before distance: higher draws later (-128 to 127)">
          <span>Render Priority</span>
          <input
            type="number"
            step={1}
            min={RENDER_PRIORITY_MIN}
            max={RENDER_PRIORITY_MAX}
            aria-label="Render Priority"
            disabled={readOnly}
            value={settings.renderPriority}
            onChange={(e) => {
              const v = Number((e.currentTarget as HTMLInputElement).value);
              if (Number.isFinite(v)) set({ renderPriority: wholePriority(v) });
            }}
          />
        </label>
        <label class="import-row" title={REACTIVE_HINT}>
          <span>Reactive</span>
          <SliderField label="Reactive" min={0} max={1} step={0.01} clamp value={settings.reactive} disabled={readOnly} onValue={(v, drag) => set({ reactive: v }, drag)} />
        </label>
        <label class="import-row">
          <span>Double Sided</span>
          <input type="checkbox" aria-label="Double Sided" disabled={readOnly} checked={settings.doubleSided} onChange={(e) => set({ doubleSided: (e.currentTarget as HTMLInputElement).checked })} />
        </label>
          </>
        )}
        <label class="import-row" title="Auto: renderers with the same mesh and material draw in one instanced call. Thin: one buffer per mesh, culled as a whole — for many small things that rarely move. Off: one mesh per renderer.">
          <span>Instancing</span>
          <select aria-label="Instancing" disabled={readOnly} value={settings.instancing} onChange={(e) => set({ instancing: (e.currentTarget as HTMLSelectElement).value as MaterialInstancing })}>
            <option value="auto">Auto</option>
            <option value="thin">Thin instances</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label class="import-row" title="Take the World's Fog (off for glows and UI-like surfaces)">
          <span>Fog</span>
          <input type="checkbox" aria-label="Fog" disabled={readOnly} checked={settings.fog} onChange={(e) => set({ fog: (e.currentTarget as HTMLInputElement).checked })} />
        </label>
      </div>
      {!readOnly && <p class="asset-inspector-note">Changes save to the file as you make them.</p>}
    </AssetDocumentFrame>
  );
}

/** A shader graph asset in the Inspector (ADR 0047): what it is, its problems, and buttons to edit it or make a material. */
export function ShaderGraphInspector(props: { path: string }) {
  editor.project.version;
  const project = editor.project.current;
  if (!project) return <EmptyState compact title="Nothing selected" />;
  const { value: graph, problems } = editor.assets.read<ShaderGraph>(project, props.path);
  const all = [...problems.map((p) => p.message), ...compileShaderGraph(graph).problems];
  const sub = !!graph.subgraph;
  return (
    <div class="inspector-body asset-inspector" aria-label="Shader Graph">
      <div class="asset-inspector-head">
        <span class="asset-inspector-kind">{sub ? "Sub Graph" : "Shader Graph"}</span>
        <span class="asset-inspector-name" title={props.path}>
          {editor.assets.fileName(props.path)}
        </span>
      </div>
      {!sub && <LargePreview path={props.path} />}
      {all.length > 0 && (
        <ul class="asset-inspector-problems">
          {all.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div class="component asset-import-card">
        <h3>{sub ? "Sub Graph" : "Shader Graph"}</h3>
        <p class="asset-inspector-note">
          {sub
            ? `${graph.properties.length} inputs, ${graph.subgraph!.outputs.length} outputs; ${graph.nodes.length} nodes. Use it in a graph with a Sub Graph node.`
            : `${GRAPH_TARGET_LABELS[graph.target]}${graph.target === "fog" ? "" : `, ${graph.surface}${graph.doubleSided ? ", double-sided" : ""}`}; ${graph.nodes.length} nodes, ${graph.properties.length} properties.`}
        </p>
        <div class="material-pair">
          <button class="primary" onClick={() => editor.assets.open(props.path)}>Open in Shader Graph</button>
          {!sub && <button disabled={!project.canSave} onClick={() => void createMaterialForGraph(props.path)}>New Material</button>}
        </div>
      </div>
    </div>
  );
}
