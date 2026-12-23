// Columns whose edges can be dragged, in a table that scrolls sideways once
// they no longer fit.
import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { useStored } from "./hooks";
import { recall, remember } from "./reading";

type Widths = Partial<Record<string, number>>;
const least = 64;
const most = 900;

function read(text: string, ids: string[]): Widths {
  try {
    return Object.fromEntries(
      Object.entries(JSON.parse(text) as Widths).filter(
        ([id, w]) => ids.includes(id) && typeof w === "number" && w >= least && w <= most,
      ),
    );
  } catch {
    return {};
  }
}

// "usual" has the width of every column in order. The first takes the room that
// is left, until a width is chosen for it; from then on the last one does.
export function useColumns(
  box: RefObject<HTMLElement | null>,
  list: string,
  usual: Record<string, number>,
) {
  const ids = Object.keys(usual);
  const [first, last] = [ids[0], ids[ids.length - 1]];
  const [text, store] = useStored("routa.columns." + list, "");
  const chosen = read(text, ids);
  // Where the table was scrolled to, for someone who comes back to it.
  const back = useRef(recall<[number, number]>("columns" + list));

  // Written to the page directly: a drag must not draw every row again.
  const fit = (widths: Widths) => {
    const el = box.current;
    const table = el?.querySelector("table");
    if (!el || !table) return;
    let sum = 0;
    for (const th of table.querySelectorAll<HTMLElement>("thead th")) {
      const id = th.dataset.column!;
      const width = widths[id] ?? usual[id];
      if (getComputedStyle(th).display !== "none") sum += width;
      th.style.width = id === (widths[first] ? last : first) ? "" : width + "px";
    }
    // On a phone there are no columns.
    if (!table.tHead?.offsetHeight) sum = 0;
    table.style.minWidth = sum ? sum + "px" : "";
    const wide = sum > el.clientWidth;
    // Now that it scrolls anyway, the first column need not be tight.
    if (wide && !widths[first]) table.style.minWidth = sum + 34 + "px";
    // What follows the table on the page, so that it all ends on the screen.
    const page = el.closest(".workspace");
    if (wide && page)
      el.style.setProperty(
        "--below",
        el.parentElement!.getBoundingClientRect().bottom -
          el.getBoundingClientRect().bottom +
          parseFloat(getComputedStyle(page).paddingBottom) + "px",
      );
    if (wide === el.hasAttribute("data-wide")) return;
    // The table now scrolls by itself, or no longer: keep the same rows in view.
    const bar = document.querySelector<HTMLElement>(".topbar")?.offsetHeight ?? 0;
    const top = el.getBoundingClientRect().top - bar;
    const inside = el.scrollTop;
    el.toggleAttribute("data-wide", wide);
    if (wide && top < 0) {
      window.scrollBy(0, el.getBoundingClientRect().top - bar);
      el.scrollTop = -top;
    } else if (!wide && inside) window.scrollBy(0, inside);
  };
  // A refresh or a new size in the middle of a drag must not undo it.
  const held = useRef<Widths>(undefined);
  const latest = useRef(() => {});
  latest.current = () => fit(held.current ?? chosen);
  useLayoutEffect(() => {
    latest.current();
    const el = box.current;
    if (!back.current || !el?.hasAttribute("data-wide")) return;
    const [left, top] = back.current;
    el.scrollTo(left, top);
    if (Math.abs(el.scrollTop - top) < 2) back.current = undefined;
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => latest.current());
    watch.observe(el);
    const save = () => {
      if (!back.current) remember("columns" + list, [el.scrollLeft, el.scrollTop]);
    };
    const moved = () => (back.current = undefined);
    el.addEventListener("scroll", save, { passive: true });
    el.addEventListener("pointerdown", moved, { passive: true });
    el.addEventListener("wheel", moved, { passive: true });
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", save);
      el.removeEventListener("pointerdown", moved);
      el.removeEventListener("wheel", moved);
    };
  }, [box, list]);

  // The widths as they are on the page, so nothing jumps when a drag starts.
  const start = (id: string): Widths => {
    const now = (of: string) =>
      Math.round(
        box.current!.querySelector<HTMLElement>(`th[data-column="${of}"]`)!.getBoundingClientRect().width,
      );
    return { ...chosen, [first]: chosen[first] ?? now(first), [id]: now(id) };
  };
  const clamp = (width: number) => Math.round(Math.max(least, Math.min(most, width)));
  const drag = (id: string) => (e: PointerEvent<HTMLElement>) => {
    if (e.button) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const from = start(id);
    const x = e.clientX;
    const scrolled = box.current!.scrollLeft;
    held.current = undefined;
    handle.setPointerCapture(e.pointerId);
    handle.dataset.held = "";
    const move = (e: globalThis.PointerEvent) => {
      const by = e.clientX - x + box.current!.scrollLeft - scrolled;
      if (!held.current && Math.abs(by) < 3) return; // a click, or half of a double one
      held.current = { ...from, [id]: clamp(from[id]! + by) };
      fit(held.current);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      delete handle.dataset.held;
      if (held.current) store(JSON.stringify(held.current));
      held.current = undefined;
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end, { once: true });
  };
  const press = (id: string) => (e: KeyboardEvent) => {
    if (e.key === "Home") return e.preventDefault(), store("");
    const by = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!by) return;
    e.preventDefault();
    const from = start(id);
    store(JSON.stringify({ ...from, [id]: clamp(from[id]! + by) }));
  };
  // For a heading: which column it is, and the edge to drag.
  return (id: string, name: string) => ({
    column: id,
    edge: id !== last && (
      <span
        className="edge"
        role="separator"
        aria-orientation="vertical"
        aria-label={`Width of ${name}`}
        aria-valuenow={chosen[id] ?? usual[id]}
        aria-valuemin={least}
        aria-valuemax={most}
        title="Drag to resize. Double-click to reset all columns."
        tabIndex={0}
        onPointerDown={drag(id)}
        onDoubleClick={() => store("")}
        onKeyDown={press(id)}
      />
    ),
  });
}
