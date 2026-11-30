// ADR 0430, 0561: an inline SVG's markup made ready to rasterise (the UI backend draws the rasterised picture). Pure.

/**
 * ADR 0430: an inline SVG's text made ready to rasterise at `w × h` pixels: the root's `width` and `height` set to that
 * (keeping its `viewBox`, or making one from the size it had, so it scales rather than crops), and `color` for
 * `currentColor`.
 */
export function svgForRaster(markup: string, color: string, w: number, h: number): string {
  const m = /<svg\b([^>]*?)(\/?)>/i.exec(markup);
  if (!m) return markup;
  let attrs = m[1];
  const get = (name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  const value = (name: string) => {
    const g = get(name);
    return g ? (g[2] ?? g[3] ?? "") : null;
  };
  const strip = (name: string) => {
    attrs = attrs.replace(new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*')`, "gi"), "");
  };
  const ow = parseFloat(value("width") ?? ""), oh = parseFloat(value("height") ?? "");
  if (value("viewBox") === null && Number.isFinite(ow) && Number.isFinite(oh) && ow > 0 && oh > 0) attrs += ` viewBox="0 0 ${ow} ${oh}"`;
  strip("width");
  strip("height");
  strip("color");
  if (!/\sxmlns\s*=/.test(attrs)) attrs += ` xmlns="http://www.w3.org/2000/svg"`;
  attrs += ` width="${Math.max(1, Math.round(w))}" height="${Math.max(1, Math.round(h))}" color="${color}"`;
  return markup.slice(0, m.index) + `<svg${attrs}${m[2]}>` + markup.slice(m.index + m[0].length);
}
