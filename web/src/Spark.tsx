import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { usePoll, type Chart, type NodeInfo } from "./api";
import { bytes, speed } from "./format";

const series = [
  { by: "up", name: "TX", rate: "uplink", total: "Up", icon: ArrowUp },
  { by: "down", name: "RX", rate: "downlink", total: "Down", icon: ArrowDown },
] as const;
// RX rises from the zero line and TX hangs below it, both on one scale. The
// line goes where the bars get tallest: this far down, in percent.
const zeros = [75, 60, 50, 40];

// The axis tops out on a round number of the unit people read.
function ceiling(peak: number) {
  let unit = 1;
  while (peak / unit >= 1000) unit *= 1024;
  const step = [1, 2, 3, 4, 6, 8, 10, 14, 20, 30, 40, 60, 80, 100, 140, 200, 300, 400, 600, 800, 1024].find(
    (s) => s * unit >= peak,
  );
  return Math.max(4, (step ?? 1024) * unit);
}
const tick = (n: number) => speed(n).replace(/\.0+ |(\.\d*[1-9])0+ /, "$1 ");

const two = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => two(d.getHours()) + ":" + two(d.getMinutes());
const day = (d: Date) =>
  d.toLocaleString(undefined, { month: "short", day: "numeric" });

// Round times along the bottom, clear of "Now" at the end.
function hours(chart: Chart) {
  const from = chart.Start * 1000;
  const span = chart.Width * chart.Points.length * 1000;
  const at = new Date(from);
  const [text, next] =
    span > 2 * 86400_000
      ? [day, () => at.setDate(at.getDate() + 1)]
      : span > 7200_000
        ? [clock, () => at.setHours(at.getHours() + 4)]
        : [clock, () => at.setMinutes(at.getMinutes() + 10)];
  if (text === day) at.setHours(0, 0, 0, 0);
  else if (span > 7200_000) at.setHours(at.getHours() - (at.getHours() % 4), 0, 0, 0);
  else at.setMinutes(at.getMinutes() - (at.getMinutes() % 10), 0, 0);
  const found: { left: number; text: string }[] = [];
  for (; at.getTime() < from + span; next()) {
    const left = (100 * (at.getTime() - from)) / span;
    if (left > 3 && left < 92) found.push({ left, text: text(at) });
  }
  return found;
}

