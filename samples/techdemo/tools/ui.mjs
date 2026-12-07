// Builds the tech demo's game UI, interactive music and cinematics (milestone M7a, docs/design/techdemo/plan.md §1.11,
// §1.12, §2.2 stations 0 and 13, §2.3). Run by hand, never by the build, after tavern.mjs:
//
//   node samples/techdemo/tools/ui.mjs
//
// It writes:
// - string tables `ui` (every screen's text) and `tour` (the captions of stations 0, 1, 2, 3, 5, 10, 11 and 13; life.mjs
//   owns 6 and 7) in English, French and German, and `ui/creditList.ts`, the credits screen's list, from LICENSES.md's
//   third-party table;
// - the brass plaque prefab and a station node per built station (1, 2, 3, 4, 5, 6, 7, 10, 11): a `techdemo.Station`, a
//   world-space `UIView` (ui/Plaque.svelte) and the heavy parts the StationSystem switches by distance;
// - the input assets: the tour's action set, the free-roam context (Escape/Start pause, F3 stats) and the Cinematic
//   context (skip, play/pause);
// - the interactive music: procedurally generated stems (100 bpm, 8-bar loops) and `music/harbour.playlist.json`, a
//   Switch playlist (ADR 0343) on an `Area` parameter: exterior, market, tavern (a quiet bed under the tavern's diegetic
//   fiddle, which stays spatial) and finale; two stingers the timelines play; and the Voice bus ducking Music and
//   Ambience (audio.json). The plan's `harbour.music.json` predates ADR 0343: interactive music is a playlist now;
//   the build log says so;
// - `cinematics/flythrough.timeline.json` (about 3 minutes along the route: camera transform tracks, cuts between two
//   shot cameras by activation tracks, DoF focus, caption cues, stingers, markers naming each station) and
//   `cinematics/finale.timeline.json` (a pull-back at dusk: the sun's intensity and the exposure keyed, never the sun's
//   direction; lantern groups switching on west to east; a cue that opens the credits);
// - scene nodes with ids starting "u-" (re-running replaces them), the main camera's `Viewer`, the project's action set
//   entry, and its block of LICENSES.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { heightAt } from "./bay.mjs";
import { SAMPLE } from "./lib.mjs";
import { AUDIO_RATE, C, ID, Q, T, Tool, cube, cylinder, inst, n, placement, qRot, r3, ref, seeded, sphere, viewQ, wav, yawQ } from "./scenekit.mjs";

const tool = new Tool("ui", "u-");
const scene = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
const byId = new Map(scene.nodes.map((x) => [x.id, x]));
for (const need of ["camera", "sun", "t-tavern", "l-market-life"]) if (!byId.has(need)) throw new Error(`run the earlier tools first: the scene has no ${need}`);

// =====================================================================================================================
// Strings ([key, en, fr, de])
// =====================================================================================================================

function stringTable(stem, rows, note) {
  const keys = new Set();
  for (const [key] of rows) {
    if (keys.has(key)) throw new Error(`${stem}: ${key} twice`);
    keys.add(key);
  }
  tool.write(`strings/${stem}.strings.json`, { format: "myco.strings@1", language: "en", strings: rows.map(([key, en]) => ({ key, text: en })) }, note);
  for (const [col, code] of [[2, "fr"], [3, "de"]]) tool.write(`strings/${stem}.${code}.strings.json`, { format: "myco.translation@1", language: code, strings: Object.fromEntries(rows.map((r) => [r[0], { text: r[col], status: "translated", source: null }])) }, `${note} (${code})`);
}

