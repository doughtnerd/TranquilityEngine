// One entry of the Assets panel's grid or list (ADR 0543): its thumbnail (a slice's part of its image), name or rename
// field, kind and size, the slices toggle and the "+" that adds it to the scene. Presses, clicks and the menu go
// through assetGestures.ts and assetPanel.ts.
import { useEffect, useRef, useState } from "preact/hooks";
import { formatBytes } from "../../engine/core/byteSize";
import { whyNotAddAssets } from "../addAssets";
import { runAsset, slicesOf, whyNotAsset } from "../assetActions";
import { entryKind, entryName, entryPath, isFolderEntry, isSliceEntry, splitSliceEntry } from "../assetEntry";
import { clickAsset, pressAsset } from "../assetGestures";
import { canAddToScene, hasSlices, kindLabel } from "../assetKindLookup";
import { startAssetDrag } from "../assetDrag";
import { assetClipboard, splitExtension } from "../assetOps";
import { addAssetToScene, isDropFolder, openAssetMenu, renameTile, type AssetsView } from "../assetPanel";
import { TileThumbnail } from "../assetPreview";
import { assetCursor, listedSelection, renamingAsset } from "../assetSelection";
import { isDragDistance, type ClientPoint } from "../pointerDrag";
import { folderOf } from "../projectPath";
import type { EditorProject } from "../projects";
import { setMember } from "../signalSets";
import { openScene } from "../state";
import { RenameField } from "../widgets/RenameField";

const formatSize = (bytes: number | undefined) => (bytes === undefined ? "—" : formatBytes(bytes));
const toggleKey = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;

/** The entry `entry` among the `entries` listed, in the panel `view`; `showFolder` adds where it is (search results). */
export function AssetTile(props: { view: AssetsView; project: EditorProject; entry: string; entries: string[]; selected: boolean; showFolder: boolean }) {
  const { view, project, entry, entries, selected, showFolder } = props;
  const kind = entryKind(entry);
  const path = entryPath(entry);
  const slice = isSliceEntry(entry) ? splitSliceEntry(entry) : null;
  const url = isFolderEntry(entry) ? undefined : project.assets.get(slice ? slice.image : path);
  const sliceRect = slice ? slicesOf(project, slice.image).find((s) => s.name === slice.slice)?.rect : undefined;
  const sliceCount = hasSlices(kind) ? slicesOf(project, path).length : 0;
  const { expandedImages } = view.browser;
  const expanded = expandedImages.value.has(path);
  const open = openScene.value?.path === entry;
  const cut = !!assetClipboard.value?.cut && assetClipboard.value.entries.includes(entry);
  const addable = !isFolderEntry(entry) && canAddToScene(entry);
  const whyNotAdd = addable ? whyNotAddAssets([entry]) : null;
  const canAdd = addable && whyNotAdd === null;
  const press = useRef<ClientPoint | null>(null);
  const list = view.mode.value === "list";
  const opens = whyNotAsset("open", { project, entries: [entry] }) === null;
  return (
    <li
      class={`asset-item asset-tile kind-${kind}${selected ? " selected" : ""}${open ? " open" : ""}${cut ? " cut" : ""}${isFolderEntry(entry) && isDropFolder(path) ? " drop-target" : ""}`}
      role="option"
      aria-selected={selected}
      data-entry={entry}
      {...(isFolderEntry(entry) ? { "data-drop-folder": path } : {})}
      title={`${path}${opens ? " (double-click to open)" : ""}${addable ? "; drag into the viewport or hierarchy to add" : ""}`}
      tabIndex={selected || assetCursor.value === entry ? 0 : -1}
      onPointerDown={(e) => {
        press.current = { clientX: e.clientX, clientY: e.clientY };
        const dragged = pressAsset(entries, entry, { button: e.button, shift: e.shiftKey, toggle: toggleKey(e) });
        if (dragged) startAssetDrag(e, dragged);
      }}
      onClick={(e) => {
        const start = press.current;
        if (start && isDragDistance(start, e)) return; // a drag, not a click
        clickAsset(entries, entry, { shift: e.shiftKey, toggle: toggleKey(e) });
      }}
      onDblClick={() => opens && void runAsset("open", { project, entries: [entry] })}
      onContextMenu={(e) => {
        e.preventDefault();
        const sel = listedSelection(entries);
        openAssetMenu(e.clientX, e.clientY, { project, entries: sel.includes(entry) ? sel : [entry] }, view);
      }}
    >
      <div class="asset-thumb">
        {hasSlices(kind) && typeof url === "string" ? (
          <img src={url} alt="" draggable={false} />
        ) : slice && sliceRect && typeof url === "string" ? (
          <SliceThumb url={url} rect={sliceRect} />
        ) : (
          <TileThumbnail path={path} kind={kind} label={kindLabel(kind)} name={entryName(entry)} />
        )}
      </div>
      {sliceCount > 0 && (
        <button
          class={`asset-expand${expanded ? " expanded" : ""}`}
          aria-expanded={expanded}
          aria-label={`${expanded ? "Hide" : "Show"} the slices of ${entryName(entry)}`}
          title={`${sliceCount} slice${sliceCount === 1 ? "" : "s"}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setMember(expandedImages, path, !expanded);
          }}
        >
          {expanded ? "▾" : "▸"} {sliceCount}
        </button>
      )}
      {renamingAsset.value === entry ? <RenameInput entry={entry} /> : <span class="asset-name">{entryName(entry)}</span>}
      {list && <span class="asset-col-kind">{kindLabel(kind)}</span>}
      {list && <span class="asset-col-size">{isFolderEntry(entry) ? "" : formatSize(project.sizeOf(path))}</span>}
      {showFolder && !list && <span class="asset-folder-hint">{folderOf(path) || "/"}</span>}
      {addable && (
        <button
          class="asset-add"
          disabled={!canAdd}
          title={canAdd ? `Add ${entryName(entry)} to the scene` : `Can't add ${entryName(entry)}: ${whyNotAdd}`}
          aria-label={`Add ${entryName(entry)} to the scene`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void addAssetToScene(entry);
          }}
        >
          +
        </button>
      )}
    </li>
  );
}

