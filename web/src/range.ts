// The time range a page shows: the last so many seconds, "86400", or from one
// time to another, "1798000000-1798003600" in Unix seconds.
import { duration } from "./format";

const hour = 3600, day = 86400;
export const presets = [
  { seconds: 900, text: "Last 15 minutes" },
  { seconds: hour, text: "Last hour" },
  { seconds: 3 * hour, text: "Last 3 hours" },
  { seconds: 6 * hour, text: "Last 6 hours" },
  { seconds: 12 * hour, text: "Last 12 hours" },
  { seconds: day, text: "Last 24 hours" },
  { seconds: 2 * day, text: "Last 2 days" },
  { seconds: 7 * day, text: "Last 7 days" },
  { seconds: 30 * day, text: "Last 30 days" },
];
export const longest = 31 * day;

// Times are in milliseconds. Without from and to it ends now.
export function parseRange(range: string): { seconds: number; from?: number; to?: number } {
  const [from, to] = range.split("-").map(Number);
  return to ? { seconds: to - from, from: from * 1000, to: to * 1000 } : { seconds: from };
}
export const between = (from: number, to: number) =>
  Math.floor(from / 1000) + "-" + Math.ceil(to / 1000);
// It is over, so what it holds no longer changes.
export const isPast = (range: string) => (parseRange(range).to ?? Infinity) < Date.now() - 60_000;
export const queryOf = (range: string) => {
  const [from, to] = range.split("-");
  return to ? `from=${from}&to=${to}` : "seconds=" + from;
};

const date = (ms: number) => {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return "";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
};
const hm = (ms: number, exact: boolean) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: exact ? "2-digit" : undefined,
    hour12: false,
  });
// The date only where it is not today's.
export const stamp = (ms: number, exact = false) =>
  [date(ms), hm(ms, exact)].filter(Boolean).join(", ");
export function spanName(from: number, to: number) {
  const exact = from % 60_000 > 0 || to % 60_000 > 0;
  const one = new Date(from).toDateString() === new Date(to).toDateString();
  return `${stamp(from, exact)} – ${one ? hm(to, exact) : stamp(to, exact) || hm(to, exact)}`;
}
// How far back it goes, short enough for the head of a column.
export const ago = (seconds: number) =>
  (seconds < hour ? `${Math.round(seconds / 60)} min`
    : seconds < 2 * day ? `${Math.round(seconds / hour)}h`
    : `${Math.round(seconds / day)}d`) + " ago";
export function rangeName(range: string) {
  const { seconds, from, to } = parseRange(range);
  if (from && to) return spanName(from, to);
  return presets.find((p) => p.seconds === seconds)?.text ?? "Last " + duration(seconds * 1000);
}
