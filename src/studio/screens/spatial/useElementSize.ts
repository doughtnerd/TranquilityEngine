// An element's size in px, kept current by a ResizeObserver (the Scene view's plan, height strip and side view).
import { useLayoutEffect, useState } from "preact/hooks";
import type { Size } from "./viewTransform";

/** `ref`'s element's size, rounded to whole px; `onSize` hears each change. */
export const useElementSize = (ref: { current: Element | null }, onSize?: (s: Size) => void): Size => {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = (w: number, h: number) => {
      const s = { width: Math.round(w), height: Math.round(h) };
      setSize(s);
      onSize?.(s);
    };
    const r = el.getBoundingClientRect();
    set(r.width, r.height);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const c = entries[0]?.contentRect;
      if (c) set(c.width, c.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return size;
};