export function TrafficChart({
  node,
  seconds,
}: {
  node: NodeInfo;
  seconds: string;
}) {
  const { data: fresh, error } = usePoll<Chart>(
    node.ID + "/history?seconds=" + seconds,
    seconds === "60" ? 1000 : Number(seconds) < 86400 ? 5000 : 30000,
  );
  // The last range stays, dimmed, until the next one is there.
  const kept = useRef<{ range: string; data: Chart }>(undefined);
  if (fresh) kept.current = { range: seconds, data: fresh };
  const { data, range = "" } = kept.current ?? {};
  const [cursor, point] = useState<number | null>(null);
  const [only, focus] = useState<"up" | "down">();
  const points = data?.Points ?? [];
  const peak = (by: "up" | "down") => Math.max(0, ...points.map((p) => p[by]));
  const [up, down] = [peak("up"), peak("down")];
  // The scale stays until something no longer fits or all of it is far too
  // small, or a live chart would change with every burst.
  const scale = useRef({ of: "", max: 0, zero: 0 });
  const of = range + only;
  const most = (at: number) =>
    only ? (only === "up" ? up : down) : Math.max(down, (up * at) / (100 - at));
  const old = scale.current;
  if (old.of !== of || most(old.zero) > old.max || most(old.zero) * 5 < old.max)
    scale.current = (only ? [100] : zeros)
      .map((zero) => ({ of, zero, max: ceiling(most(zero)) }))
      .reduce((a, b) => (b.zero / b.max > a.zero / a.max ? b : a));
  const { max, zero } = scale.current;
  if (error && !fresh)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable;
  const last = points.length - 1;
  const at = cursor === null ? undefined : points[cursor];
  const shown = series.filter((s) => !only || s.by === only);
  const apart = zero < 50 ? 1 : 0.5;
  const lines = [1, 0.5, 0, -0.5, -1]
    .filter((f) => f % apart === 0 && zero * (1 - f) <= 100)
    .map((f) => [zero * (1 - f), max * Math.abs(f)]);
  const when = (i: number) => {
    const [a, b] = [i, i + 1].map(
      (n) => new Date(((data?.Start ?? 0) + (data?.Width ?? 1) * n) * 1000),
    );
    return range === "60"
      ? clock(a) + ":" + two(a.getSeconds())
      : (range === "3600" ? "" : day(a) + ", ") + clock(a) + "–" + clock(b);
  };
  const inspect = (e: PointerEvent<HTMLDivElement>) => {
    if (last < 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((points.length * (e.clientX - box.left)) / box.width);
    point(Math.max(0, Math.min(last, i)));
  };
  const step = (e: KeyboardEvent) => {
    if (e.key === "Escape") return point(null);
    const to = {
      ArrowLeft: (cursor ?? last + 1) - 1,
      ArrowRight: (cursor ?? last) + 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    point(Math.max(0, Math.min(last, to)));
  };
  const sampled = points.some((p) => p.samples);
  return (
    <figure className={fresh || !data ? "plot" : "plot busy"}>
      <figcaption>
        {series.map((s) => (
          <button
            key={s.by}
            type="button"
            className={"series " + s.by}
            aria-pressed={only === s.by}
            title={only === s.by ? "Show TX and RX" : `Show only ${s.name}`}
            onClick={() => focus(only === s.by ? undefined : s.by)}
          >
            <i className="way"><s.icon size={18} strokeWidth={2.4} aria-hidden /></i>
            <span className="rate">
              <span className="name">{s.name}</span>
              <span className="sub">
                {live && (
                  <>
                    <span className="now">now</span>
                    <span>{speed(node.Status?.[s.rate] ?? 0)}</span>
                  </>
                )}
              </span>
            </span>
            <strong>{data ? bytes(data[s.total]) : "—"}</strong>
          </button>
        ))}
      </figcaption>
      <div className="balance" aria-hidden>
        {series.map((s) => (
          <i
            key={s.by}
            className={`series ${s.by}${only && only !== s.by ? " out" : ""}`}
            style={{ flexGrow: data?.[s.total] ?? 0, minWidth: data?.[s.total] ? 6 : 0 }}
          />
        ))}
      </div>
      <div
        className="plot-area"
        tabIndex={data ? 0 : undefined}
        role="img"
        aria-label={
          at?.samples
            ? `${when(cursor!)}: TX ${speed(at.up)}, RX ${speed(at.down)}`
            : "Sent (TX) and received (RX) rates. Use the arrow keys to read values."
        }
        onPointerDown={inspect}
        onPointerMove={inspect}
        onPointerLeave={() => point(null)}
        onPointerCancel={() => point(null)}
        onKeyDown={step}
        onBlur={() => point(null)}
      >
        {lines.map(([top, value]) => (
          <span key={top} className={value ? "grid-line" : "grid-line zero"} style={{ top: top + "%" }}>
            <span>{tick(value)}</span>
          </span>
        ))}
        {sampled && (
          <div key={of} className={at ? "cols reading" : "cols"} style={{ "--zero": zero + "%" } as CSSProperties}>
            {points.map((p, i) => (
              <span key={i} className={i === cursor ? "col at-cursor" : "col"}>
                {p.samples
                  ? shown.map(({ by }) => (
                      <i
                        key={by}
                        className={`bar series ${by}${by === "up" && !only ? " hangs" : ""}`}
                        style={{ height: (zero * p[by]) / max + "%", minHeight: p[by] ? 2 : 0 }}
                      />
                    ))
                  : <i className="gap" />}
              </span>
            ))}
          </div>
        )}
        {data && !sampled && <span className="no-samples">No samples yet</span>}
        {at && cursor !== null && (
          <div className="scrub" style={{ "--x": (100 * (cursor + 0.5)) / points.length + "%" } as CSSProperties}>
            <div className={cursor > last / 2 ? "at before" : "at"} aria-hidden>
              <b>{when(cursor)}</b>
              {at.samples > 0
                ? shown.map((s) => (
                    <span key={s.by} className={"series " + s.by}>
                      {s.name}
                      <em>{speed(at[s.by])}</em>
                    </span>
                  ))
                : "No samples"}
            </div>
          </div>
        )}
      </div>
      <div className="plot-axis">
        {range === "60" && <span>1 min ago</span>}
        {data &&
          range !== "60" &&
          hours(data).map((t) => (
            <span key={t.text} className={t.left > 78 ? "mark-at late" : "mark-at"} style={{ left: t.left + "%" }}>{t.text}</span>
          ))}
        <span>Now</span>
      </div>
    </figure>
  );
}
