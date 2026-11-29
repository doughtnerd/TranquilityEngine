// The editor's menu bar (File, Edit, Create, Window, Layouts, Help). The items are data (menuBar.ts) read from the
// editor's live state (menuBarLive.ts, ADR 0543); this draws them with the `.context-menu` look and owns the focus and
// keys of a menu bar.
import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { liveMenus, type MenuBarHost } from "../menuBarLive";
import type { MenuEntry } from "../menuEntry";
import { isEditable } from "../editable";
import { openNewProjectDialog } from "./NewProjectDialog";
import { usePopover } from "../widgets/popover";
import "../widgets/contextMenu.css";
import "./menubar.css";

/** Whether a menu is open, so other Escape handlers (the message log) leave Escape to it. */
export const menuOpen = signal(false);

/** A modal dialog is open: the menu bar does nothing then, as the global shortcuts don't (shortcuts.ts). */
const dialogOpen = () => !!document.querySelector(".dialog");

/** Where the focus was before the menu bar took it (Alt, or opening a menu); it goes back there after. */
let returnTo: HTMLElement | null = null;

function rememberFocus(root: HTMLElement | null): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && !root?.contains(active)) returnTo = active;
}

/** Give the focus back to where it was before the menu bar took it. True if it went somewhere. */
function restoreFocus(): boolean {
  const el = returnTo;
  returnTo = null;
  if (!el?.isConnected) return false;
  el.focus();
  return true;
}

/**
 * The live menus' view side: the New Project dialog, and whether the Assets panel had the focus the menu was opened
 * from (`returnTo` while a menu is open; once an item runs the focus is back there).
 */
const HOST: MenuBarHost = {
  newProject: openNewProjectDialog,
  assetsFocused: () => !!(returnTo ?? (document.activeElement as Element | null))?.closest?.(".asset-browser"),
};

/** The enabled item buttons directly inside a menu element. */
const itemButtons = (menu: HTMLElement): HTMLButtonElement[] => Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > .menubar-entry > button:not(:disabled)"));

type Focus = "first" | "last" | null;

