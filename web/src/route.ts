// The address bar is the state: every page, device and filter has a link, so
// the back button works and a view can be shared.
import { useSyncExternalStore } from "react";

export const pages = [
  "Overview",
  "Connections",
  "Devices",
  "Sites",
  "Outbounds",
  "Logs",
  "Agent",
  "Settings",
] as const;
export type Page = (typeof pages)[number];
export type Place = { page: Page; key?: string; params: URLSearchParams };

export function parse(hash: string): Place {
  const [path, query = ""] = hash.replace(/^#/, "").split(/\?(.*)/s);
  const [name, ...rest] = path.split("/");
  const page = ["admin", "mcp"].includes(name)
    ? "Settings"
    : (pages.find((p) => p.toLowerCase() === name) ?? "Overview");
  let key: string | undefined;
  try {
    if (rest.length) key = decodeURIComponent(rest.join("/"));
  } catch {
    // a mangled link opens the list instead
  }
  return { page, key, params: new URLSearchParams(query) };
}

export function link(
  page: Page,
  options: { key?: string; params?: Record<string, string | undefined> } = {},
) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(options.params ?? {}))
    if (v !== undefined) query.set(k, v);
  return (
    "#" +
    page.toLowerCase() +
    (options.key !== undefined ? "/" + encodeURIComponent(options.key) : "") +
    (String(query) ? "?" + query : "")
  );
}

const subscribe = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
export const useHash = () =>
  useSyncExternalStore(subscribe, () => location.hash);
