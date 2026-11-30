// The Packages screen (ADR 0351 §6; Wwise's SoundBank Manager, FMOD's Banks tab): the package list (left), the fixed
// panel with its Contents, Profiles and rules, and Report tabs, the package inspector (right) and History. Every edit is
// a step of `audio.json`'s document history (`applyEdit` over `openMixDocument`); the panels carry `data-asset-document`
// so Ctrl+Z and the History panel act on it. A package rename also rewrites `AudioPackageLoader` fields in scenes and
// prefabs, and a profile rename the sidecars choosing it, through the editor's project file edits. The model and the
// actions that reach past `audio.json` are `packagesScreen.ts` (ADR 0552); these panels render it.
import type { ComponentChildren } from "preact";
import { status } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { AUDIO_PROJECT_FILE } from "../../../engine/audio/project/types";
import { configOf } from "../../encoding/studioPlan";
import type { StudioPanel } from "../../shell/studioPanels";
import { openRoute } from "../../shell/studioServices";
import { historyPanel } from "../placeholder";
import { ContentsView, type SoundFigures } from "./ContentsView";
import { PackageInspectorView } from "./PackageInspectorView";
import { PackageListView } from "./PackageListView";
import {
  addToPackage, defsOf, deletePackage, lintPackageNames, looseAssets, packageList, packageView, removeFromPackage, removeInclude, setPreload, setShipsOn, setStrict, strictOf,
} from "./packagesModel";
import { addPackageSelected, addProfileSelected, convertNow, packagesScreen, renamePackageEverywhere, renameProfileEverywhere, reportFor, shownPackage, type PackagesScreen } from "./packagesScreen";
import { converting, packagesPlatform, packagesTab, selectedPackage, selectedProfile, type PackagesTab } from "./packagesState";
import { addRule, deleteProfile, moveRule, removeRule, rulePreview, setBudget, setDefaultProfile, setProfileKey, updateRule } from "./profilesModel";
import { ProfilesView, type ProfileScope } from "./ProfilesView";
import { ReportView } from "./ReportView";
import { persisted } from "../../../editor/preferences";
import "../samples/samples.css";
import "./packages.css";

const profileScope = persisted<ProfileScope>("myco.studio.packages.profileScope", "all");

function Doc(props: { children: ComponentChildren }) {
  return <div class="pk-doc" data-asset-document={AUDIO_PROJECT_FILE}>{props.children}</div>;
}

function noProject() {
  return <Panel bodyClass="studio-panel-body"><EmptyState compact title="No project" body="Open a project to define its packages." /></Panel>;
}

function ListPanel() {
  const s = packagesScreen();
  if (!s) return noProject();
  const rows = packageList(s.audio, s.project.files, s.deps, packagesPlatform.value);
  const selected = selectedPackage.value ?? rows[0]?.name ?? null;
  return (
    <Panel bodyClass="studio-panel-body">
      <Doc>
        <PackageListView
          rows={rows}
          selected={selected}
          platform={packagesPlatform.value}
          readOnly={s.readOnly}
          onSelect={(n) => (selectedPackage.value = n)}
          onAdd={() => addPackageSelected(s)}
          onRename={(from, to) => renamePackageEverywhere(s, from, to)}
          onDelete={(n) => s.commit(deletePackage(s.audio, n), `Delete package ${n}`)}
          onDropSound={(n, p) => s.commit(addToPackage(s.audio, n, p), `Add ${p} to ${n}`)}
        />
      </Doc>
    </Panel>
  );
}

const open = (path: string) => openRoute({ screen: path.toLowerCase().endsWith(".playlist.json") ? "playlists" : "samples", asset: path });

function ContentsTab(s: PackagesScreen) {
  const defs = defsOf(s.audio);
  const name = shownPackage(s);
  const view = name ? packageView(s.audio, name, s.project.files, s.deps) : null;
  const report = reportFor(s, packagesPlatform.value);
  const bySound = new Map(report.sounds.map((x) => [x.path, x]));
  const figures = (path: string): SoundFigures | null => {
    const x = bySound.get(path);
    return x ? { profile: x.profile, codec: x.codec, load: x.load, bytes: x.bytes, memoryBytes: x.memoryBytes, exact: report.exact } : null;
  };
  const refusal = (path: string) => {
    if (!view) return null;
    const r = removeFromPackage(s.audio, view.def.name, path, { files: s.project.files, deps: s.deps });
    return "refused" in r ? r.refused : null;
  };
  return (
    <ContentsView
      view={view}
      loose={looseAssets(s.audio, s.project.files, s.deps)}
      packages={defs.map((d) => d.name)}
      figures={figures}
      removeRefusal={refusal}
      readOnly={s.readOnly}
      onAdd={(pkg, p) => s.commit(addToPackage(s.audio, pkg, p), `Add ${p} to ${pkg}`)}
      onRemove={(pkg, p) => s.commit(removeFromPackage(s.audio, pkg, p, { files: s.project.files, deps: s.deps }), `Remove ${p} from ${pkg}`)}
      onRemoveInclude={(pkg, inc) => s.commit(removeInclude(s.audio, pkg, inc), `Remove ${inc} from ${pkg}`)}
      onOpen={open}
    />
  );
}