/** Natural sizes of images by URL, for slice thumbnails. */
const imageSizes = new Map<string, [number, number]>();

/** A slice's part of its image, scaled to fit the thumbnail (ADR 0040). */
function SliceThumb(props: { url: string; rect: readonly [number, number, number, number] }) {
  const { url, rect } = props;
  const [size, setSize] = useState(imageSizes.get(url) ?? null);
  useEffect(() => {
    if (size) return;
    const img = new Image();
    img.onload = () => {
      imageSizes.set(url, [img.naturalWidth, img.naturalHeight]);
      setSize([img.naturalWidth, img.naturalHeight]);
    };
    img.src = url;
  }, [url]);
  if (!size) return null;
  // An SVG viewBox on the slice's rectangle scales just that part to the thumbnail. When the thumbnail's shape differs
  // from the slice's, "meet" letterboxes, and the letterbox would show the image around the viewBox (the neighbouring
  // slices), so a nested <svg> the size of the slice clips the image to it (an inner svg clips to its own viewport).
  const box = `${rect[0]} ${rect[1]} ${rect[2]} ${rect[3]}`;
  return (
    <svg class="asset-slice-thumb" viewBox={box} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <svg x={rect[0]} y={rect[1]} width={rect[2]} height={rect[3]} viewBox={box} overflow="hidden">
        <image href={url} width={size[0]} height={size[1]} style={{ imageRendering: "pixelated" }} />
      </svg>
    </svg>
  );
}

/** Renaming a tile in place (the editor's one rename field, ADR 0278): the name is selected without its extension, as file managers do. */
function RenameInput(props: { entry: string }) {
  const { entry } = props;
  const name = entryName(entry);
  return (
    <RenameField
      class="asset-rename"
      label={`New name for ${name}`}
      value={name}
      selectTo={isFolderEntry(entry) ? name.length : splitExtension(name)[0].length}
      onCommit={(value) => void renameTile(entry, value)}
      onCancel={() => (renamingAsset.value = null)}
    />
  );
}