stringTable("ui", [
  ["ui.title", "Golden Hour Harbour", "Port à l'heure dorée", "Hafen zur goldenen Stunde"],
  ["ui.subtitle", "A Myco Engine tech demo", "Une démo technique de Myco Engine", "Eine Technikdemo der Myco Engine"],
  ["ui.title.tour", "Watch the tour", "Regarder la visite", "Rundgang ansehen"],
  ["ui.title.explore", "Explore", "Explorer", "Erkunden"],
  ["ui.title.settings", "Settings", "Paramètres", "Einstellungen"],
  ["ui.title.credits", "Credits", "Crédits", "Mitwirkende"],
  ["ui.title.hint", "Escape pauses · F3 shows the stats", "Échap met en pause · F3 affiche les statistiques", "Esc pausiert · F3 zeigt die Statistik"],
  ["ui.loading.title", "Casting off…", "Larguez les amarres…", "Leinen los…"],
  ["ui.loading.settings", "Reading your settings", "Lecture de vos paramètres", "Einstellungen werden gelesen"],
  ["ui.loading.terrain", "Raising the cliffs", "Élévation des falaises", "Die Klippen entstehen"],
  ["ui.loading.warm", "Warming up the shaders", "Préchauffage des shaders", "Shader werden vorgewärmt"],
  ["ui.loading.ready", "Ready", "Prêt", "Bereit"],
  ["ui.pause.title", "Paused", "Pause", "Pause"],
  ["ui.pause.resume", "Resume", "Reprendre", "Weiter"],
  ["ui.pause.settings", "Settings", "Paramètres", "Einstellungen"],
  ["ui.pause.quit", "Back to the title", "Retour au titre", "Zurück zum Titel"],
  ["ui.pause.stations", "Go to a station", "Aller à une station", "Zu einer Station"],
  ["ui.settings.title", "Settings", "Paramètres", "Einstellungen"],
  ["ui.settings.tab.graphics", "Graphics", "Graphismes", "Grafik"],
  ["ui.settings.tab.audio", "Audio", "Audio", "Audio"],
  ["ui.settings.tab.language", "Language", "Langue", "Sprache"],
  ["ui.settings.tab.controls", "Controls", "Commandes", "Steuerung"],
  ["ui.settings.tab.accessibility", "Accessibility", "Accessibilité", "Barrierefreiheit"],
  ["ui.settings.back", "Back", "Retour", "Zurück"],
  ["ui.settings.tier", "Quality tier", "Niveau de qualité", "Qualitätsstufe"],
  ["ui.settings.effects", "Effects", "Effets", "Effekte"],
  ["ui.settings.effect.bloom", "Bloom", "Halo lumineux", "Bloom"],
  ["ui.settings.effect.ao", "Ambient occlusion", "Occlusion ambiante", "Umgebungsverdeckung"],
  ["ui.settings.effect.ssr", "Screen-space reflections", "Réflexions en espace écran", "Bildschirmraum-Reflexionen"],
  ["ui.settings.effect.ssgi", "Screen-space global illumination", "Illumination globale en espace écran", "Globale Beleuchtung im Bildschirmraum"],
  ["ui.settings.effect.dof", "Depth of field", "Profondeur de champ", "Tiefenschärfe"],
  ["ui.settings.effect.motionBlur", "Motion blur", "Flou de mouvement", "Bewegungsunschärfe"],
  ["ui.settings.effect.volumetricFog", "Volumetric fog", "Brouillard volumétrique", "Volumetrischer Nebel"],
  ["ui.settings.effect.offByTier", "(off at this tier)", "(désactivé à ce niveau)", "(auf dieser Stufe aus)"],
  ["ui.settings.bus.Master", "Master", "Général", "Gesamt"],
  ["ui.settings.bus.Music", "Music", "Musique", "Musik"],
  ["ui.settings.bus.Ambience", "Ambience", "Ambiance", "Atmosphäre"],
  ["ui.settings.bus.SFX", "Sound effects", "Effets sonores", "Soundeffekte"],
  ["ui.settings.bus.Voice", "Voices", "Voix", "Stimmen"],
  ["ui.settings.bus.UI", "Interface", "Interface", "Oberfläche"],
  ["ui.settings.language", "Language", "Langue", "Sprache"],
  ["ui.settings.subtitles.size", "Subtitle size", "Taille des sous-titres", "Untertitelgröße"],
  ["ui.settings.subtitles.size.small", "Small", "Petite", "Klein"],
  ["ui.settings.subtitles.size.medium", "Medium", "Moyenne", "Mittel"],
  ["ui.settings.subtitles.size.large", "Large", "Grande", "Groß"],
  ["ui.settings.subtitles.size.extraLarge", "Extra large", "Très grande", "Sehr groß"],
  ["ui.settings.subtitles.background", "Subtitle background", "Fond des sous-titres", "Untertitelhintergrund"],
  ["ui.settings.reducedMotion", "Reduce motion", "Réduire les animations", "Bewegung reduzieren"],
  ["ui.settings.controls.note", "Choose a binding, then press the new key or button. Save keeps your changes.", "Choisissez une commande, puis appuyez sur la nouvelle touche ou le nouveau bouton. Enregistrer conserve vos changements.", "Wähle eine Belegung und drücke dann die neue Taste. Speichern behält deine Änderungen."],
  ["ui.controls.title", "Controls", "Commandes", "Steuerung"],
  ["ui.controls.action.tourPause", "Pause", "Pause", "Pause"],
  ["ui.controls.action.tourStats", "Show the stats", "Afficher les statistiques", "Statistik zeigen"],
  ["ui.controls.action.tourSkip", "Skip the tour", "Passer la visite", "Rundgang überspringen"],
  ["ui.controls.action.tourPlayPause", "Pause or play the tour", "Pause ou lecture de la visite", "Rundgang anhalten oder fortsetzen"],
  ["ui.controls.action.throwCrate", "Throw a crate", "Lancer une caisse", "Kiste werfen"],
  ["ui.controls.action.swingCrane", "Swing the crane", "Faire pivoter la grue", "Kran schwenken"],
  ["ui.caption.adrs", "Decision records: {adrs}", "Décisions d'architecture : {adrs}", "Architekturentscheidungen: {adrs}"],
  ["ui.plaque.station", "Station {index}", "Station {index}", "Station {index}"],
  ["ui.plaque.adrs", "ADR {adrs}", "ADR {adrs}", "ADR {adrs}"],
  ["ui.credits.title", "Credits", "Crédits", "Mitwirkende"],
  ["ui.credits.engine", "Engine", "Moteur", "Engine"],
  ["ui.credits.art", "Attribution", "Attribution", "Namensnennung"],
  ["ui.credits.cc0", "Art (CC0, credited with thanks)", "Ressources (CC0, créditées avec gratitude)", "Grafik (CC0, dankend genannt)"],
  ["ui.credits.generated", "Music, sounds, terrain and buildings were generated for this sample (CC0).", "La musique, les sons, le terrain et les bâtiments ont été générés pour cet exemple (CC0).", "Musik, Klänge, Gelände und Gebäude wurden für dieses Beispiel erzeugt (CC0)."],
  ["ui.credits.back", "Back", "Retour", "Zurück"],
  ["ui.stats.title", "Stats", "Statistiques", "Statistik"],
  ["ui.stats.frame", "{ms} ms · {fps} fps", "{ms} ms · {fps} i/s", "{ms} ms · {fps} fps"],
  ["ui.stats.tier", "Tier: {tier}", "Niveau : {tier}", "Stufe: {tier}"],
  ["ui.stats.station", "Station {index}: {name}", "Station {index} : {name}", "Station {index}: {name}"],
  ["ui.stats.none", "No station nearby", "Aucune station à proximité", "Keine Station in der Nähe"],
], "the game UI's text (every screen)");

