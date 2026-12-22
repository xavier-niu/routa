import { useState, useEffect, useSyncExternalStore } from "react";
// useStored is state remembered on this device (localStorage).
export function useStored(
  key: string,
  fallback: string,
): [string, (v: string) => void] {
  const [v, setV] = useState(() => {
    try {
      return localStorage.getItem(key) ?? fallback;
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

// A small JSON value kept in this browser and shared by every component that
// reads it.
function saved<T>(key: string, fallback: T) {
  let value = fallback;
  try {
    value = JSON.parse(localStorage.getItem(key) ?? "") ?? fallback;
  } catch {
    // nothing saved yet
  }
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const set = (next: T) => {
    value = next;
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // kept for this visit only
    }
    listeners.forEach((fn) => fn());
  };
  return () => [useSyncExternalStore(subscribe, () => value), set] as const;
}

// Names people give to tailnet addresses.
export const useNames = saved<Record<string, string>>("routa.names", {});
