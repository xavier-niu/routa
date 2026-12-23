import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { request } from "./api";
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

export function useMedia(query: string) {
  return useSyncExternalStore(
    (fn) => {
      const media = matchMedia(query);
      media.addEventListener("change", fn);
      return () => media.removeEventListener("change", fn);
    },
    () => matchMedia(query).matches,
  );
}

// A number that moves to its target instead of jumping there. A new subject is
// a different number, which starts at its own value.
export function useGlide(target: number, subject: string, ms = 320) {
  const [now, set] = useState({ value: target, subject });
  const at = useRef(target);
  useEffect(() => {
    const from = at.current;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still || now.subject !== subject || from === target) {
      at.current = target;
      set({ value: target, subject });
      return;
    }
    const start = performance.now();
    let frame = 0;
    const move = (time: number) => {
      const t = Math.min(1, Math.max(0, (time - start) / ms));
      at.current = t < 1 ? from + (target - from) * (1 - (1 - t) ** 3) : target;
      set({ value: at.current, subject });
      if (t < 1) frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
    return () => cancelAnimationFrame(frame);
    // Only a new target starts a move; its own steps must not.
  }, [target, subject, ms]);
  return now.subject === subject ? now.value : target;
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

// How this account shows its tailnet addresses. The server keeps it, and every
// component that shows a device reads it here.
export type Device = { name: string; icon: string };
type Names = Record<string, string>;
let devices: Record<string, Device> = {};
let names: Names = {};
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
function show(next: typeof devices) {
  devices = next;
  names = {};
  for (const [ip, d] of Object.entries(next)) if (d.name) names[ip] = d.name;
  listeners.forEach((fn) => fn());
}
export const useNames = () => useSyncExternalStore(subscribe, () => names);
export const useDeviceIcon = (ip: string) =>
  useSyncExternalStore(subscribe, () => devices[ip]?.icon || "desktop");

export async function saveDevice(ip: string, device: Device) {
  await request("devices", "PUT", { [ip]: device });
  show({ ...devices, [ip]: device });
}

// Takes what came with the session. Earlier versions kept names in the
// browser: those move to the account, which wins where both have one.
export function loadDevices(known: typeof devices) {
  const key = "routa.names";
  let old: Names = {};
  try {
    old = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    // nothing to move
  }
  const missing: typeof devices = {};
  for (const [ip, name] of Object.entries(old))
    if (!known[ip]?.name) missing[ip] = { name, icon: known[ip]?.icon ?? "" };
  show({ ...known, ...missing });
  if (Object.keys(old).length)
    (Object.keys(missing).length ? request("devices", "PUT", missing) : Promise.resolve())
      .then(() => localStorage.removeItem(key))
      .catch(() => {}); // tried again on the next visit
}