stringTable("tour", [
  ["station.0.name", "The Bay from Above", "La baie vue d'en haut", "Die Bucht von oben"],
  ["station.0.features", "Sky, clouds and water behind the Svelte title screen; the screen stack; the Exterior music segment; load progress.", "Ciel, nuages et eau derrière l'écran titre en Svelte ; la pile d'écrans ; le segment musical Extérieur ; la progression du chargement.", "Himmel, Wolken und Wasser hinter dem Svelte-Titelbildschirm; der Bildschirmstapel; das Musiksegment Außen; der Ladefortschritt."],
  ["station.1.name", "Bay Overview", "Vue d'ensemble de la baie", "Überblick über die Bucht"],
  ["station.1.features", "Procedural golden-hour sky, volumetric clouds, sun with cascaded shadows, height and volumetric fog, terrain, LOD and occlusion of the far village, auto exposure.", "Ciel procédural à l'heure dorée, nuages volumétriques, soleil avec ombres en cascade, brouillard de hauteur et volumétrique, terrain, LOD et occultation du village lointain, exposition automatique.", "Prozeduraler Himmel zur goldenen Stunde, volumetrische Wolken, Sonne mit kaskadierten Schatten, Höhen- und Volumennebel, Gelände, LOD und Verdeckung des fernen Dorfs, automatische Belichtung."],
  ["station.2.name", "Boats on the Water", "Bateaux sur l'eau", "Boote auf dem Wasser"],
  ["station.2.features", "Gerstner water, shoreline surf from the depth map, GPU wakes with hull footprints, buoyancy, impact spray.", "Eau de Gerstner, ressac côtier issu de la carte de profondeur, sillages GPU avec empreintes de coque, flottabilité, gerbes d'impact.", "Gerstner-Wasser, Brandung aus der Tiefenkarte, GPU-Kielwasser mit Rumpfabdrücken, Auftrieb, Aufprallgischt."],
  ["station.3.name", "The Pier", "La jetée", "Der Steg"],
  ["station.3.features", "Instanced modular pier, ropes and bunting as lines, decals, clustered lantern lights, gull trails, spatial audio.", "Jetée modulaire instanciée, cordages et fanions en lignes, décalcomanies, lanternes en éclairage groupé, traînées de mouettes, audio spatial.", "Instanzierter modularer Steg, Seile und Wimpel als Linien, Decals, geclusterte Laternenlichter, Möwenspuren, räumlicher Klang."],
  ["station.4.name", "The Character Study", "L'étude de personnage", "Die Charakterstudie"],
  ["station.4.features", "A stand-in for the fisherman until his head is chosen: the marble bust, a skin bust (subsurface scattering, translucent ears, dual-lobe specular), eyes (cornea refraction, iris depth, limbal ring) and a tuft of hair cards (two shifted highlights, backlit glow, hashed alpha), lit by a fill area light with contact shadows.", "En attendant la tête du pêcheur : le buste de marbre, un buste en peau (diffusion sous-surfacique, oreilles translucides, double lobe spéculaire), des yeux (réfraction de la cornée, profondeur de l'iris, anneau limbique) et une mèche de cartes de cheveux (deux reflets décalés, lueur en contre-jour, alpha haché), sous une lumière d'appoint surfacique avec ombres de contact.", "Ein Platzhalter für den Fischer, bis sein Kopf gewählt ist: die Marmorbüste, eine Hautbüste (Subsurface-Streuung, durchscheinende Ohren, zweilappiges Glanzlicht), Augen (Hornhautbrechung, Iristiefe, Limbusring) und ein Büschel Haarkarten (zwei verschobene Glanzlichter, Gegenlichtschimmer, gehashtes Alpha), von einem Flächen-Fülllicht mit Kontaktschatten beleuchtet."],
  ["station.5.name", "Cargo Yard", "Le parc à marchandises", "Der Frachthof"],
  ["station.5.features", "Rigid bodies, hinge, rope, ball, slider and spring joints, a ragdoll that gets up, trigger events, camera shake. F throws a crate, G swings the crane.", "Corps rigides, liaisons pivot, corde, rotule, glissière et ressort, un pantin qui se relève, déclencheurs, tremblement de caméra. F lance une caisse, G fait pivoter la grue.", "Starrkörper, Scharnier-, Seil-, Kugel-, Schiebe- und Federgelenke, eine Ragdoll, die wieder aufsteht, Trigger, Kamerawackeln. F wirft eine Kiste, G schwenkt den Kran."],
  ["station.10.name", "Clifftop Meadow", "La prairie de la falaise", "Die Klippenwiese"],
  ["station.10.features", "Terrain splat layers and triplanar cliffs, instanced trees with LOD crossfade, occlusion behind the headland.", "Couches de terrain et falaises triplanaires, arbres instanciés avec fondu de LOD, occultation derrière le promontoire.", "Geländeschichten und triplanare Klippen, instanzierte Bäume mit LOD-Überblendung, Verdeckung hinter der Landzunge."],
  ["station.11.name", "Curio Shop Window", "La vitrine du cabinet de curiosités", "Das Schaufenster des Kuriositätenladens"],
  ["station.11.features", "Material gallery: clear coat, sheen, transmission, iridescence, anisotropy, a reflection probe.", "Galerie de matériaux : vernis, lustre, transmission, irisation, anisotropie, une sonde de réflexion.", "Materialgalerie: Klarlack, Glanz, Transmission, Irisieren, Anisotropie, eine Reflexionssonde."],
  ["station.13.name", "Finale", "Finale", "Finale"],
  ["station.13.features", "A timeline pulls back at dusk: lantern groups light in sequence, the sun dims, the Finale music stem plays and a marker opens the credits.", "Une timeline recule au crépuscule : les groupes de lanternes s'allument tour à tour, le soleil baisse, le thème final joue et un repère ouvre les crédits.", "Eine Timeline fährt in der Dämmerung zurück: Laternengruppen gehen nacheinander an, die Sonne wird schwächer, das Finale-Thema spielt und ein Marker öffnet den Abspann."],
], "station captions (stations 0, 1, 2, 3, 4, 5, 10, 11 and 13)");

// =====================================================================================================================
// Credits (ui/creditList.ts, from LICENSES.md's third-party table)
// =====================================================================================================================

