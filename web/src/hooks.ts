import { useState, useEffect } from "react";
// useStored is state remembered on this device (localStorage). ok rejects
// values that are no longer valid.
export function useStored(
  key: string,
  fallback: string,
  ok: (v: string) => boolean = () => true,
): [string, (v: string) => void] {
  const [v, setV] = useState(() => {
    try {
      const s = localStorage.getItem(key);
      return s !== null && ok(s) ? s : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (next: string) => {
    setV(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* fine without it */
    }
  };
  return [v, set];
}

// useDebounced follows value after ms of quiet, so typing does not filter
// hundreds of rows on every key.
export function useDebounced<T>(value: T, ms = 150): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}
