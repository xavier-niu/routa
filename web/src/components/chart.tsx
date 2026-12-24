// What the charts share.
import { useCallback, useRef, useState, type PointerEvent, type ReactNode } from "react";

// The ref is a function, so a chart that goes and comes back is watched again.
export function useWidth<T extends HTMLElement>() {
  const [width, set] = useState(0);
  const ref = useCallback((el: T | null) => {
    if (!el) return;
    set(Math.round(el.clientWidth));
    const watch = new ResizeObserver(([e]) => set(Math.round(e.contentRect.width)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

// A small note beside the pointer. Put `note` inside an element with "chart".
// It keeps its own state, so following the pointer never redraws the chart.
type Spot = { x: number; y: number; body: ReactNode } | undefined;
function Note({ bind }: { bind: { current?: (at: Spot) => void } }) {
  const [at, set] = useState<Spot>();
  bind.current = set;
  return at ? (
    <div className="note" style={{ left: at.x, top: at.y }} aria-hidden>
      {at.body}
    </div>
  ) : null;
}
export function useNote() {
  const bind = useRef<(at: Spot) => void>(undefined);
  const set = (at: Spot) => bind.current?.(at);
  const on = (body: ReactNode) => {
    const move = (e: PointerEvent<Element>) => {
      const box = e.currentTarget.closest(".chart")!.getBoundingClientRect();
      const x = e.clientX - box.left;
      set({ x: Math.max(100, Math.min(box.width - 100, x)), y: e.clientY - box.top, body });
    };
    return { onPointerEnter: move, onPointerMove: move, onPointerLeave: () => set(undefined) };
  };
  return { on, note: <Note bind={bind} /> };
}
