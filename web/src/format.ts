// Two decimals from a gigabyte up, where one would hide 100 MB.
export function bytes(n: number): string {
  if (n >= 2 ** 40) return `${(n / 2 ** 40).toFixed(2)} TB`;
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(2)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10)
    return `${(n / (1 << 10)).toFixed(n >= 10 << 10 ? 0 : 1)} KB`;
  return `${Math.round(n)} B`;
}

// Megabits per second, as lines are sold. The unit stays, so that numbers in a
// list compare at a glance.
export const megabits = (bps: number) => (bps * 8) / 1e6;
export function mbps(bps: number): string {
  const n = megabits(bps);
  return n < 0.005 ? "0" : n.toFixed(n < 9.995 ? 2 : n < 99.95 ? 1 : 0);
}
// With its unit, and told apart from nothing at all however slow.
export const speed = (bps: number) =>
  (bps > 0 && mbps(bps) === "0" ? "<0.01" : mbps(bps)) + " Mb/s";

// duration keeps one unit when it is exact enough: "5 min", "1 h 20 min".
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

export const time = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

// The heading of a stretch of the connection list: an hour or a whole day.
export function stretch(ms: number, hourly: boolean) {
  const from = new Date(ms);
  if (hourly) from.setMinutes(0, 0, 0);
  else from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  if (hourly) to.setTime(+from + 3600_000);
  else to.setDate(to.getDate() + 1);
  const name = day(ms);
  return {
    from: +from,
    to: +to,
    name: hourly ? time(+from).slice(0, 5) : name,
    day: hourly && name !== "Today" ? name : "",
  };
}

export function day(ms: number): string {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (ms >= +start) return "Today";
  start.setDate(start.getDate() - 1);
  if (ms >= +start) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

// clock leaves the date out for today, so a column of times stays short.
export function clock(ms: number): string {
  const t = new Date(ms);
  return t.toDateString() === new Date().toDateString()
    ? time(ms)
    : t.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
        " " +
        time(ms);
}

// The day, or the time when it was today: for where a line is short.
export const lately = (ms: number) => clock(ms).split(/ (?=\d+:)|:\d+$/)[0];

export const count = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;
