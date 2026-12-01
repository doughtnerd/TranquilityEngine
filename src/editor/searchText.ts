// How a search box's text matches names (ADR 0620): case and accents fold away ("Écho" matches "echo", "ECHO" and
// "écho"), and every word typed must appear in one of an item's fields.

/** `text` as search compares it: lower case, accents (combining marks after canonical decomposition) removed. */
export function foldForSearch(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/** The words of a search box's text, folded (`foldForSearch`); none when it's blank. */
export function searchWords(query: string): string[] {
  return foldForSearch(query).split(/\s+/).filter(Boolean);
}

/** Whether every word (from `searchWords`) appears in at least one of `fields`, folded the same way. */
export function matchesSearch(words: readonly string[], ...fields: readonly string[]): boolean {
  const hay = fields.map(foldForSearch);
  return words.every((w) => hay.some((h) => h.includes(w)));
}
