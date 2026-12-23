import { createContext, useState, useEffect } from "react";
export const AdminAccess = createContext(false);
export type NodeInfo = {
  ID: string;
  Name: string;
  Version: string;
  Online: boolean;
  Traffic: string;
  Connections: string;
  RetentionDays: number;
  Errors: Record<string, string>;
  Status?: {
    memory?: number;
    connectionsIn?: number;
    trafficAvailable?: boolean;
    downlink?: number;
    uplink?: number;
    uplinkTotal?: number;
    downlinkTotal?: number;
  };
};
export type Fleet = { instances: NodeInfo[]; demo: boolean; days: number };
export type Connection = {
  ID: string;
  Domain: string;
  App: string;
  Source: string;
  Destination: string;
  Network: string;
  Outbound: string;
  Chain?: string[] | null;
  Rule: string;
  Started: number;
  Ended: number;
  Up: number;
  Down: number;
};
// Every connection of a time range, those alike added up: see summary.go.
export type Summed = {
  From: number;
  Oldest?: number;
  Devices: string[];
  Sites: string[];
  Rules: string[];
  Paths: string[][];
  Rows: number[][];
};
export type Group = {
  tag: string;
  selectable: boolean;
  type: string;
  selected: string;
  items?: { tag: string; type: string; urlTestDelay?: number }[];
};
export type Chart = {
  Points: { up: number; down: number; samples: number }[];
  Up: number;
  Down: number;
  Start: number;
  Width: number;
};
export type Openings = { Points: number[]; Total: number; Start: number; Width: number; From: number; End: number };
export const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
// When a device was last active, kept longer than its connections.
export type Known = { Address: string; Last: number };

export function usePoll<T>(path: string, delay = 2000, paused = false, timeout = 12_000) {
  const [value, set] = useState<{ path: string; data?: T; error?: boolean }>({
    path,
  });
  useEffect(() => {
    let stopped = false,
      timer: number;
    const read = async () => {
      // Sooner than usual when there is nothing to show yet.
      let wait = Math.min(delay, 10_000);
      if (!document.hidden && !paused) {
        try {
          const r = await fetch("/api/" + path, {
            signal: AbortSignal.timeout(timeout),
          });
          if (r.status === 401) window.dispatchEvent(new Event("signed-out"));
          if (!r.ok) throw Error();
          const data = await r.json();
          if (!stopped) set({ path, data });
          wait = delay;
        } catch {
          if (!stopped)
            set((old) => ({
              path,
              error: true,
              data: old.path === path ? old.data : undefined,
            }));
        }
      }
      if (!stopped) timer = window.setTimeout(read, wait);
    };
    read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, delay, paused, timeout]);
  return value.path === path ? value : { path };
}
export async function control(id: string, body: Record<string, string>) {
  const r = await fetch("/api/" + id + "/control", {
    method: "POST",
    headers: { "X-Routa": "1", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error("Action failed");
}

export type User = {
  ID: number;
  Email: string;
  Role: "admin" | "viewer" | "pending" | "disabled";
};
export type Session = {
  user: User;
  demo: boolean;
  setup: boolean;
  devices: Record<string, { name: string; icon: string }>;
};
export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const unavailable =
    method === "GET"
      ? "Couldn’t reach Routa. Check your network or proxy and refresh the page."
      : "Couldn’t confirm your changes. Check your network or proxy and refresh before trying again.";
  let response: Response;
  try {
    response = await fetch("/api/" + path, {
      method,
      headers: { "X-Routa": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw Error(unavailable);
  }
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (type.includes("text/html")) throw Error(unavailable);
  if (response.status === 401 && path !== "login")
    window.dispatchEvent(new Event("signed-out"));
  if (!response.ok) {
    const message = type.startsWith("text/plain")
      ? (await response.text()).trim()
      : "";
    if (!message || message.startsWith("<") || message.length > 512)
      throw Error(unavailable);
    throw Error(message);
  }
  if (!type.startsWith("application/json")) throw Error(unavailable);
  return response.json();
}
