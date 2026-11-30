/**
 * A lobby service's options (ADR 0068): a lobby server World's `"lobby"` config in the Worlds config (`worlds.ts`), or
 * `Lobby.host(world, options)`. Part of the core's config schema (ADR 0503), so the settings module validates a World's
 * `lobby` without importing netcode; the lobby server and client (`net/lobby/`) resolve it from here. Imports nothing.
 */

/** The lobby service's options: a server World's `"lobby"` config, or `Lobby.host(world, options)`. */
export interface LobbyOptions {
  /** The server template (ADR 0062) each match World is made from. Required. */
  matchTemplate: string;
  /** The client template players make their match client World from (sent to clients). */
  clientTemplate?: string;
  /** Room size. Default 8. */
  maxPlayers?: number;
  /** Members needed to start. Default 1. */
  minPlayers?: number;
  /** Empty slots up to `maxPlayers` are bots in the match. Default false. */
  fillWithBots?: boolean;
  /** Seconds between everyone being ready and the match starting. Default 3. */
  startCountdown?: number;
  /**
   * Room settings and their allowed values, e.g. `{ "arena": ["bay", "open", "maze"] }`: the first
   * value is the default. Or `{ "arena": { "choices": [...], "default": "open" } }`.
   */
  settings?: Readonly<Record<string, readonly string[] | { readonly choices: readonly string[]; readonly default?: string }>>;
  /** Seconds a quick-match room waits for more players before it starts on its own. Default 10. */
  quickMatchWait?: number;
  /** Seconds a match waits for its first player to connect before it ends. Default 30. */
  joinTimeout?: number;
}

/** `LobbyOptions` with every default filled in. */
export interface ResolvedLobbyOptions {
  readonly matchTemplate: string;
  readonly clientTemplate: string;
  readonly maxPlayers: number;
  readonly minPlayers: number;
  readonly fillWithBots: boolean;
  readonly startCountdown: number;
  /** Allowed values per setting; the default first. */
  readonly settings: Readonly<Record<string, readonly string[]>>;
  readonly quickMatchWait: number;
  readonly joinTimeout: number;
}

/** The room size when `maxPlayers` is left out. */
const DEFAULT_MAX_PLAYERS = 8;

const OPTION_KEYS = ["matchTemplate", "clientTemplate", "maxPlayers", "minPlayers", "fillWithBots", "startCountdown", "settings", "quickMatchWait", "joinTimeout"];

/** Problems with a `lobby` config, as sentences starting with `where`. Empty if it's valid. */
export function lobbyOptionProblems(value: unknown, where = "lobby"): string[] {
  const problems: string[] = [];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${where} must be an object with at least matchTemplate.`];
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) if (!OPTION_KEYS.includes(key)) problems.push(`${where} has an unknown key "${key}" (known: ${OPTION_KEYS.join(", ")}).`);
  if (typeof o.matchTemplate !== "string" || o.matchTemplate.trim() === "") problems.push(`${where}.matchTemplate must name a server template.`);
  if (o.clientTemplate !== undefined && (typeof o.clientTemplate !== "string" || o.clientTemplate.trim() === "")) problems.push(`${where}.clientTemplate must name a client template.`);
  const int = (key: string, min: number, max: number) => {
    const v = o[key];
    if (v !== undefined && !(typeof v === "number" && Number.isInteger(v) && v >= min && v <= max)) problems.push(`${where}.${key} must be a whole number from ${min} to ${max}.`);
  };
  int("maxPlayers", 1, 64);
  int("minPlayers", 1, 64);
  // Against the default room size too: `{ minPlayers: 10 }` alone would otherwise be cut to 8 without a word.
  const maxPlayers = o.maxPlayers ?? DEFAULT_MAX_PLAYERS;
  if (typeof maxPlayers === "number" && typeof o.minPlayers === "number" && o.minPlayers > maxPlayers) {
    problems.push(`${where}.minPlayers can't be more than maxPlayers${o.maxPlayers === undefined ? ` (${DEFAULT_MAX_PLAYERS} when left out)` : ""}.`);
  }
  for (const key of ["startCountdown", "quickMatchWait", "joinTimeout"]) {
    const v = o[key];
    if (v !== undefined && !(typeof v === "number" && Number.isFinite(v) && v >= 0)) problems.push(`${where}.${key} must be a number of seconds, 0 or more.`);
  }
  if (o.fillWithBots !== undefined && typeof o.fillWithBots !== "boolean") problems.push(`${where}.fillWithBots must be true or false.`);
  if (o.settings !== undefined) {
    if (typeof o.settings !== "object" || o.settings === null || Array.isArray(o.settings)) problems.push(`${where}.settings must map setting names to lists of allowed values.`);
    else {
      for (const [key, spec] of Object.entries(o.settings)) {
        const choices = Array.isArray(spec) ? spec : typeof spec === "object" && spec !== null ? (spec as { choices?: unknown }).choices : undefined;
        if (!Array.isArray(choices) || choices.length === 0 || !choices.every((c) => typeof c === "string")) {
          problems.push(`${where}.settings.${key} must be a non-empty list of strings (or { choices, default }).`);
          continue;
        }
        const def = Array.isArray(spec) ? undefined : (spec as { default?: unknown }).default;
        if (def !== undefined && !(choices as unknown[]).includes(def)) problems.push(`${where}.settings.${key}.default must be one of its choices.`);
      }
    }
  }
  return problems;
}

/** Validate and fill in a lobby config. Throws, listing the problems, if it's invalid. */
export function resolveLobbyOptions(value: unknown): ResolvedLobbyOptions {
  const problems = lobbyOptionProblems(value);
  if (problems.length > 0) throw new Error(`Invalid lobby options:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  const o = value as LobbyOptions;
  const settings: Record<string, string[]> = {};
  for (const [key, spec] of Object.entries(o.settings ?? {})) {
    const choices = [...(Array.isArray(spec) ? (spec as readonly string[]) : (spec as { choices: readonly string[] }).choices)];
    const def = Array.isArray(spec) ? undefined : (spec as { default?: string }).default;
    settings[key] = def === undefined ? choices : [def, ...choices.filter((c) => c !== def)];
  }
  return {
    matchTemplate: o.matchTemplate,
    clientTemplate: o.clientTemplate ?? "",
    maxPlayers: o.maxPlayers ?? DEFAULT_MAX_PLAYERS,
    minPlayers: o.minPlayers ?? 1,
    fillWithBots: o.fillWithBots ?? false,
    startCountdown: o.startCountdown ?? 3,
    settings,
    quickMatchWait: o.quickMatchWait ?? 10,
    joinTimeout: o.joinTimeout ?? 30,
  };
}
