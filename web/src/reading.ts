// Keeps a list still while someone is reading it, and puts them back where
// they were when they return to it.
import { useEffect, useRef, useState, type RefObject } from "react";

// What a page looked like, per entry in the browser's history.
const memory = new Map<string, unknown>();
let entry = "";
let returned = false;
function enter() {
  returned = !!history.state?.at;
  if (!returned)
    history.replaceState({ at: Date.now() + "-" + Math.random() }, "");
  entry = history.state.at;
}
enter();
// The pages do this themselves, once their rows are there.
history.scrollRestoration = "manual";
// Added on import, so it runs before React draws the new page.
window.addEventListener("hashchange", enter);

export const recall = <T>(name: string) =>
  memory.get(entry + name) as T | undefined;
export const remember = (name: string, value: unknown) =>
  void memory.set(entry + name, value);

// State that is there again after the back button, but not on a fresh visit.
export function usePlaced<T>(name: string, initial: T) {
  const [value, set] = useState<T>(() => recall<T>(name) ?? initial);
  useEffect(() => remember(name, value));
  return [value, set] as const;
}

// Restores the scroll position on return. Rows may still be loading, so it
// keeps trying briefly, and gives up as soon as the person moves.
export function useScrollMemory(
  page: string,
  node?: string,
) {
  const last = useRef(node);
  useEffect(() => {
    const el = document.documentElement;
    const same = last.current === undefined || last.current === node;
    last.current = node;
    const target = (returned && same && recall<number>("scroll")) || 0;
    el.scrollTop = target;
    let waiting = target > 0;
    const until = performance.now() + 3000;
    const again = () => {
      if (!waiting) return;
      el.scrollTop = target;
      if (Math.abs(el.scrollTop - target) < 2 || performance.now() > until)
        waiting = false;
      else requestAnimationFrame(again);
    };
    again();
    const moved = () => (waiting = false);
    const save = () => waiting || remember("scroll", el.scrollTop);
    const moves = ["wheel", "touchstart", "pointerdown", "keydown"];
    moves.forEach((m) => window.addEventListener(m, moved, { passive: true }));
    window.addEventListener("scroll", save, { passive: true });
    return () => {
      waiting = false;
      moves.forEach((m) => window.removeEventListener(m, moved));
      window.removeEventListener("scroll", save);
    };
  }, [page, node]);
}

// True while the pointer or keyboard is in the list, or it is scrolled down.
export function useReading(list: RefObject<HTMLElement | null>, on = true) {
  const [reading, set] = useState(false);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let over = false;
    let focus = false;
    const check = () => set(over || focus || window.scrollY > 120 || el.scrollTop > 120);
    const listen = (target: EventTarget, type: string, fn: (e: Event) => void) => {
      const run = (e: Event) => (fn(e), check());
      target.addEventListener(type, run, { passive: true });
      return () => target.removeEventListener(type, run);
    };
    const stop = [
      listen(el, "pointerenter", (e) => {
        over = (e as PointerEvent).pointerType === "mouse";
      }),
      listen(el, "pointerleave", () => (over = false)),
      listen(el, "focusin", (e) => {
        focus = (e.target as HTMLElement).matches(":focus-visible");
      }),
      listen(el, "focusout", () => (focus = false)),
      listen(window, "scroll", () => {}),
      listen(el, "scroll", () => {}), // a wide table scrolls by itself
    ];
    check();
    return () => stop.forEach((fn) => fn());
  }, [list, on]);
  return reading;
}