/** A drop-down (or a submenu beside its item), fixed in place and kept on screen. */
function Popup({ items, anchor, side, focus, close, closeAll }: { items: readonly MenuEntry[]; anchor: () => HTMLElement | null; side: boolean; focus: Focus; close: () => void; closeAll: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<{ index: number; focus: Focus } | null>(null);
  const checks = items.some((i) => i.checked !== undefined);

  useLayoutEffect(() => {
    const menu = el.current, from = anchor();
    if (!menu || !from) return;
    const a = from.getBoundingClientRect();
    const width = window.innerWidth, height = window.innerHeight;
    menu.style.maxHeight = `${height - 8}px`;
    const r = menu.getBoundingClientRect();
    let x = side ? a.right - 2 : a.left;
    let y = side ? a.top - 4 : a.bottom;
    if (x + r.width > width - 4) x = side ? Math.max(4, a.left - r.width + 2) : Math.max(4, width - r.width - 4);
    if (y + r.height > height - 4) y = Math.max(4, height - r.height - 4);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  }, [items]);

  useEffect(() => {
    if (!focus || !el.current) return;
    const buttons = itemButtons(el.current);
    (focus === "first" ? buttons[0] : buttons[buttons.length - 1])?.focus();
  }, [focus]);

  const onKeyDown = (e: KeyboardEvent) => {
    const menu = el.current;
    const target = e.target as HTMLElement;
    if (!menu || target.closest('[role="menu"]') !== menu) return; // a submenu's own keys
    const buttons = itemButtons(menu);
    const at = buttons.indexOf(target as HTMLButtonElement);
    const move = (to: number) => {
      e.preventDefault();
      e.stopPropagation();
      buttons[(to + buttons.length) % buttons.length]?.focus();
    };
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at < 0 ? -1 : at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(-1);
    else if (e.key === "ArrowRight") {
      const index = Number(target.dataset.index);
      if (items[index]?.submenu && !items[index].disabled) {
        e.preventDefault();
        e.stopPropagation();
        setSub({ index, focus: "first" });
      }
    } else if ((e.key === "ArrowLeft" || e.key === "Escape") && side) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <div ref={el} class="context-menu menubar-menu" role="menu" onKeyDown={onKeyDown}>
      {items.map((item, i) => {
        if (item.separator) return <div key={i} class="context-sep" role="separator" />;
        const open = sub?.index === i;
        const role = item.checked !== undefined ? "menuitemcheckbox" : "menuitem";
        return (
          <div key={i} class="menubar-entry" onPointerEnter={() => setSub(item.submenu && !item.disabled ? { index: i, focus: null } : null)}>
            <button
              role={role}
              data-index={i}
              tabIndex={-1}
              aria-checked={item.checked === undefined ? undefined : item.checked}
              aria-haspopup={item.submenu ? "menu" : undefined}
              aria-expanded={item.submenu ? open : undefined}
              disabled={!!item.disabled}
              title={item.disabled || item.title || undefined}
              onClick={() => {
                if (item.submenu) return setSub({ index: i, focus: null }); // (hovering already opened it)
                closeAll();
                restoreFocus(); // first, so actions that go where the focus is (the clipboard's) go to the right place
                item.run?.();
              }}
            >
              <span class="menubar-label">
                {checks && <span class="menubar-check" aria-hidden="true">{item.checked ? "✓" : ""}</span>}
                {item.label}
              </span>
              {item.submenu ? <span class="context-key" aria-hidden="true">▸</span> : item.shortcut && <span class="context-key">{item.shortcut}</span>}
            </button>
            {open && item.submenu && (
              <Popup
                items={item.submenu}
                side
                focus={sub.focus}
                anchor={() => el.current?.querySelector<HTMLElement>(`:scope > .menubar-entry > button[data-index="${i}"]`)?.closest<HTMLElement>(".menubar-entry") ?? null}
                close={() => {
                  setSub(null);
                  el.current?.querySelector<HTMLButtonElement>(`:scope > .menubar-entry > button[data-index="${i}"]`)?.focus();
                }}
                closeAll={closeAll}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The menu titles and the drop-down of the open one. */
export function MenuBar() {
  const menus = liveMenus(HOST);
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<{ index: number; focus: Focus } | null>(null);
  const titles = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>(":scope > .menubar-slot > .menubar-title") ?? []);

  useEffect(() => {
    menuOpen.value = open !== null;
  }, [open !== null]);

  // A press outside the titles and the open drop-down, or the window losing focus, closes it; its own
  // keys handle Escape and moving between menus (below).
  usePopover(root, open !== null, { escape: false, onDismiss: () => setOpen(null) });

  // Alt pressed and released on its own moves focus to the first title. Anything else while it's
  // held (another key, a click such as the scene view's Alt+click, the wheel) makes it a modifier.
  useEffect(() => {
    let alone = false;
    const down = (e: KeyboardEvent) => (alone = e.key === "Alt" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey);
    const used = () => (alone = false);
    const up = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || !alone) return;
      alone = false;
      // Not over a dialog, in a text field or in the Code panel's editor, which keep their own keys.
      const target = e.target as Element | null;
      if (dialogOpen() || isEditable(target) || target?.closest?.(".monaco-editor")) return;
      e.preventDefault(); // not the system menu
      rememberFocus(root.current);
      titles()[0]?.focus();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", used, true);
    window.addEventListener("wheel", used, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", used, true);
      window.removeEventListener("wheel", used, true);
    };
  }, []);

  const closeAll = () => setOpen(null);
  const goTo = (index: number, keepOpen: boolean) => {
    const all = titles();
    const next = (index + all.length) % all.length;
    if (keepOpen) setOpen({ index: next, focus: "first" });
    else all[next]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (dialogOpen()) return;
    const target = e.target as HTMLElement;
    const all = titles();
    const inMenu = !!target.closest('[role="menu"]');
    const current = inMenu ? (open?.index ?? 0) : all.indexOf(target as HTMLButtonElement);
    if (current < 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      goTo(current + (e.key === "ArrowRight" ? 1 : -1), open !== null);
    } else if (!inMenu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setOpen({ index: current, focus: e.key === "ArrowDown" ? "first" : "last" });
    } else if (e.key === "Escape") {
      // Close the menu (if one is open) and give the focus back to where it was.
      e.preventDefault();
      setOpen(null);
      if (!restoreFocus() && open) all[current]?.focus();
    } else if (e.key === "Tab") {
      setOpen(null);
    }
  };

  return (
    <div class="menubar" ref={root} role="menubar" aria-label="Main menu" onKeyDown={onKeyDown}>
      {menus.map((menu, i) => (
        <div class="menubar-slot" key={menu.id}>
          <button
            class="menubar-title"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open?.index === i}
            tabIndex={i === 0 ? 0 : -1}
            onPointerDown={() => rememberFocus(root.current)}
            onClick={(e) => {
              if (dialogOpen()) return;
              // Enter or Space (a click with no pointer) opens it with the first item focused.
              setOpen(open?.index === i ? null : { index: i, focus: e.detail === 0 ? "first" : null });
            }}
            onPointerEnter={() => open && open.index !== i && !dialogOpen() && setOpen({ index: i, focus: null })}
            onFocus={(e) => {
              for (const t of titles()) t.tabIndex = t === e.currentTarget ? 0 : -1;
            }}
          >
            {menu.label}
          </button>
          {open?.index === i && (
            <Popup
              key={menu.id}
              items={menu.items}
              side={false}
              focus={open.focus}
              anchor={() => titles()[i] ?? null}
              close={closeAll}
              closeAll={closeAll}
            />
          )}
        </div>
      ))}
    </div>
  );
}
