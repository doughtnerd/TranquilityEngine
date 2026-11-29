import { describe, expect, it } from "vitest";
import { RenderStyle, styleProxy, type AttributeOwner } from "./attributeViews";

/** An element's attributes, as a renderer node keeps them. */
function owner(attributes: Record<string, string>): AttributeOwner & { readonly map: Map<string, string> } {
  const map = new Map(Object.entries(attributes));
  return {
    map,
    getAttribute: (name) => map.get(name) ?? null,
    setAttribute: (name, value) => void map.set(name, String(value)),
    removeAttribute: (name) => void map.delete(name),
    hasAttribute: (name) => map.has(name),
    getAttributeNames: () => [...map.keys()],
  };
}

describe("a renderer node's style (ADR 0423, 0519)", () => {
  it("reads and rewrites declarations whose values hold semicolons (data URLs, quoted text) whole", () => {
    const el = owner({ style: `background-image: url(data:image/png;base64,AAAA); font-family: "a;b"; color: red` });
    const style = new RenderStyle(el);
    expect(style.getPropertyValue("background-image")).toBe("url(data:image/png;base64,AAAA)");
    expect(style.getPropertyValue("font-family")).toBe(`"a;b"`);
    style.setProperty("opacity", "0.5");
    expect(el.map.get("style")).toBe(`background-image: url(data:image/png;base64,AAAA); font-family: "a;b"; color: red; opacity: 0.5;`);
  });

  it("names properties by camel case as CSS writes them (cssFloat is float)", () => {
    const el = owner({});
    const style = styleProxy(new RenderStyle(el)) as unknown as Record<string, string>;
    style.backgroundColor = "red";
    style.cssFloat = "left";
    expect(el.map.get("style")).toBe("background-color: red; float: left;");
    expect(style.backgroundColor).toBe("red");
  });
});
