import { useMemo, useRef, useState } from "react";
import { usePoll, type NodeInfo } from "../api";
import { bytes } from "../format";
import { isPast, parseRange, queryOf, spanName } from "../range";
import { ceiling } from "../Spark";
import { DevicePicker } from "./DevicePicker";
import { useNote, useWidth } from "./chart";

type Amounts = {
  Edges: number[]; // in seconds, one more than there are bars
  Bars: { Up: number; Down: number; Samples: number }[];
};

// Minutes in a bar: at most about thirty of them, and days from five days on.
const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 1440];
const stepOf = (seconds: number) =>
  seconds > 4 * 86400 ? 1440 : (steps.find((m) => seconds / 60 / m <= 31) ?? 1440);

// Where one bar ends and the next begins, by the clock of this browser: a day
// can have 23 or 25 hours.
function cutsOf(from: number, to: number, minutes: number) {
  const t = new Date(from);
  if (minutes < 60) t.setMinutes(Math.floor(t.getMinutes() / minutes) * minutes, 0, 0);
  else t.setHours(Math.floor(t.getHours() / (minutes / 60)) * (minutes / 60), 0, 0, 0);
  const cuts: number[] = [];
  for (;;) {
    if (minutes < 60) t.setTime(t.getTime() + minutes * 60_000);
    else t.setHours(t.getHours() + minutes / 60);
    if (t.getTime() >= to) return cuts;
    if (t.getTime() > from) cuts.push(t.getTime() / 1000);
  }
}

// The largest unit that is not above the peak, for a scale of round numbers.
const units = ["B", "KB", "MB", "GB", "TB", "PB"];
function scaleOf(peak: number) {
  const k = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, peak)) / 10)));
  const top = ceiling(peak / 1024 ** k, 1);
  return { max: top * 1024 ** k, tick: (part: number) => `${+(top * part).toFixed(2)} ${units[k]}` };
}

const ways = [
  { by: "Down", name: "RX", series: "down" },
  { by: "Up", name: "TX", series: "up" },
] as const;

// How much went through in each hour or day, of all devices or of one. The bars
// are cut where hours and days begin, so the first and the last can be short;
// together they are the totals of the Traffic card.
export function TotalTraffic({ node, range: wanted, devices }: { node: NodeInfo; range: string; devices: boolean }) {
  const [device, choose] = useState("");
  const { on, note } = useNote();
  const [ref, width] = useWidth<HTMLDivElement>();
  const span = parseRange(wanted);
  const now = Date.now();
  const minutes = stepOf(span.seconds);
  const cuts = cutsOf(span.from ?? now - span.seconds * 1000, Math.min(span.to ?? now, now), minutes).join();
  const { data: fresh, error } = usePoll<Amounts>(
    `${node.ID}/amounts?${queryOf(wanted)}&cuts=${cuts}${device && "&device=" + encodeURIComponent(device)}`,
    isPast(wanted) ? 3600_000 : span.seconds <= 86400 ? 10_000 : span.seconds <= 604800 ? 30_000 : 300_000,
    false,
    60_000,
  );
  // The last bars stay, dimmed, until the next ones are there.
  const kept = useRef<{ data: Amounts; of: string; minutes: number }>(undefined);
  const of = wanted + device;
  if (fresh) kept.current = { data: fresh, of, minutes };
  const { data, minutes: step = minutes } = kept.current ?? {};
  const busy = !fresh && !!kept.current && kept.current.of !== of;
  const bars = data?.Bars ?? [];
  const up = bars.reduce((sum, b) => sum + b.Up, 0);
  const down = bars.reduce((sum, b) => sum + b.Down, 0);
  const { max, tick } = scaleOf(Math.max(...bars.map((b) => b.Up + b.Down), 0));

  // Names of the times that fit below the bars.
  const labels = useMemo(() => {
    const edges = data?.Edges.slice(0, -1) ?? [];
    const room = Math.max(3, Math.floor(width / 72));
    const date = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    if (step === 1440) {
      const each = Math.ceil(edges.length / room);
      return edges.map((t, i) => ((edges.length - 1 - i) % each ? "" : date(new Date(t * 1000))));
    }
    const all = edges.length * step;
    const apart = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440].find((m) => m % step === 0 && all / m <= room) ?? 1440;
    return edges.map((t) => {
      const d = new Date(t * 1000);
      if (d.getSeconds() || (d.getHours() * 60 + d.getMinutes()) % apart) return "";
      // Over more than a day, midnight says which day begins.
      return all > 1500 && !d.getHours() && !d.getMinutes()
        ? date(d)
        : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    });
  }, [data, step, width]);

  return (
    <section className="panel">
      <header className="section-head">
        <h2>Total traffic</h2>
        {devices && <DevicePicker of="Total traffic" device={device} choose={choose} />}
      </header>
      {error && !fresh ? (
        <p className="notice">Couldn’t load total traffic. Retrying…</p>
      ) : (
        <div className={"chart totals" + (busy ? " busy" : "")} ref={ref}>
          <ul>
            <li><b>{data ? bytes(up + down) : "—"}</b></li>
            <li className="series up"><i />TX <b>{data ? bytes(up) : "—"}</b></li>
            <li className="series down"><i />RX <b>{data ? bytes(down) : "—"}</b></li>
          </ul>
          <div
            className="totals-plot"
            role="img"
            aria-label={`Traffic per ${step === 1440 ? "day" : step === 60 ? "hour" : step < 60 ? step + " minutes" : step / 60 + " hours"}: ${bytes(up)} sent, ${bytes(down)} received`}
          >
            {[1, 0.5, 0].map((f) => (
              <span key={f} className="grid-line" style={{ top: 100 - f * 100 + "%" }}>
                <span>{!f ? "0" : up + down > 0 && tick(f)}</span>
              </span>
            ))}
            {bars.map((b, i) => (
              <span
                key={data!.Edges[i]}
                className="slot"
                {...on(
                  <>
                    <b>{spanName(data!.Edges[i] * 1000, data!.Edges[i + 1] * 1000)}</b>
                    {b.Samples || b.Up + b.Down ? (
                      <>
                        <span className="by series up"><i />TX<em>{bytes(b.Up)}</em></span>
                        <span className="by series down"><i />RX<em>{bytes(b.Down)}</em></span>
                        <span className="by">Total<em>{bytes(b.Up + b.Down)}</em></span>
                      </>
                    ) : (
                      <span>No samples</span>
                    )}
                  </>,
                )}
              >
                {b.Up + b.Down > 0 && (
                  // Both directions are kept apart where they are thick enough.
                  <span className={Math.min(b.Up, b.Down) < max / 50 ? "bar" : "bar cut"} style={{ height: (100 * (b.Up + b.Down)) / max + "%" }}>
                    {ways.map((w) => b[w.by] > 0 && <i key={w.by} className={"series " + w.series} style={{ flexGrow: b[w.by] }} />)}
                  </span>
                )}
              </span>
            ))}
            {data && !bars.some((b) => b.Samples || b.Up + b.Down) && (
              <span className="no-samples">{span.to ? "No samples" : "No samples yet"}</span>
            )}
          </div>
          <div className="totals-axis" aria-hidden>
            {labels.map((text, i) => <span key={i}><span>{text}</span></span>)}
          </div>
          {note}
        </div>
      )}
    </section>
  );
}