function ProfilesTab(s: PackagesScreen) {
  const config = configOf(s.audio);
  return (
    <ProfilesView
      config={config}
      previews={rulePreview(config, s.project.files)}
      selected={selectedProfile.value}
      scope={profileScope.value}
      readOnly={s.readOnly}
      onSelect={(n) => (selectedProfile.value = n)}
      onScope={(x) => (profileScope.value = x)}
      onAdd={() => addProfileSelected(s)}
      onRename={(from, to) => renameProfileEverywhere(s, from, to)}
      onDelete={(n) => s.commit(deleteProfile(s.audio, n), `Delete profile ${n}`)}
      onDefault={(n) => s.commit(setDefaultProfile(s.audio, n), n ? `Default profile ${n}` : "No default profile")}
      onKey={(profile, platform, key, value) => s.commit(setProfileKey(s.audio, profile, platform, key, value), `${value === undefined ? "Inherit" : "Set"} ${key} · ${profile}${platform ? ` · ${platform}` : ""}`)}
      onAddRule={(path, profile) => s.commit(addRule(s.audio, path, profile), `Add rule ${path}`)}
      onUpdateRule={(i, patch) => s.commit(updateRule(s.audio, i, patch), "Edit rule")}
      onMoveRule={(i, d) => s.commit(moveRule(s.audio, i, d), d < 0 ? "Move rule up" : "Move rule down")}
      onRemoveRule={(i) => s.commit(removeRule(s.audio, i), "Delete rule")}
    />
  );
}

function ReportTab(s: PackagesScreen) {
  const platform = packagesPlatform.value;
  const c = converting.value;
  return (
    <ReportView
      report={reportFor(s, platform)}
      platform={platform}
      converting={c && c.platform === platform ? { done: c.done, total: c.total } : null}
      readOnly={s.readOnly || c !== null}
      onPlatform={(p) => (packagesPlatform.value = p)}
      onConvert={() => convertNow(s, platform)}
      onCancel={() => converting.peek()?.abort.abort()}
      onBudget={(key, mb) => s.commit(setBudget(s.audio, platform, key, mb), `${key === "downloadMB" ? "Download" : "Memory"} budget · ${platform}`)}
    />
  );
}

const TABS: { id: PackagesTab; label: string }[] = [
  { id: "contents", label: "Contents" },
  { id: "profiles", label: "Profiles and rules" },
  { id: "report", label: "Report" },
];

function MainPanel() {
  const s = packagesScreen();
  if (!s) return noProject();
  const tab = packagesTab.value;
  const move = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    packagesTab.value = TABS[(i + step + TABS.length) % TABS.length]!.id;
  };
  return (
    <Panel bodyClass="studio-panel-body pk-main">
      <Doc>
        <div class="pk-tabs" role="tablist" aria-label="Packages views" onKeyDown={move}>
          {TABS.map((t) => (
            <button key={t.id} role="tab" id={`pk-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="pk-tabpanel" tabIndex={tab === t.id ? 0 : -1} class={tab === t.id ? "on" : undefined} onClick={() => (packagesTab.value = t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div id="pk-tabpanel" role="tabpanel" aria-labelledby={`pk-tab-${tab}`} class="pk-tabpanel">
          {tab === "contents" ? ContentsTab(s) : tab === "profiles" ? ProfilesTab(s) : ReportTab(s)}
        </div>
      </Doc>
    </Panel>
  );
}

function InspectorPanel() {
  const s = packagesScreen();
  if (!s) return noProject();
  const defs = defsOf(s.audio);
  const name = shownPackage(s);
  const def = defs.find((d) => d.name === name) ?? null;
  const platform = packagesPlatform.value;
  const report = def ? reportFor(s, platform) : null;
  return (
    <Panel class="pk-inspector-panel" bodyClass="smp-insp-body">
      <Doc>
        <PackageInspectorView
          def={def}
          platform={platform}
          figures={report?.packages.find((p) => p.name === def?.name) ?? null}
          exact={report?.exact ?? false}
          strict={strictOf(s.audio)}
          lint={lintPackageNames(s.project.scripts, defs.map((d) => d.name))}
          readOnly={s.readOnly}
          onPreload={(on) => def && s.commit(setPreload(s.audio, def.name, on), `${on ? "Preload" : "Don't preload"} ${def.name}`)}
          onShipsOn={(p, on) => def && s.commit(setShipsOn(s.audio, def.name, p, on), `${on ? "Ship" : "Don't ship"} ${def.name} on ${p}`)}
          onStrict={(on) => s.commit(setStrict(s.audio, on), on ? "Strict packages" : "Lenient packages")}
          onOpenScript={(path) => void (status.value = { kind: "info", text: `${path}: open it in the editor's Code panel to change the name.` })}
        />
      </Doc>
    </Panel>
  );
}

export const PACKAGES_PANELS: readonly StudioPanel[] = [
  { id: "packages-list", title: "Packages", dock: "left", view: () => <ListPanel /> },
  { id: "packages-main", title: "Package", dock: "fill", fixed: true, view: () => <MainPanel /> },
  { id: "packages-inspector", title: "Inspector", dock: "right", view: () => <InspectorPanel /> },
  historyPanel("packages"),
];
