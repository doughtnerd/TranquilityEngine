// What the Take screen's panels read from the project's playlists now (ADR 0530; spec §4.5.3-§4.5.5): the rows of
// "In this take", how a lane's playlist plays and what a game parameter drives, and a playlist's badge and property
// cards at the playhead. The words are `takePlaylists.ts`'s; this reads the playlists through the screen's store.
import { globalParameters, takePlaylist } from "./takeScreen";
import { drivesText, playlistSummary, playsText, propertyCards, typeName, type PropertyCard } from "./takePlaylists";
import { playlistsInTake, type TakeTimeline } from "./takeTimeline";

/** "In this take": each playlist the take plays, with its summary (null with no take open). */
export const playlistRows = (timeline: TakeTimeline | null): { path: string; label: string; count: number; summary: string }[] | null =>
  timeline ? playlistsInTake(timeline).map((r) => ({ ...r, summary: playlistSummary(takePlaylist(r.path)) })) : null;

/** What a lane's playlist plays like, and what a game parameter drives, from the project's playlists now. */
export function laneWords(timeline: TakeTimeline | null): { plays(path: string): string; drives(parameter: string): string } {
  const lanes = timeline?.lanes ?? [];
  const playlists = lanes.map((l) => ({ path: l.path, label: l.label, body: takePlaylist(l.path) }));
  return {
    plays: (path) => {
      const p = playlists.find((x) => x.path === path);
      const lane = lanes.find((l) => l.path === path);
      return playsText(p?.body ?? null, !!lane?.instances.some((i) => i.release !== null));
    },
    drives: (parameter) => drivesText(parameter, playlists),
  };
}

/** The badge and cards of the playlist at `path` with the game's values `valueOf` (no badge: not a playlist now). */
export function trackCards(path: string, valueOf: (name: string) => number | null): { kind: string | null; cards: PropertyCard[] } {
  const body = takePlaylist(path);
  return body ? { kind: typeName(body), cards: propertyCards(body, valueOf, globalParameters()) } : { kind: null, cards: [] };
}
