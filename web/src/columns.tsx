// Columns that can be moved and resized, in a table that scrolls sideways once
// they no longer fit.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useStored } from "./hooks";
import { recall, remember } from "./reading";

type Widths = Partial<Record<string, number>>;
const least = 64;
const most = 900;

function read(text: string, ids: readonly string[]): Widths {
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

// The order last chosen. A column it does not know yet goes last, and the first
// one is what the row is about, so it stays.
function useOrder<K extends string>(
  box: RefObject<HTMLElement | null>,
  list: string,
  usual: K[],
) {
  const [text, store] = useStored("routa.order." + list, "");
  const kept = text.split(",").filter((id): id is K => usual.includes(id as K));
  const order = [...new Set([usual[0], ...kept, ...usual])];
  const now = useRef(order);
  now.current = order;
  const heading = (id: string) =>
    box.current?.querySelector<HTMLElement>(`th[data-column="${id}"]`);
  // The nearest column on a side that is shown and can give up its place.
  const beside = (id: K, side: 1 | -1) => {
    for (let i = now.current.indexOf(id) + side; i > 0 && i < now.current.length; i += side)
      if (heading(now.current[i])?.offsetWidth) return now.current[i];
  };
  const swap = (id: K, other: K) => {
    const next = now.current.filter((c) => c !== id);
    const after = now.current.indexOf(other) > now.current.indexOf(id);
    next.splice(next.indexOf(other) + +after, 0, id);
    // At once: where things are now decides what the next step does.
    flushSync(() => store(next.join()));
  };

  // A finger scrolls the table, unless it held a heading first.
  const held = useRef(false);
  useEffect(() => {
    const el = box.current;
    const still = (e: TouchEvent) => held.current && e.preventDefault();
    el?.addEventListener("touchmove", still, { passive: false });
    return () => el?.removeEventListener("touchmove", still);
  }, [box]);
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);
  const grab = (id: K) => (e: PointerEvent<HTMLElement>) => {
    if (e.button || !e.isPrimary || (e.target as Element).closest(".edge")) return;
    stop.current();
    const from = e.clientX;
    const inside = from - heading(id)!.getBoundingClientRect().left;
    let x = from;
    let frame = 0;
    const lift = () => {
      held.current = true;
      heading(id)!.dataset.moving = "";
      frame = requestAnimationFrame(step);
    };
    const step = () => {
      const el = box.current;
      let th = heading(id);
      if (!el || !th) return stop.current();
      const view = el.getBoundingClientRect();
      if (x > view.right - 40) el.scrollLeft += 8;
      else if (x < view.left + 40) el.scrollLeft -= 8;
      const left = x - inside;
      const right = left + th.offsetWidth;
      const middle = (other: K) => {
        const b = heading(other)!.getBoundingClientRect();
        return b.left + b.width / 2;
      };
      const [before, after] = [beside(id, -1), beside(id, 1)];
      if (after && right > middle(after)) swap(id, after);
      else if (before && left < middle(before)) swap(id, before);
      th = heading(id)!;
      th.style.transform = "";
      th.style.transform = `translateX(${left - th.getBoundingClientRect().left}px)`;
      frame = requestAnimationFrame(step);
    };
    const hold = e.pointerType === "mouse" ? 0 : window.setTimeout(lift, 300);
    const move = (e: globalThis.PointerEvent) => {
      x = e.clientX;
      if (held.current || Math.abs(x - from) < 5) return;
      if (hold) stop.current();
      else lift();
    };
    const drop = () => {
      // The click that ends a drag is not one on the heading.
      if (held.current) {
        const ignore = (e: MouseEvent) => (e.preventDefault(), e.stopPropagation());
        window.addEventListener("click", ignore, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", ignore, true));
      }
      stop.current();
    };
    stop.current = () => {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      held.current = false;
      const th = heading(id);
      if (th) {
        th.style.transform = "";
        delete th.dataset.moving;
      }
      stop.current = () => {};
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
  };
  const press = (id: K) => (e: KeyboardEvent<HTMLElement>) => {
    const side = ({ ArrowLeft: -1, ArrowRight: 1 } as const)[e.key as "ArrowLeft"];
    if (!side || !e.shiftKey || (e.target as Element).closest(".edge")) return;
    e.preventDefault();
    const other = beside(id, side);
    if (!other) return;
    swap(id, other);
    heading(id)?.querySelector("button")?.focus();
  };
  const grip = (id: K) =>
    id === usual[0]
      ? undefined
      : {
          onPointerDown: grab(id),
          onKeyDown: press(id),
          title: "Drag to move, or press Shift and an arrow key",
        };
  return [order, grip] as const;
}

// "usual" has the width of every column in order. The first takes the room that
// is left, until a width is chosen for it; from then on the last one does.
export function useColumns<K extends string>(
  box: RefObject<HTMLElement | null>,
  list: string,
  usual: Record<K, number>,
) {
  const [ids, grip] = useOrder(box, list, Object.keys(usual) as K[]);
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
      const id = th.dataset.column as K;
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
  const start = (id: K): Widths => {
    const now = (of: string) =>
      Math.round(
        box.current!.querySelector<HTMLElement>(`th[data-column="${of}"]`)!.getBoundingClientRect().width,
      );
    return { ...chosen, [first]: chosen[first] ?? now(first), [id]: now(id) };
  };
  const clamp = (width: number) => Math.round(Math.max(least, Math.min(most, width)));
  const drag = (id: K) => (e: PointerEvent<HTMLElement>) => {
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
  const press = (id: K) => (e: KeyboardEvent) => {
    if (e.key === "Home") return e.preventDefault(), store("");
    const by = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!by) return;
    e.preventDefault();
    const from = start(id);
    store(JSON.stringify({ ...from, [id]: clamp(from[id]! + by) }));
  };
  // The columns in order and, for a heading, which one it is and its handles.
  const heading = (id: K, name: string) => ({
    column: id,
    grip: grip(id),
    edge: id !== last && (
      <span
        className="edge"
        role="separator"
        aria-orientation="vertical"
        aria-label={`Width of ${name}`}
        aria-valuenow={chosen[id] ?? usual[id]}
        aria-valuemin={least}
        aria-valuemax={most}
        title="Drag to resize. Double-click to reset all widths."
        tabIndex={0}
        onPointerDown={drag(id)}
        onDoubleClick={() => store("")}
        onKeyDown={press(id)}
      />
    ),
  });
  return [ids, heading] as const;
}
