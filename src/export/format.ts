// The layout of a web build (ADR 0041): what the exporter writes and the player reads. Shared by
// the exporter (Node CLI and editor) and the player, so it imports nothing but types.
//
//   index.html     the player page (player.html of the prebuilt player in dist/player/)
//   assets/        the player's bundle
//   myco.js        the engine as an ES module: the player and the compiled scripts both import it (ENGINE_FILE)
//   game.json      the manifest (GameManifest), with the colour images' means for GI (`textureMeans`, ADR 0821 gap 15)
//   project/       the project's files as they are (project.json, scenes, prefabs, images, audio…)
//   code/          the project's scripts compiled to JavaScript (scripts/Foo.ts → code/scripts/Foo.js),
//                  and a module per JSON file a script imports (data/x.json → code/data/x.json.js)
//   serve.mjs      a tiny static server (`node serve.mjs`), since browsers won't load modules from file://
//   README.txt     how to run it
//
// The code layout (CODE_DIR, ENGINE_FILE, modulePath) is the project code linker's, in projectCode/buildLayout.ts; the
// media table's shape (`audio`) is the audio plugin's, in plugins/audio/runtime/media/manifest.ts (ADR 0507).

import type { PluginEffectDecl } from "../engine/audio/effects/types";
import type { BuiltPlugin } from "../plugins/thirdParty";
import type { AudioManifest } from "../plugins/audio/runtime/media/manifest";
import type { DebugManifest } from "../engine/debugLink/config";

/** The manifest's file name, at the build's root. */
export const MANIFEST_FILE = "game.json";
/** The folder the project's own files are copied into. */
export const PROJECT_DIR = "project";
/** The prebuilt player's page, written as the build's index.html. */
export const PLAYER_PAGE = "player.html";
/**
 * The list of the prebuilt player's files, in dist/player/ (not copied into builds): `{ files, debug? }`. `debug` names
 * the files of `files` that hold only the debug link (ADR 0376), which only builds with `game.json` `debug` get.
 */
export const PLAYER_FILE_LIST = "files.json";
/** The manifest format this exporter writes and the player reads. */
export const MANIFEST_FORMAT = 1;

/** `game.json`: everything the player needs besides the files themselves. */
export interface GameManifest {
  readonly format: number;
  /** The game's name (`project.json`'s `name`, else the folder's). */
  readonly name: string;
  /**
   * The scene every start-up World whose bootstrap config names no scenes loads (as the open
   * scene does in play mode); null if the project has none.
   */
  readonly mainScene: string | null;
  /** Project-relative paths of the files under `project/`, sorted. */
  readonly files: readonly string[];
  /** The compiled scripts, in load order: the source path, and the module's path in the build. */
  readonly scripts: readonly { readonly source: string; readonly module: string }[];
  /** Prefab and material files the scripts name in string literals, warmed up with every scene (ADR 0080); omitted when none. */
  readonly assetRefs?: readonly string[];
  /**
   * The enabled third-party plugins' runtime halves (ADR 0139), in dependency order: each manifest and
   * its compiled entry module, which the player activates after the first-party plugins. Omitted when none.
   */
  readonly plugins?: readonly BuiltPlugin[];
  /**
   * The Export option "audio capture" (ADR 0171 amended by 0172, X1): the player installs the built-in capture trigger
   * (F9, a one-second three-finger hold). Omitted when off, so a build without the option carries no trace of it.
   */
  readonly audioCapture?: true;
  /**
   * The Export option "audio takes" (ADR 0348): the player installs the take trigger (F10), so the game can record a take
   * (what it asked of audio and the engine's profile, `*.sporesample`). Omitted when off.
   */
  readonly audioTake?: true;
  /** ADR 0348: `false` keeps takes from recording pictures of the game view (a small JPEG about once a second). Omitted: they do. */
  readonly audioTakeFrames?: false;
  /**
   * ADR 0351 §7: the build's converted audio — its packages and the media table the clip resolver consults before
   * `Assets`. Omitted when nothing was converted or packaged (every sound ships loose, as before).
   */
  readonly audio?: AudioManifest;
  /**
   * ADR 0821 gap 15: the mean colour of each project image a material file or a baked model takes a surface's colour or
   * emission from, by project path: linear red, green, blue and alpha, as dynamic GI's material colours average a
   * texture. The player installs it before the first scene loads, so the game decodes none of those images a second
   * time and its GI has their colours on its first frame. An image it lacks is worked out by the game. Omitted when
   * the build has none (or was written without means).
   */
  readonly textureMeans?: Readonly<Record<string, readonly number[]>>;
  /**
   * ADR 0352 §8: the enabled plugins' audio effect modules, one entry per module, which the player registers before
   * `Engine.create` (so the first scene's chains find them). Omitted when no enabled plugin has an `audio` section.
   */
  readonly audioEffects?: readonly AudioEffectsEntry[];
  /**
   * ADR 0356 §11: the build's string files (`strings/<code>.json`, one per shipped language) and each language's fonts,
   * which the player loads with a language switch (`installBuildStrings`). Omitted when the project has neither a
   * `languages` section nor string tables.
   */
  readonly localisation?: LocalisationManifest;
  /**
   * ADR 0376: debugging on (`--debug-link`): the player starts the debug link, which connects to the tool at `link`. Only
   * such a build ships the link's code (the player's `debug` files). Omitted in a release export. A listen-only build
   * (ADR 0403: listening flags without `--debug-link`) has no `link`, so it doesn't dial the default address; the player
   * reads a missing link as the default (`readDebugManifest`) for anything that needs one.
   */
  readonly debug?: Omit<DebugManifest, "link"> & { readonly link?: string };
}

/** `game.json`'s `localisation` (ADR 0356 §11), as `readBuildLocalisation` reads it. */
export interface LocalisationManifest {
  /** Language code → its string file (relative to the build's root) and size. */
  readonly strings: Readonly<Record<string, { readonly url: string; readonly bytes: number }>>;
  /** Language code → its font files (relative to the build's root); languages without fonts are left out. */
  readonly fonts: Readonly<Record<string, readonly string[]>>;
  /** `--pseudo`: the pseudo-languages (`qps-ploc`, `qps-plocm`) may be chosen. Omitted otherwise. */
  readonly pseudo?: true;
}

/** One plugin audio module in a build (`game.json`'s `audioEffects`, ADR 0352 §8). */
export interface AudioEffectsEntry {
  readonly plugin: string;
  readonly title?: string;
  readonly version: string;
  /** The module's id in the plugin's `audio.modules`. */
  readonly module: string;
  /** The module file, relative to the build's root (`project/plugins/...`, or `code/deps/plugins/<name>/...` for an npm plugin). */
  readonly url: string;
  /** The module file's SHA-256, hex: the player refuses bytes that don't match. */
  readonly hash: string;
  readonly memoryMB: number;
  /** The effects the module holds, as the manifest's `audio` section was parsed (`parsePluginAudio`). */
  readonly effects: readonly PluginEffectDecl[];
}
