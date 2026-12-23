// What the connection list can be narrowed to. Each filter is a parameter in
// the address, and the server applies it to everything it has kept.
import type { Connection } from "./api";
import type { Place } from "./route";

const day = 86400;
export const periods = [
  { value: "1h", label: "Last hour", seconds: 3600 },
  { value: "24h", label: "Last 24 hours", seconds: day },
  { value: "today", label: "Today", seconds: 0 },
  { value: "yesterday", label: "Yesterday", seconds: day },
  { value: "7d", label: "Last 7 days", seconds: 7 * day },
  { value: "30d", label: "Last 30 days", seconds: 30 * day },
];
export const sizes = [1, 10, 100, 1024].map((mb) => ({
  value: String(mb * 2 ** 20),
  label: mb < 1024 ? `Over ${mb} MB` : "Over 1 GB",
}));

// "2026-12-01T10:00~2026-12-02T11:30", where either end may be left out. The
// last minute is included.
function span(value: string) {
  const [from, to] = value.split("~").map((t) => (t ? new Date(t).getTime() : 0));
  return { from: from || 0, to: to ? to + 60_000 : 0 };
}
const short = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export function periodName(value: string) {
  const known = periods.find((p) => p.value === value);
  if (known) return known.label;
  const { from, to } = span(value);
  if (from && to) return `${short(from)} – ${short(to - 60_000)}`;
  return from ? "Since " + short(from) : to ? "Until " + short(to - 60_000) : "Any time";
}
export const sizeName = (value: string) =>
  sizes.find((s) => s.value === value)?.label ?? `Over ${Number(value).toLocaleString()} bytes`;

function period(value: string): Record<string, number> {
  const midnight = (back: number) => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
  };
  if (value === "today") return { from: midnight(0) };
  if (value === "yesterday") return { from: midnight(1), to: midnight(0) };
  // Counted by the server, so that the request stays the same from poll to poll.
  const known = periods.find((p) => p.value === value);
  return known ? { since: known.seconds } : span(value);
}

// The parameters of a request for these filters.
export function request(params: Place["params"]) {
  const query = new URLSearchParams();
  for (const name of ["device", "site", "group", "rule", "route", "port", "network", "size"]) {
    const value = params.get(name);
    if (value || (value === "" && name === "rule")) query.set(name, value);
  }
  for (const [name, value] of Object.entries(period(params.get("date") ?? "")))
    if (value) query.set(name, String(value));
  return String(query);
}

// The server's part of the search, for a list that was captured: the text, the
// date and the size. "now" is when that was.
export function matches(c: Connection, params: Place["params"], text: string, now: number) {
  const { since, from, to } = period(params.get("date") ?? "");
  const start = since ? now - since * 1000 : from;
  if ((start && c.Started < start) || (to && c.Started >= to)) return false;
  if (c.Up + c.Down < (Number(params.get("size")) || 0)) return false;
  return (
    !text ||
    [c.Domain, c.Destination, c.Source, c.Outbound, c.Rule, c.App, ...(c.Chain ?? [])]
      .join(" ")
      .toLowerCase()
      .includes(text.toLowerCase())
  );
}