{
  const text = readFileSync(join(SAMPLE, "LICENSES.md"), "utf8");
  const block = text.slice(text.indexOf("<!-- prepare-assets:begin -->"), text.indexOf("<!-- prepare-assets:end -->"));
  const credits = new Map();
  for (const line of block.split("\n")) {
    const m = /^\| `[^`]+` \| \[([^\]]+)\]\(([^)]+)\) \(([^)]+)\) \| ([^|]+) \| ([^|]+) \|/.exec(line);
    if (!m) continue;
    const [, title, url, site, author, licence] = m;
    if (credits.has(title)) continue;
    credits.set(title, { title: `${title} (${site.trim()})`, author: author.trim(), licence: licence.trim().replace(/ \(attribution required\)/, ""), source: url, attribution: !/CC0/.test(licence) });
  }
  if (![...credits.values()].some((c) => c.attribution && /Rigged Figure/.test(c.title))) throw new Error("LICENSES.md: the Rigged Figure (CC BY 4.0) is missing");
  const rows = [...credits.values()].map((c) => `  { title: ${JSON.stringify(c.title)}, author: ${JSON.stringify(c.author)}, licence: ${JSON.stringify(c.licence)}, source: ${JSON.stringify(c.source)}, attribution: ${c.attribution} },`);
  tool.write("ui/creditList.ts", [
    "// The credits screen's list (ui/Credits.svelte): every third-party source of LICENSES.md, written by tools/ui.mjs",
    "// from its third-party table. Don't edit by hand: run the tool again after prepare-assets.mjs.",
    "",
    "/** A third-party source: what it is, who made it, its licence and where it's from; `attribution` when the licence asks for it. */",
    "export interface Credit {",
    "  readonly title: string;",
    "  readonly author: string;",
    "  readonly licence: string;",
    "  readonly source: string;",
    "  readonly attribution: boolean;",
    "}",
    "",
    "export const CREDITS: readonly Credit[] = [",
    ...rows,
    "];",
    "",
  ].join("\n"), "the credits screen's list");
}

// =====================================================================================================================
// Materials and prefabs
// =====================================================================================================================

const M = {
  brass: tool.material("plaque_brass", { pbr: "Metal049A", color: "#c9973f" }),
  post: tool.material("plaque_post", { pbr: "Wood098", color: "#4a3324", tiling: [1, 3] }),
  glow: tool.material("dusk_lantern_glow", { color: "#ffe2b0", roughness: 1, emission: "#ffb060", emissionIntensity: 10 }),
  iron: tool.material("dusk_lantern_iron", { color: "#2c2622", roughness: 0.6, metalness: 0.8 }),
};

// The plaque: a brass plate on a wooden post. Its node's origin is the plate's centre; the station node above it holds
// the world-space view, which faces the node's +Z, so the plate sits just behind it.
const PLATE_HEIGHT = 1.35;
const plaque = tool.prefab("stations/plaque", [
  n("plaque", "Plaque", null, [T()]),
  n("post", "Post", "plaque", [T([0, -PLATE_HEIGHT / 2, -0.07], ID, [0.09, PLATE_HEIGHT, 0.09]), cylinder(M.post)]),
  n("plate", "Plate", "plaque", [T([0, 0, -0.03], ID, [1.3, 0.76, 0.04]), cube(M.brass)]),
  n("cap", "Cap", "plaque", [T([0, 0.4, -0.03], ID, [1.36, 0.05, 0.08]), cube(M.brass)]),
], "a station's brass plaque (the plate behind its world-space view)");

// A dusk lantern for the finale: a glowing globe in an iron cap, and its point light.
const lantern = tool.prefab("stations/dusk_lantern", [
  n("lantern", "Dusk Lantern", null, [T()]),
  n("globe", "Globe", "lantern", [T([0, 0, 0], ID, 0.24), sphere(M.glow)]),
  n("cap", "Cap", "lantern", [T([0, 0.15, 0], ID, [0.18, 0.06, 0.18]), cylinder(M.iron)]),
  n("light", "Dusk Light", "lantern", [T(), C("engine.Light", { type: "point", unit: "lumen", intensity: 320, color: [1, 0.7, 0.4, 1], range: 9 })]),
], "a finale lantern (emissive globe and point light)");

// =====================================================================================================================
// Input
// =====================================================================================================================

const ACTION_SET = tool.write("input/tour.actions.json", {
  id: "techdemo.TourInput",
  actions: ["tourPause", "tourStats", "tourSkip", "tourPlayPause"].map((name) => ({ name, type: "button" })),
}, "the tour's action set (pause, stats, skip, play/pause)");
const FREEROAM = tool.write("input/freeroam.input.json", {
  name: "freeroam",
  mappings: [
    { action: "tourPause", control: "<Keyboard>/escape" },
    { action: "tourPause", control: "<Gamepad>/start" },
    { action: "tourStats", control: "<Keyboard>/f3" },
    { action: "tourStats", control: "<Gamepad>/select" },
  ],
}, "free roam's input context: pause, the stats overlay");
const CINEMATIC = tool.write("input/cinematic.input.json", {
  name: "cinematic",
  mappings: [
    { action: "tourSkip", control: "<Keyboard>/escape" },
    { action: "tourSkip", control: "<Gamepad>/buttonEast" },
    { action: "tourPlayPause", control: "<Keyboard>/space" },
    { action: "tourPlayPause", control: "<Gamepad>/start" },
    { action: "tourStats", control: "<Keyboard>/f3" },
  ],
}, "the Cinematic input context (ADR 0336): skip the tour, pause or play it");

// =====================================================================================================================
// Music: generated stems, the Switch playlist, the stingers (100 bpm, 4/4, 8-bar loops)
// =====================================================================================================================

const BPM = 100, BEAT = 60 / BPM, BAR = 4 * BEAT, BARS = 8, LOOP = BARS * BAR;
const N = Math.round(LOOP * AUDIO_RATE);
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
// D, B minor, G, A: two bars each. [root, third, fifth] as MIDI notes.
const CHORDS = [[50, 54, 57], [47, 50, 54], [43, 47, 50], [45, 49, 52]];
const chordAt = (bar) => CHORDS[Math.floor(bar / 2) % CHORDS.length];

/**
 * Add a note into `out` (wrapping past the end, so a loop's tails ring into its start): additive partials (`partials`:
 * [ratio, gain]), an attack, an exponential decay (`tau` seconds; 0 sustains) and a release, with optional vibrato.
 */
function note(out, start, dur, freq, gain, { partials = [[1, 1]], attack = 0.01, tau = 0, release = 0.2, vibrato = 0, rate = 5, detune = 0 } = {}) {
  const len = Math.floor((dur + release) * AUDIO_RATE), first = Math.floor(start * AUDIO_RATE), loop = out.length;
  const phases = partials.map(() => 0);
  for (let i = 0; i < len; i++) {
    const t = i / AUDIO_RATE;
    let env = Math.min(1, t / attack);
    if (tau > 0) env *= Math.exp(-t / tau);
    if (t > dur) env *= Math.max(0, 1 - (t - dur) / release);
    if (env < 1e-5 && t > attack) continue;
    const f = freq * (1 + detune) * (1 + vibrato * Math.sin(2 * Math.PI * rate * t));
    let v = 0;
    for (let p = 0; p < partials.length; p++) {
      phases[p] += (2 * Math.PI * f * partials[p][0]) / AUDIO_RATE;
      v += partials[p][1] * Math.sin(phases[p]);
    }
    out[(first + i) % loop] += gain * env * v;
  }
}

const PAD = [[1, 1], [2, 0.45], [3, 0.25], [4, 0.15], [5, 0.08]];
const STRINGS = [[1, 1], [2, 0.6], [3, 0.42], [4, 0.3], [5, 0.22], [6, 0.15], [7, 0.1]];
const PLUCK = [[1, 1], [2, 0.55], [3, 0.25], [4, 0.12]];
const BELL = [[1, 1], [2.76, 0.5], [5.4, 0.25], [8.93, 0.12]];

const stem = (fill) => {
  const out = new Float32Array(N);
  fill(out);
  return out;
};
const stems = {
  ext_pad: stem((out) => {
    for (let bar = 0; bar < BARS; bar += 2) {
      const [r, third, fifth] = chordAt(bar);
      for (const m of [r, fifth, r + 12, third + 12]) for (const d of [-0.003, 0.003]) note(out, bar * BAR, 2 * BAR, mtof(m), 0.25, { partials: PAD, attack: 1.2, release: 1.4, detune: d });
    }
  }),
  ext_harp: stem((out) => {
    const pattern = [0, 1, 2, 3, 2, 1, 2, 3];
    for (let bar = 0; bar < BARS; bar++) {
      const [r, third, fifth] = chordAt(bar);
      const tones = [r + 12, third + 12, fifth + 12, r + 24];
      for (let e = 0; e < 8; e++) note(out, bar * BAR + (e * BEAT) / 2, 0.2, mtof(tones[pattern[e]]), e % 2 ? 0.6 : 0.8, { partials: PLUCK, tau: 0.45, release: 0.9 });
    }
  }),
  mkt_pulse: stem((out) => {
    const rand = seeded(606);
    for (let bar = 0; bar < BARS; bar++) {
      const [r] = chordAt(bar);
      for (let beat = 0; beat < 4; beat++) {
        const t0 = bar * BAR + beat * BEAT;
        // A frame drum on beats 1 and 3: a falling sine.
        if (beat % 2 === 0) {
          const first = Math.floor(t0 * AUDIO_RATE);
          let phase = 0;
          for (let i = 0; i < 0.35 * AUDIO_RATE; i++) {
            const t = i / AUDIO_RATE;
            phase += (2 * Math.PI * (55 + 70 * Math.exp(-t / 0.04))) / AUDIO_RATE;
            out[(first + i) % N] += 1.2 * Math.exp(-t / 0.12) * Math.sin(phase);
          }
        }
        // A bass pluck on the root, and a shaker on every eighth.
        if (beat === 0 || beat === 2) note(out, t0, 0.3, mtof(r - 12), 0.7, { partials: PLUCK, tau: 0.3, release: 0.3 });
        for (let e = 0; e < 2; e++) {
          const first = Math.floor((t0 + (e * BEAT) / 2) * AUDIO_RATE);
          let prev = 0;
          for (let i = 0; i < 0.07 * AUDIO_RATE; i++) {
            const x = rand() * 2 - 1, hp = x - prev;
            prev = x;
            out[(first + i) % N] += (e ? 0.12 : 0.2) * Math.exp(-i / AUDIO_RATE / 0.02) * hp;
          }
        }
      }
    }
  }),
  mkt_whistle: stem((out) => {
    // A penny-whistle tune on the D major pentatonic: [beat, beats, MIDI note].
    const tune = [
      [0, 1, 74], [1, 0.5, 76], [1.5, 0.5, 78], [2, 1, 81], [3, 1, 78], [4, 1.5, 76], [5.5, 0.5, 74], [6, 2, 71],
      [8, 1, 71], [9, 0.5, 74], [9.5, 0.5, 76], [10, 1, 78], [11, 1, 76], [12, 1.5, 74], [13.5, 0.5, 71], [14, 2, 69],
      [16, 1, 67], [17, 0.5, 71], [17.5, 0.5, 74], [18, 1, 79], [19, 1, 78], [20, 1.5, 76], [21.5, 0.5, 74], [22, 2, 71],
      [24, 1, 69], [25, 0.5, 73], [25.5, 0.5, 76], [26, 1, 81], [27, 1, 79], [28, 1, 78], [29, 1, 76], [30, 2, 74],
    ];
    const rand = seeded(77);
    for (const [beat, beats, m] of tune) {
      note(out, beat * BEAT, beats * BEAT * 0.92, mtof(m), 0.5, { partials: [[1, 1], [2, 0.08], [3, 0.04]], attack: 0.04, release: 0.08, vibrato: 0.004, rate: 5.5 });
      const first = Math.floor(beat * BEAT * AUDIO_RATE);
      for (let i = 0; i < 0.05 * AUDIO_RATE; i++) out[(first + i) % N] += 0.04 * (rand() * 2 - 1) * (1 - i / (0.05 * AUDIO_RATE));
    }
  }),
  tav_drone: stem((out) => {
    for (const m of [38, 45, 50]) note(out, 0, LOOP, mtof(m), m === 50 ? 0.3 : 0.6, { partials: PAD, attack: 0.01, release: 0.001, vibrato: 0.002, rate: 0.4 });
  }),
  fin_strings: stem((out) => {
    for (let bar = 0; bar < BARS; bar += 2) {
      const [r, third, fifth] = chordAt(bar);
      for (const m of [r + 12, fifth + 12, r + 24, third + 24]) note(out, bar * BAR, 2 * BAR, mtof(m), 0.22, { partials: STRINGS, attack: 1.5, release: 1.5, vibrato: 0.003, rate: 5.5 });
    }
  }),
  fin_bells: stem((out) => {
    for (let bar = 0; bar < BARS; bar++) {
      const [r, third, fifth] = chordAt(bar);
      note(out, bar * BAR, 0.1, mtof([r, third, fifth, r + 12][bar % 4] + 24), 0.5, { partials: BELL, tau: 1.4, release: 2.2 });
    }
  }),
};
const PEAK = { ext_pad: 0.45, ext_harp: 0.4, mkt_pulse: 0.5, mkt_whistle: 0.35, tav_drone: 0.3, fin_strings: 0.45, fin_bells: 0.35 };
const stemPath = {};
for (const [name, samples] of Object.entries(stems)) stemPath[name] = tool.write(`music/${name}.wav`, wav(samples, PEAK[name]), `music stem (generated: ${BPM} bpm, ${BARS} bars)`);

// The stingers the timelines play: a bell arpeggio at each station's cut, a swell into the finale.
{
  const chime = new Float32Array(Math.round(2.6 * AUDIO_RATE));
  [74, 78, 81, 86].forEach((m, i) => note(chime, i * 0.12, 0.1, mtof(m), 0.5, { partials: BELL, tau: 0.8, release: 1.6 }));
  stemPath.chime = tool.write("music/stinger_chime.wav", wav(chime, 0.4), "stinger (generated): a bell arpeggio");
  const swell = new Float32Array(Math.round(3.4 * AUDIO_RATE));
  for (const m of [50, 57, 62, 66]) note(swell, 0, 2.6, mtof(m), 0.25, { partials: STRINGS, attack: 2.4, release: 0.8, vibrato: 0.003 });
  const rand = seeded(13);
  for (let i = 0; i < 2.6 * AUDIO_RATE; i++) swell[i] += 0.05 * (i / (2.6 * AUDIO_RATE)) ** 2 * (rand() * 2 - 1);
  stemPath.swell = tool.write("music/stinger_swell.wav", wav(swell, 0.45), "stinger (generated): a string swell");
}
const STINGER = {
  chime: tool.write("music/chime.playlist.json", { format: "myco.playlist@1", type: "clip", output: "Music", playback: { plays: "oneShot", maxInstances: 2, priority: 180 }, entries: [{ sample: stemPath.chime }] }, "the station stinger (a Clip playlist)"),
  swell: tool.write("music/swell.playlist.json", { format: "myco.playlist@1", type: "clip", output: "Music", playback: { plays: "oneShot", maxInstances: 1, priority: 180 }, entries: [{ sample: stemPath.swell }] }, "the finale stinger (a Clip playlist)"),
};

/** A looping sequence entry of the Switch: its stems as tracks, `[name, volume dB]`. */
const segment = (tracks) => ({
  embedded: {
    type: "sequence",
    entries: [],
    sequence: {
      length: r3(LOOP),
      tempo: { bpm: BPM, meter: "4/4" },
      tracks: tracks.map(([name, volume], i) => ({ id: `t${i + 1}`, name, kind: "audio", color: i + 1, ...(volume ? { volume } : {}), clips: [{ id: `t${i + 1}c1`, sample: stemPath[name], at: 0, length: r3(LOOP), sync: true }] })),
      loops: [{ id: "loop", start: 0, end: r3(LOOP), active: "always", exit: "finish", exitFadeMs: 0, reentry: "ignore" }],
      markers: [{ id: "m1", name: "entry", at: 0, type: "exit" }, { id: "m2", name: "exit", at: r3(LOOP), type: "exit" }],
    },
  },
});
const AREAS = ["exterior", "market", "tavern", "finale"];
const MUSIC = tool.write("music/harbour.playlist.json", {
  format: "myco.playlist@1",
  type: "switch",
  output: "Music",
  note: "The harbour's interactive music (plan §2.3): the Area parameter follows the station the camera is near (scripts/systems/presentation.ts). The tavern's segment is a quiet bed under the fiddler's spatial jig.",
  playback: { plays: "untilStopped", maxInstances: 1, priority: 200 },
  parameters: [{ name: "Area", labels: AREAS, default: "exterior" }],
  entries: [
    segment([["ext_pad", 0], ["ext_harp", -3]]),
    segment([["ext_pad", -4], ["ext_harp", -9], ["mkt_pulse", -2], ["mkt_whistle", -3]]),
    segment([["tav_drone", -8]]),
    segment([["fin_strings", 0], ["fin_bells", -4], ["ext_pad", -6]]),
  ],
  switch: {
    parameter: "Area",
    map: Object.fromEntries(AREAS.map((a, i) => [a, i])),
    onChange: { when: "bar", how: "crossfade", length: { beats: 4 } },
    rules: [
      { from: "*", to: "finale", when: "bar", how: "crossfade", length: { beats: 8 } },
      { from: "exterior", to: "tavern", when: "beat", how: "crossfade", length: { beats: 2 } },
    ],
  },
}, "the interactive music: a Switch playlist on the Area parameter (ADR 0343)");

// The Voice bus ducks Music and Ambience (plan §2.3).
{
  const path = join(SAMPLE, "audio.json");
  const audio = JSON.parse(readFileSync(path, "utf8"));
  const duck = (target, amountDb) => ({ target, trigger: "Voice", mode: "presence", detector: "rms", thresholdDb: -36, amountDb, attackMs: 60, releaseMs: 700, enabled: true });
  audio.ducking = [...(audio.ducking ?? []).filter((d) => d.trigger !== "Voice"), duck("Music", -8), duck("Ambience", -5)];
  writeFileSync(path, JSON.stringify(audio, null, 2) + "\n");
}

// =====================================================================================================================
// Stations: plaques with world-space views, and what they switch
// =====================================================================================================================

const pose = (id) => {
  const node = byId.get(id);
  if (!node) throw new Error(`no viewpoint ${id}`);
  return placement(node);
};
const yawTo = (from, to) => (Math.atan2(to[0] - from[0], to[2] - from[2]) * 180) / Math.PI;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// [index, view id, plaque base [x, ground y or null, z], yaw (null: face the view), ADRs, music, heavy node ids]
const STATIONS = [
  [1, "station-1", [52, null, -136], null, "0112, 0689, 0542, 0543, 0079", "exterior", []],
  [2, "v-station-2", [-18, 1.8, 13.2], null, "0072, 0459, 0663, 0665", "exterior", []],
  [3, "v-station-3", [20, 1.8, 13.2], null, "0396, 0395, 0688, 0347", "exterior", []],
  [4, "c-station-4", [-64.6, 1.75, 12.9], 180, "0691, 0688, 0685", "exterior", []],
  [5, "v-station-5", [30, 3.0, -18], null, "0092, 0375, 0336", "exterior", []],
  [6, "v-station-6", [55, 7.7, 8], null, "0057, 0671, 0065, 0355, 0357", "market", ["l-brazier", "l-fish-stall", "l-vendor-fish", "l-vendor-fruit"]],
  [7, "t-station-7", [48.5, null, -20], 0, "0687, 0688, 0079, 0347", "tavern", ["t-fiddler"]],
  [10, "station-10", [-48, null, 196], null, "0689, 0542, 0543", "exterior", []],
  [11, "v-station-11", [41, null, 31], null, "0043, 0052, 0118", "exterior", []],
];
const HEAVY_RADIUS = { 6: 70, 7: 40 };

const add = (node) => tool.add(node);
add(n("u-stations", "Stations", null, [T()]));
const stationNodes = [];
const stationPlates = {};
for (const [index, viewId, [x, y, z], yaw, adrs, music, heavy] of STATIONS) {
  for (const h of heavy) if (!byId.has(h)) throw new Error(`station ${index}: no node ${h}`);
  const at = [x, r3((y ?? heightAt(x, z)) + PLATE_HEIGHT), z];
  const view = pose(viewId).pos;
  const captionRadius = Math.max(12, Math.ceil(dist(at, view) + 6));
  const id = `u-station-${index}`;
  stationNodes.push(id);
  stationPlates[index] = at;
  add(n(id, `Station ${index} Plaque`, "u-stations", [
    T(at, yawQ(yaw ?? yawTo(at, view))),
    C("techdemo.Station", { index, name: `station.${index}.name`, features: `station.${index}.features`, adrs, view: ref(viewId), captionRadius, heavyRadius: HEAVY_RADIUS[index] ?? captionRadius * 2, heavy: heavy.map(ref), music, near: false, heavyOn: true }),
    C("engine.UIView", { component: "asset:ui/Plaque.svelte", mode: "world", referenceResolution: [600, 340], pixelSize: 0.002, maxUpdateRate: 4, dataProps: { station: "techdemo.Station" } }),
  ]));
  add(inst(`u-plaque-${index}`, "Plaque", plaque, id, [0, 0, 0]));
}

// =====================================================================================================================
// Cameras: station 0's title shot, the fly-through's two shot cameras, the finale's
// =====================================================================================================================

const mainCamera = byId.get("camera");
const mainPost = mainCamera.components.find((c) => c.type === "engine.PostProcessing").data;
const cameraComponents = (priority, post = {}) => [
  C("engine.Camera", { projection: "perspective", fieldOfView: 50, near: 0.3, far: 6000, occlusionCulling: true }),
  C("engine.PostProcessing", { ...mainPost, ...post }),
  C("techdemo.Viewer", { priority }),
];
/** A camera rotation looking from `from` at `to` (cameras look along +Z). */
const lookQ = (from, to) => viewQ(yawTo(from, to), (Math.atan2(to[1] - from[1], Math.hypot(to[0] - from[0], to[2] - from[2])) * 180) / Math.PI);

// Station 0: high over the bay's south-east, the village and the pier below in the low sun.
const TITLE_FROM = [150, 70, -140], TITLE_AT = [25, 5, 5];
add(n("u-title-cam", "Station 0: Title Camera", null, [T(TITLE_FROM, lookQ(TITLE_FROM, TITLE_AT)), ...cameraComponents(1)], { active: false }));

// =====================================================================================================================
// The fly-through
// =====================================================================================================================

const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const lerp3 = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
const smooth = (u) => u * u * (3 - 2 * u);
/** Keep a camera point above the ground (and the sea). */
const aboveGround = (p) => [p[0], Math.max(p[1], Math.max(heightAt(p[0], p[2]), 0) + 1.6), p[2]];

// Each shot dollies toward its station's viewpoint: [look distance, back, side, rise] in metres.
const SHOT = { 1: [150, 40, 25, 10], 2: [35, 12, -8, 2], 3: [25, 10, 6, 2], 4: [4.6, 4, 1.5, 0.3], 5: [15, 8, -5, 3], 6: [20, 10, 6, 3], 7: [8, 0, -1.6, 0], 10: [40, 15, 10, 5], 11: [6, 5, 3, 0.5] };
const SHOT_LENGTH = 22, SAMPLE_STEP = 2;
const FLY_LENGTH = STATIONS.length * SHOT_LENGTH + 2;
const shots = STATIONS.map(([index, viewId], i) => {
  const { pos, rot } = pose(viewId);
  const fwd = qRot(rot, [0, 0, 1]);
  const flat = Math.hypot(fwd[0], fwd[2]) || 1;
  const right = [fwd[2] / flat, 0, -fwd[0] / flat];
  const [look, back, side, rise] = SHOT[index];
  const target = add3(pos, scale3(fwd, look));
  const from = aboveGround(add3(add3(add3(pos, scale3(fwd, -back)), scale3(right, side)), [0, rise, 0]));
  return { index, camera: i % 2 ? "Shot B" : "Shot A", start: i * SHOT_LENGTH, end: (i + 1) * SHOT_LENGTH, from, to: pos, target };
});

/** Sampled keys of one shot camera over its shots: position curves, rotation keys, focus distance. */
function shotTracks(name) {
  const px = [], py = [], pz = [], rot = [], focus = [], range = [];
  let last = null;
  for (const s of shots.filter((x) => x.camera === name)) {
    for (let t = 0; t <= SHOT_LENGTH + 1e-6; t += SAMPLE_STEP) {
      const time = r3(s.start + t), u = smooth(t / SHOT_LENGTH);
      const p = aboveGround(lerp3(s.from, s.to, u));
      let q = lookQ(p, s.target);
      if (last && q[0] * last[0] + q[1] * last[1] + q[2] * last[2] + q[3] * last[3] < 0) q = q.map((c) => -c);
      last = q;
      px.push([time, r3(p[0])]), py.push([time, r3(p[1])]), pz.push([time, r3(p[2])]);
      rot.push([time, ...Q(q)]);
      const d = dist(p, s.target);
      focus.push([time, r3(d)]), range.push([time, r3(Math.max(6, d * 0.8))]);
    }
  }
  return [
    { kind: "vec3", target: { nodePath: name, component: "engine.Transform", field: "position" }, curves: [px, py, pz] },
    { kind: "quat", target: { nodePath: name, component: "engine.Transform", field: "rotation" }, interp: "nlerp", keys: rot },
    { kind: "float", target: { nodePath: name, component: "engine.PostProcessing", field: "focusDistance" }, curves: [focus] },
    { kind: "float", target: { nodePath: name, component: "engine.PostProcessing", field: "focusRange" }, curves: [range] },
    { kind: "activation", target: { nodePath: name }, keys: shots.filter((x) => x.camera === name).map((s) => ({ time: s.start, end: s.end })) },
  ];
}
const FLYTHROUGH = tool.write("cinematics/flythrough.timeline.json", {
  format: "myco.timeline@1",
  name: "Fly-through",
  rate: 30,
  duration: FLY_LENGTH,
  loop: false,
  tracks: [
    ...shotTracks("Shot A"),
    ...shotTracks("Shot B"),
    // Caption markers: a cue node per station, on while its caption shows (timelines don't deliver event keys yet).
    ...shots.map((s) => ({ kind: "activation", target: { nodePath: `Cue ${s.index}` }, keys: [{ time: r3(s.start + 1.5), end: r3(s.end - 1) }] })),
    { kind: "audio", keys: shots.slice(1).map((s) => ({ time: s.start, audio: `asset:${STINGER.chime}`, params: { volume: 0.7 } })) },
    { kind: "marker", keys: shots.map((s) => ({ time: s.start, kind: "cue", name: `station ${s.index}` })) },
  ],
}, "the fly-through timeline: shots, cuts, DoF focus, caption cues, stingers");

const shotCamera = (id, name) => n(id, name, "u-flythrough", [T(shots.find((s) => s.camera === name).from), ...cameraComponents(2, { depthOfField: true, focusDistance: 30, focusRange: 24 })], { active: false });
add(n("u-flythrough", "Cinematics: Fly-through", null, [T(), C("engine.TimelineDirector", { timeline: `asset:${FLYTHROUGH}`, playOnStart: false, wrapMode: "hold" })], { active: false }));
add(shotCamera("u-fly-shot-a", "Shot A"));
add(shotCamera("u-fly-shot-b", "Shot B"));
for (const s of shots) add(n(`u-fly-cue-${s.index}`, `Cue ${s.index}`, "u-flythrough", [T(), C("techdemo.CaptionCue", { station: s.index })], { active: false }));

// =====================================================================================================================
// The finale (station 13)
// =====================================================================================================================

const FINALE_LENGTH = 42;
const FIN_FROM = [10, 6, 4], FIN_TO = [-70, 48, -70], FIN_AT_START = [45, 7, 2], FIN_AT_END = [35, 5, 5];
const finaleCamera = (() => {
  const px = [], py = [], pz = [], rot = [];
  let last = null;
  for (let t = 0; t <= FINALE_LENGTH - 6 + 1e-6; t += 2) {
    const u = smooth(t / (FINALE_LENGTH - 6));
    const p = aboveGround(lerp3(FIN_FROM, FIN_TO, u));
    let q = lookQ(p, lerp3(FIN_AT_START, FIN_AT_END, u));
    if (last && q[0] * last[0] + q[1] * last[1] + q[2] * last[2] + q[3] * last[3] < 0) q = q.map((c) => -c);
    last = q;
    px.push([t, r3(p[0])]), py.push([t, r3(p[1])]), pz.push([t, r3(p[2])]);
    rot.push([t, ...Q(q)]);
  }
  return [
    { kind: "vec3", target: { nodePath: "Camera", component: "engine.Transform", field: "position" }, curves: [px, py, pz] },
    { kind: "quat", target: { nodePath: "Camera", component: "engine.Transform", field: "rotation" }, interp: "nlerp", keys: rot },
  ];
})();
const sunIntensity = byId.get("sun").components.find((c) => c.type === "engine.Light").data.intensity;
// Lantern groups, west to east: the pier, the cargo yard, the market square, the curio shop's lane.
const ground = (x, z, up) => r3(heightAt(x, z) + up);
const GROUPS = [
  [[-16, 2.9, 12.2], [-6, 2.9, 14.2], [4, 2.9, 12.2], [14, 2.9, 14.2]],
  [[28, ground(28, -12, 2.6), -12], [34, ground(34, -4, 2.6), -4], [40, ground(40, -14, 2.6), -14], [30, ground(30, -22, 2.6), -22]],
  [[50, 10.2, 4], [58, 10.2, 6], [52, 10.2, 12], [60, 10.2, 12]],
  [[38, ground(38, 26, 3), 26], [44, ground(44, 34, 3), 34], [36, ground(36, 36, 3), 36], [46, ground(46, 24, 3), 24]],
];
const FINALE = tool.write("cinematics/finale.timeline.json", {
  format: "myco.timeline@1",
  name: "Finale",
  rate: 30,
  duration: FINALE_LENGTH,
  loop: false,
  tracks: [
    ...finaleCamera,
    { kind: "float", target: { nodePath: "Camera", component: "engine.PostProcessing", field: "exposureCompensation" }, curves: [[[0, 0, "smooth"], [34, 1.4]]] },
    // The sun dims to dusk; its direction stays (the sky and the bake read it). "Sun" is bound to the scene's sun.
    { kind: "float", target: { nodePath: "Sun", component: "engine.Light", field: "intensity" }, curves: [[[0, sunIntensity, "smooth"], [30, r3(sunIntensity * 0.08)]]] },
    ...GROUPS.map((_, g) => ({ kind: "activation", target: { nodePath: `Lanterns ${g + 1}` }, keys: [{ time: 6 + 5 * g, end: FINALE_LENGTH }] })),
    { kind: "activation", target: { nodePath: "Credits Cue" }, keys: [{ time: 36, end: FINALE_LENGTH }] },
    { kind: "audio", keys: [{ time: 0, audio: `asset:${STINGER.swell}`, params: { volume: 0.8 } }] },
    { kind: "marker", keys: [{ time: 6, kind: "cue", name: "lanterns" }, { time: 36, kind: "cue", name: "credits" }] },
  ],
}, "the finale timeline: pull-back at dusk, lantern groups, the credits cue");

add(n("u-finale", "Cinematics: Finale (station 13)", null, [T(), C("engine.TimelineDirector", { timeline: `asset:${FINALE}`, playOnStart: false, wrapMode: "hold", bindingTracks: ["Sun"], bindingNodes: [ref("sun")] })], { active: false }));
add(n("u-finale-camera", "Camera", "u-finale", [T(FIN_FROM, lookQ(FIN_FROM, FIN_AT_START)), ...cameraComponents(2)]));
GROUPS.forEach((group, g) => {
  add(n(`u-lanterns-${g + 1}`, `Lanterns ${g + 1}`, "u-finale", [T()], { active: false }));
  group.forEach((p, k) => add(inst(`u-lantern-${g + 1}-${k}`, `Dusk Lantern ${k + 1}`, lantern, `u-lanterns-${g + 1}`, p)));
});
add(n("u-credits-cue", "Credits Cue", "u-finale", [T(), C("techdemo.ScreenCue", { screen: "credits", fired: false })], { active: false }));

// =====================================================================================================================
// The game: its flow, the screens, the input contexts
// =====================================================================================================================

const screen = (id, name, component, more = {}, data = []) => add(n(id, name, "u-ui", [T(), C("engine.UIView", { component: `asset:ui/${component}.svelte`, referenceResolution: [1920, 1080], ...more }), ...data]));
add(n("u-ui", "Game UI", null, [T()]));
screen("u-ui-loading", "Loading Screen", "Loading", { route: "loading", sortOrder: 60, cancelPops: false, dataProps: { loading: "techdemo.Loading" } }, [C("techdemo.Loading", { progress: 0, detail: "" })]);
screen("u-ui-title", "Title Screen", "Title", { route: "title", sortOrder: 20, cancelPops: false, firstSelected: "tour" });
screen("u-ui-pause", "Pause Menu", "Pause", { route: "pause", sortOrder: 30, firstSelected: "resume" });
screen("u-ui-settings", "Settings Screen", "Settings", { route: "settings", sortOrder: 40, firstSelected: "tab-graphics" });
screen("u-ui-credits", "Credits Screen", "Credits", { route: "credits", sortOrder: 45, firstSelected: "credits-back" });
screen("u-ui-caption", "Caption Card", "Caption", { sortOrder: 5, dataProps: { caption: "techdemo.Caption" } }, [C("techdemo.Caption", { shown: false, index: 0, name: "", features: "", adrs: "" })]);
screen("u-ui-stats", "Stats Overlay", "Stats", { sortOrder: 90, maxUpdateRate: 8, dataProps: { stats: "techdemo.Stats" } }, [C("techdemo.Stats", { shown: false, frameMs: 0, fps: 0, tier: "", station: 255, stationName: "" })]);
add(n("u-ui-controls", "Rebinding Screen", "u-ui", [T(), C("engine.UIControlMapper", { player: 0, actions: "tourPause, tourStats, tourSkip, tourPlayPause, throwCrate, swingCrane", width: "760" })], { active: false }));

add(n("u-ctx-cinematic", "Cinematic Input", null, [T(), C("engine.InputContext", { context: CINEMATIC, priority: 30 })], { active: false }));
add(n("u-game", "Tour Game", null, [
  T(),
  C("techdemo.TourGame", {
    freeCamera: ref("camera"),
    titleCamera: ref("u-title-cam"),
    flythrough: ref("u-flythrough"),
    finale: ref("u-finale"),
    sun: ref("sun"),
    cinematicContext: ref("u-ctx-cinematic"),
    controls: ref("u-ui-controls"),
    titleView: ref("u-ui-title"),
    pauseView: ref("u-ui-pause"),
    settingsView: ref("u-ui-settings"),
    creditsView: ref("u-ui-credits"),
    loadingView: ref("u-ui-loading"),
    shotCameras: ["u-title-cam", "u-fly-shot-a", "u-fly-shot-b", "u-finale-camera"].map(ref),
    stations: stationNodes.map(ref),
    startStation: 3,
    warmFrames: 30,
  }),
  C("techdemo.Tour", { mode: "loading", station: 255, music: "exterior" }),
  C("engine.InputContext", { context: FREEROAM, priority: 10 }),
]));

// =====================================================================================================================
// Write
// =====================================================================================================================

tool.writeMaterials();
tool.mergeScene((s) => {
  // The free camera measures distances to the stations while it draws.
  const camera = s.nodes.find((x) => x.id === "camera");
  camera.components = camera.components.filter((c) => c.type !== "techdemo.Viewer");
  camera.components.push(C("techdemo.Viewer", { priority: 0 }));
});
{
  const path = join(SAMPLE, "project.json");
  const project = JSON.parse(readFileSync(path, "utf8"));
  const sets = project.input?.actionSets ?? [];
  if (!sets.includes(ACTION_SET)) project.input = { ...(project.input ?? {}), actionSets: [...sets, ACTION_SET] };
  writeFileSync(path, JSON.stringify(project, null, 2) + "\n");
}
tool.writeLicences("UI, music and cinematics (M7a)");
console.log(`${tool.written.length} files, ${tool.nodes.length} scene nodes; fly-through ${FLY_LENGTH} s (${shots.length} shots), finale ${FINALE_LENGTH} s, music loops ${LOOP.toFixed(1)} s`);
