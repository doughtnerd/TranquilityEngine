/**
 * Which audio backend a project gets when `audio.backend` is absent (ADR 0157 B7 and Gates; split out of `settings.ts`
 * by ADR 0536): the platform test and the two defaults. The settings model's defaults and the parse's problem text read
 * it; nothing else about the settings does.
 *
 * Pure; reads only the environment it is given (by default `globalThis`).
 */
import { detectPlatform, type PlatformEnv } from "../core/graphics";

/**
 * The backend a project gets without `audio.backend` (B7, ADR 0157): the core. To revert the switch, set this to
 * "babylon" (and `MACOS_DESKTOP_DEFAULT_BACKEND` becomes redundant).
 */
const DEFAULT_BACKEND: "babylon" | "core" = "core";

/** The default on macOS desktop builds (ADR 0157 Gates): "babylon" until WKWebView passes the macOS gate. Drop it then. */
export const MACOS_DESKTOP_DEFAULT_BACKEND: "babylon" | "core" = "babylon";

/** What `isMacOSDesktop` reads: `detectPlatform`'s inputs plus the platform hints a browser engine gives. */
export interface BackendEnv extends PlatformEnv {
  navigator?: { userAgent?: string; maxTouchPoints?: number; platform?: string; userAgentData?: { platform?: string } };
}

/**
 * True in the desktop shell (Tauri, its `__TAURI_INTERNALS__` marker, the same test as `detectPlatform`) on macOS
 * (WKWebView). A browser, Safari on macOS included, is not macOS desktop, and neither is Tauri on iOS/iPadOS (a touch
 * screen reporting as a Mac). macOS is read from `userAgentData.platform`, `navigator.platform` or the user agent.
 */
function isMacOSDesktop(env: BackendEnv = globalThis as BackendEnv): boolean {
  if (detectPlatform(env) !== "desktop") return false;
  const nav = env.navigator;
  if ((nav?.maxTouchPoints ?? 0) > 1 || /iPhone|iPad|iPod/i.test(nav?.userAgent ?? "")) return false;
  return /mac/i.test(nav?.userAgentData?.platform ?? "") || /^mac/i.test(nav?.platform ?? "") || /Macintosh|Mac OS X/.test(nav?.userAgent ?? "");
}

/** The backend a project gets when `audio.backend` is absent: `DEFAULT_BACKEND`, except `MACOS_DESKTOP_DEFAULT_BACKEND` on macOS desktop. An explicit `audio.backend` always wins. */
export function defaultBackend(env?: BackendEnv): "babylon" | "core" {
  return isMacOSDesktop(env) ? MACOS_DESKTOP_DEFAULT_BACKEND : DEFAULT_BACKEND;
}
