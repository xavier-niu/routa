import { ChevronDown, Gauge, Radio } from "lucide-react";
// Charts that show what a list cannot: shares, paths, rhythm and proportion.
// Every mark links to the connections behind it.
import { Fragment, memo, useCallback, useMemo, useRef, useState, type PointerEvent, type CSSProperties, type ReactNode } from "react";
import { usePoll } from "../api";
import { useAudit } from "../data";
import { amount as amountOf, groupBy, quiet, valueOf, type Bundle, type Summary } from "../flows";
import { bytes, clock, count, mbps, megabits } from "../format";
import { useMedia, useNames, useStored } from "../hooks";
import { parseRange } from "../range";
import { link } from "../route";
import { DeviceName, RangeAxis } from "./audit";
import { Segmented } from "./controls";
import { ActiveDot, deviceHue, groupHue, GroupTag } from "./marks";

// The ref is a function, so a chart that goes and comes back is watched again.
function useWidth<T extends HTMLElement>() {
  const [width, set] = useState(0);
  const ref = useCallback((el: T | null) => {
    if (!el) return;
    set(Math.round(el.clientWidth));
    const watch = new ResizeObserver(([e]) => set(Math.round(e.contentRect.width)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

// A small note beside the pointer. Put `note` inside an element with "chart".
// It keeps its own state, so following the pointer never redraws the chart.
type Spot = { x: number; y: number; body: ReactNode } | undefined;
function Note({ bind }: { bind: { current?: (at: Spot) => void } }) {
  const [at, set] = useState<Spot>();
  bind.current = set;
  return at ? (
    <div className="note" style={{ left: at.x, top: at.y }} aria-hidden>
      {at.body}
    </div>
  ) : null;
}
function useNote() {
  const bind = useRef<(at: Spot) => void>(undefined);
  const set = (at: Spot) => bind.current?.(at);
  const on = (body: ReactNode) => {
    const move = (e: PointerEvent<Element>) => {
      const box = e.currentTarget.closest(".chart")!.getBoundingClientRect();
      const x = e.clientX - box.left;
      set({ x: Math.max(100, Math.min(box.width - 100, x)), y: e.clientY - box.top, body });
    };
    return { onPointerEnter: move, onPointerMove: move, onPointerLeave: () => set(undefined) };
  };
  return { on, note: <Note bind={bind} /> };
}
const Amounts = ({ of }: { of: { up: number; down: number } }) => (
  <span>
    TX {bytes(of.up)} · RX {bytes(of.down)}
  </span>
);

const size = (s: { up: number; down: number }) => s.up + s.down;
const busiest = (rows: Summary[]) => rows.sort((a, b) => size(b) - size(a));
const percent = (part: number, whole: number) => {
  const p = (100 * part) / (whole || 1);
  return p > 0 && p < 1 ? "<1%" : Math.round(p) + "%";
};

// Which policy group carried the traffic.
export function GroupShare() {
  const { flows } = useAudit();
  const { on, note } = useNote();
  const all = busiest(groupBy(flows, "group"));
  const whole = all.reduce((sum, r) => sum + size(r), 0);
  const rows = all.slice(0, all.length > 6 ? 5 : 6);
  const rest = all.slice(rows.length);
  const parts = rows.map((r) => ({
    name: r.name || "Unknown",
    hue: groupHue(r.name),
    href: r.name ? link("Connections", { params: { group: r.name } }) : undefined,
    up: r.up,
    down: r.down,
  }));
  if (rest.length)
    parts.push({
      name: count(rest.length, "other"),
      hue: "",
      href: undefined,
      up: rest.reduce((sum, r) => sum + r.up, 0),
      down: rest.reduce((sum, r) => sum + r.down, 0),
    });
  let from = 0;
  return (
    <div className="chart share">
      <div className="donut">
        <svg viewBox="0 0 100 100" aria-hidden>
          <circle className="track" cx="50" cy="50" r="42" />
          {parts.map((p) => {
            const length = (100 * size(p)) / (whole || 1);
            const start = from;
            from += length;
            const gap = parts.length > 1 ? 0.8 : 0;
            return (
              <circle
                key={p.name}
                className={p.hue}
                cx="50"
                cy="50"
                r="42"
                pathLength="100"
                strokeDasharray={`${Math.max(0.4, length - gap)} 100`}
                strokeDashoffset={-start}
                {...on(
                  <>
                    <b>{p.name}</b>
                    <Amounts of={p} />
                  </>,
                )}
              />
            );
          })}
        </svg>
        <p>
          <strong>{percent(size(parts[0]), whole)}</strong>
          <span className="sub">{parts[0].name}</span>
        </p>
      </div>
      <ul>
        {parts.map((p) => (
          <li key={p.name} className={p.hue}>
            <i />
            {p.href ? <a className="cover" href={p.href}>{p.name}</a> : <span>{p.name}</span>}
            <b>{percent(size(p), whole)}</b>
            <span className="sub">{bytes(size(p))}</span>
          </li>
        ))}
      </ul>
      {note}
    </div>
  );
}

// The path traffic takes: from a device, through the rule that matched, out at an
// outbound. Every column is the same traffic, cut differently, so all are one
// bar of the same height. They hang at different heights, so the bands between
// them curve and can be told apart.
// Pointing at anything lights up its share of the whole way.
type Stop = "device" | "rule" | "route";
type Node = { by: Stop; name: string; other: number; value: number; hue: string; h: number; y: number; at: number };
type Ribbon = { key: string; at: number; a: Node; b: Node; group: string; value: number; up: number; down: number };
const metrics = [
  { value: "traffic", label: "Traffic" },
  { value: "count", label: "Connections" },
] as const;

// When something happened makes no difference to the way it took.
function ways(flows: Bundle[]): Bundle[] {
  const all = new Map<string, Bundle & { N: number }>();
  for (const f of flows) {
    const key = [f.device, f.Rule, f.Outbound, valueOf(f, "group")].join("\n");
    const w = all.get(key);
    if (!w) all.set(key, { ...f, N: f.N ?? 1 });
    else {
      w.N += f.N ?? 1;
      w.Up += f.Up;
      w.Down += f.Down;
    }
  }
  return [...all.values()];
}

export function Paths() {
  const { flows: all } = useAudit();
  const flows = useMemo(() => ways(all), [all]);
  const names = useNames();
  const [metric, measure] = useState<"traffic" | "count">("traffic");
  const [hot, light] = useState<string>();
  const [ref, width] = useWidth<HTMLDivElement>();
  const { on, note } = useNote();
  const wide = width >= 640;
  const roomy = width >= 900;
  const worth = (f: Bundle) => (metric === "count" ? (f.N ?? 1) : f.Up + f.Down);
  const used = flows.filter((f) => worth(f) > 0);
  const whole = used.reduce((sum, f) => sum + worth(f), 0);

  // The busiest of each kind, and one node for all the others.
  const column = (by: "device" | "rule" | "route") => {
    const sums = new Map<string, { value: number; groups: Map<string, number> }>();
    for (const f of used) {
      const name = valueOf(f, by), group = valueOf(f, "group");
      const s = sums.get(name) ?? { value: 0, groups: new Map() };
      s.value += worth(f);
      s.groups.set(group, (s.groups.get(group) ?? 0) + worth(f));
      sums.set(name, s);
    }
    const ranked = [...sums].sort((p, q) => q[1].value - p[1].value);
    const kept = ranked.slice(0, ranked.length > 7 ? 6 : 7);
    const rest = ranked.slice(kept.length);
    const nodes: Node[] = kept.map(([name, { value, groups }]) => ({
      by, name, value, other: 0, h: 0, y: 0, at: 0,
      hue: by === "device"
        ? deviceHue(name)
        : groupHue([...groups].sort((p, q) => q[1] - p[1])[0][0]),
    }));
    const others: Node = {
      by, name: "\0rest", other: rest.length, hue: "", h: 0, y: 0, at: 0,
      value: rest.reduce((sum, [, s]) => sum + s.value, 0),
    };
    const find = new Map(nodes.map((n) => [n.name, n]));
    return { nodes, others, of: (f: Bundle) => find.get(valueOf(f, by)) ?? others };
  };
  const devices = column("device"), rules = column("rule"), routes = column("route");
  const pathOf = (f: Bundle) => [devices.of(f), rules.of(f), routes.of(f)];

  // Rules of one policy group sit together, and outbounds follow the rules
  // that lead to them, so ribbons cross as little as possible.
  const weight = new Map<string, number>();
  for (const n of rules.nodes) weight.set(n.hue, (weight.get(n.hue) ?? 0) + n.value);
  rules.nodes.sort((p, q) => weight.get(q.hue)! - weight.get(p.hue)! || q.value - p.value);
  const pull = new Map<Node, number>();
  for (const f of used) {
    const at = rules.nodes.indexOf(rules.of(f));
    const to = routes.of(f);
    pull.set(to, (pull.get(to) ?? 0) + (at < 0 ? rules.nodes.length : at) * worth(f));
  }
  routes.nodes.sort((p, q) => pull.get(p)! / p.value - pull.get(q)! / q.value);
  const columns = [devices, rules, routes].map((c) =>
    c.others.other ? [...c.nodes, c.others] : c.nodes,
  );

  // Blocks touch, so names of small ones are spread out beside the bar.
  const head = 30;
  const line = (i: number) => (wide && i !== 1 ? 38 : 22);
  const bar = Math.max(wide ? 330 : 300, ...columns.map((c, i) => c.length * line(i)));
  const drop = wide ? 96 : 60;
  const tops = [0, drop, drop / 4].map((d) => head + d);
  const height = head + bar + drop;
  const scale = bar / (whole || 1);
  columns.forEach((c, i) => {
    let y = tops[i], lowest = tops[i];
    for (const n of c) {
      n.h = n.value * scale;
      n.y = y;
      y += n.h;
      n.at = Math.max(n.y + n.h / 2, lowest + line(i) / 2);
      lowest = n.at + line(i) / 2;
    }
    let highest = tops[i] + bar;
    for (const n of [...c].reverse()) {
      n.at = Math.min(n.at, highest - line(i) / 2);
      highest = n.at - line(i) / 2;
    }
  });
  const block = wide ? 26 : 10;
  const left = wide ? Math.max(140, Math.min(204, width * 0.17)) : 0;
  const right = wide ? Math.max(116, Math.min(164, width * 0.14)) : 0;
  const x = columns.map((_, i) => left + [0, wide ? 0.5 : 0.67, 1][i] * (width - left - right - block));
  // Which side of its bar a column has its names on, and the room there.
  const before = (i: number) => (wide ? i === 0 : i > 0);
  const gap = wide ? 16 : 5;
  const roomFor = (i: number) =>
    (wide ? [left, x[2] - x[1] - block, right] : [106, x[1] - block - 100, x[2] - x[1] - block])[i] - gap - (wide ? 0 : 3);

  const ribbons = new Map<string, Ribbon>();
  const keyOf = (path: Node[], at: number, group: string) =>
    [at, path[at].name, path[at + 1].name, at ? group : ""].join("\t");
  for (const f of used) {
    const path = pathOf(f), group = valueOf(f, "group");
    for (let at = 0; at < 2; at++) {
      const key = keyOf(path, at, group);
      const r = ribbons.get(key) ?? { key, at, a: path[at], b: path[at + 1], group, value: 0, up: 0, down: 0 };
      r.value += worth(f);
      r.up += f.Up;
      r.down += f.Down;
      ribbons.set(key, r);
    }
  }
  // Thin ribbons are drawn last, so a wide one never covers them.
  const list = [...ribbons.values()].sort((p, q) => q.value - p.value);
  // They leave and arrive in the order of what is on the other side.
  const place = (side: "a" | "b") => {
    const other = side === "a" ? "b" : "a";
    const filled = new Map<Node, number>();
    const edges = new Map<Ribbon, number>();
    for (const r of [...list].sort((p, q) => p[other].y - q[other].y || (p.group < q.group ? -1 : 1))) {
      const from = filled.get(r[side]) ?? 0;
      edges.set(r, r[side].y + from);
      filled.set(r[side], from + r.value * scale);
    }
    return edges;
  };
  const starts = place("a"), ends = place("b");
  const shape = (r: Ribbon, value: number) => {
    const h = Math.max(0.75, value * scale);
    const a = starts.get(r)!, b = ends.get(r)!;
    const x0 = x[r.at] + block + 1, x1 = x[r.at + 1] - 1, mid = (x0 + x1) / 2;
    return `M${x0} ${a}C${mid} ${a} ${mid} ${b} ${x1} ${b}v${h}C${mid} ${b + h} ${mid} ${a + h} ${x0} ${a + h}Z`;
  };

  // What the pointer is on: a node or a ribbon, by key, as data keeps moving.
  const idOf = (n: Node) => n.by + "\t" + n.name;
  const lit = new Map<string, number>();
  const reached = new Set<Node>();
  if (hot)
    for (const f of used) {
      const path = pathOf(f), group = valueOf(f, "group");
      const keys = [0, 1].map((at) => keyOf(path, at, group));
      if (!keys.includes(hot) && !path.some((n) => idOf(n) === hot)) continue;
      for (const k of keys) lit.set(k, (lit.get(k) ?? 0) + worth(f));
      for (const n of path) reached.add(n);
    }
  const follow = (key: string, body: ReactNode) => {
    const { onPointerEnter, onPointerMove, onPointerLeave } = on(body);
    return {
      onPointerEnter: (e: PointerEvent<Element>) => (light(key), onPointerEnter(e)),
      onPointerMove,
      onPointerLeave: () => (light(undefined), onPointerLeave()),
    };
  };

  const title = (n: Node) =>
    n.other
      ? count(n.other, n.by === "route" ? "other outbound" : `other ${n.by}`)
      : (n.by === "device" && names[n.name]) ||
        n.name ||
        (n.by === "rule" ? "No rule" : "Unknown");
  // "geosite=youtube => route(Streaming)": where it leads is what is drawn, so
  // only rules that would read the same keep that part. Where
  // there is little room, a list goes by its name, without its kind.
  const matcher = (n: Node) => title(n).split(" => ")[0];
  const brief = (n: Node) => {
    if (n.by !== "rule" || n.other) return title(n);
    const short = matcher(n);
    const alike = rules.nodes.filter((m) => matcher(m) === short).length > 1;
    if (alike) return title(n).replace(/ => (?:route\((.+)\)|(.+))$/, " → $1$2");
    return roomy ? short : short.replace(/^(geosite|geoip|rule_set|domain\w*)=/, "");
  };
  const amount = (value: number) =>
    metric === "count" ? value.toLocaleString() : bytes(value);
  const to = (n: Node) =>
    n.other || !n.name
      ? undefined
      : n.by === "device"
        ? link("Devices", { key: n.name })
        : link("Connections", { params: { [n.by]: n.name } });
  const about = (n: Node) => (
    <>
      <b>{title(n)}</b>
      <span>{amount(n.value)}, {percent(n.value, whole)} of {metric === "count" ? "connections" : "traffic"}</span>
    </>
  );

  return (
    <section className="panel">
      <header className="section-head">
        <h2>Paths</h2>
        <Segmented label="Measure" value={metric} options={[...metrics]} onChange={measure} />
      </header>
      <div className={hot && lit.size ? "chart paths following" : "chart paths"} ref={ref} style={{ height }}>
        {width > 0 && (
          <>
            <svg width={width} height={height} aria-hidden>
              {list.map((r) => {
                const params: Record<string, string> = {};
                for (const n of [r.a, r.b]) if (!n.other && n.name) params[n.by] = n.name;
                const open = [r.a, r.b].every((n) => params[n.by]);
                return (
                  <a
                    key={r.key}
                    href={open ? link("Connections", { params }) : undefined}
                    tabIndex={-1}
                    className={r.at ? groupHue(r.group) : r.a.hue}
                  >
                    <path
                      d={shape(r, r.value)}
                      {...follow(r.key,
                        <>
                          <b>{title(r.a)} → {title(r.b)}</b>
                          {r.at > 0 && r.group && <span>Policy group {r.group}</span>}
                          <Amounts of={r} />
                        </>,
                      )}
                    />
                    {lit.has(r.key) && <path className="lit" d={shape(r, lit.get(r.key)!)} />}
                  </a>
                );
              })}
              {columns.map((c, i) =>
                c.map((n) => (
                  <rect
                    key={idOf(n)}
                    className={`${n.by} ${n.hue} ${hot && !reached.has(n) ? "off" : ""}`}
                    x={x[i]}
                    y={n.y}
                    width={block}
                    height={n.h}
                    {...follow(idOf(n), about(n))}
                  />
                )),
              )}
              {columns.map((c, i) =>
                c.map((n, k) => {
                  const middle = n.y + n.h / 2;
                  const edge = before(i) ? x[i] : x[i] + block;
                  const end = before(i) ? edge - gap + 3 : edge + gap - 3;
                  return (
                    <g key={idOf(n)}>
                      {k > 0 && <line className="cut" x1={x[i]} x2={x[i] + block} y1={n.y} y2={n.y} />}
                      {Math.abs(n.at - middle) > 3 && (
                        <path
                          className="leader"
                          d={`M${edge} ${middle}C${(edge + end) / 2} ${middle} ${(edge + end) / 2} ${n.at} ${end} ${n.at}`}
                        />
                      )}
                    </g>
                  );
                }),
              )}
            </svg>
            {["Devices", "Rules", "Outbounds"].map((text, i) => (
              <span
                key={i}
                className="column"
                style={{
                  // Each stands on its bar, on the side of the names.
                  top: tops[i] - head,
                  ...(before(i) ? { right: width - x[i] - block } : { left: x[i] }),
                }}
              >
                {text}
              </span>
            ))}
            {columns.map((c, i) =>
              c.map((n) => {
                const beside = wide && i !== 1;
                const style = {
                  top: n.at,
                  maxWidth: roomFor(i),
                  ...(before(i) ? { right: width - x[i] + gap } : { left: x[i] + block + gap }),
                };
                return (
                  <span
                    key={idOf(n)}
                    className={`stop ${n.by} ${beside ? "beside" : ""} ${hot && !reached.has(n) ? "off" : ""}`}
                    style={style}
                    title={title(n)}
                    onPointerEnter={() => light(idOf(n))}
                    onPointerLeave={() => light(undefined)}
                    onFocus={() => light(idOf(n))}
                    onBlur={() => light(undefined)}
                  >
                    <span className="name">
                      {to(n) ? (
                        <a className={n.by === "device" && !names[n.name] ? "addr" : undefined} href={to(n)}>{brief(n)}</a>
                      ) : (
                        <span>{brief(n)}</span>
                      )}
                    </span>
                    {(beside || roomy) && (
                      <span className="worth">
                        <b>{amount(n.value)}</b>
                        {beside && <span>{percent(n.value, whole)}</span>}
                      </span>
                    )}
                  </span>
                );
              }),
            )}
          </>
        )}
        {note}
      </div>
    </section>
  );
}

// When each device is busy, one square per hour. A day is one row per device,
// a week is a small calendar for each. One scale for all, so they compare.
const two = (n: number) => String(n).padStart(2, "0");
const dayName = (t: number) =>
  new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
type Square = { start: number; end: number; all: number };

// The squares of one line, about thirty for any range: minutes for an hour, clock
// hours for a day, quarters of a day for a week, days for a month.
const squareSteps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 1440];
function squaresOf(range: string, from: number, to: number) {
  const { seconds, to: fixed } = parseRange(range);
  const minutes = squareSteps.find((m) => seconds / 60 / m <= 31) ?? 1440;
  const step = minutes * 60_000;
  const midnight = (t: number, days = 0) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
  };
  const floor = (t: number) => midnight(t) + Math.floor((t - midnight(t)) / step) * step;
  const quarters = minutes === 360, days = minutes === 1440;
  // Whole days where a day is a group. Else as many as fit, with the current
  // one as the last.
  const whole = Math.round((seconds * 1000) / step);
  const first = quarters || days
    ? fixed ? midnight(from) : midnight(to, 1 - Math.round(seconds / 86400))
    : fixed ? floor(from) : floor(to) - (whole - 1) * step;
  const end = quarters ? midnight(to - 1, 1) : to;
  const starts: number[] = [];
  for (let t = first; t < end; ) {
    starts.push(t);
    const d = new Date(t);
    // Through the clock, as a day can have 23 or 25 hours.
    t = minutes < 120 ? t + step : new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes() + minutes).getTime();
  }
  return { starts, step, minutes, quarters, days };
}

const modes = [
  { value: "connections", label: "Connections", icon: Radio },
  { value: "speed", label: "Real-time speed", icon: Gauge },
] as const;

type DeviceSpeeds = {
  Start: number;
  Step: number;
  Devices: Record<string, { Now: [up: number, down: number]; Up: number[]; Down: number[] }>;
};
// Squares per minute and direction, as the server counts them.
const speedSteps = 12;
const directions = [
  { by: "up", name: "TX" },
  { by: "down", name: "RX" },
] as const;
// Each shade starts at ten times the last, so that a video and a large download
// differ, and a square keeps its shade when another device gets faster.
const shades = ["0", "<1", "1", "10", "100"];
const shadeOf = (bytes: number) => {
  const n = megabits(bytes);
  return n < 0.005 ? 0 : n < 1 ? 1 : n < 10 ? 2 : n < 100 ? 3 : 4;
};

// How fast each device sends and receives: the last minute, and now.
function DeviceRates({ node, names }: { node: string; names: string[] }) {
  const { data, error } = usePoll<DeviceSpeeds>(node + "/speeds/devices", 2000);
  const { on, note } = useNote();
  const start = data?.Start ?? 0, step = data?.Step ?? 5;
  const at = (i: number) => new Date((start + i * step) * 1000).toLocaleTimeString("en-GB");
  const line = { gridTemplateColumns: `repeat(${speedSteps}, var(--cell))` };
  return (
    <>
      <ol>
        {names.map((name) => {
          const d = data?.Devices[name];
          return (
            <li key={name}>
              <ActiveDot ip={name} />
              <a href={link("Devices", { key: name })}><DeviceName ip={name} /></a>
              {directions.map((w, k) => {
                const now = error || !data ? "–" : mbps(d?.Now[k] ?? 0);
                return (
                  <Fragment key={w.by}>
                    <span className={"squares cells " + w.by} style={line} role="img" aria-label={`${w.name} in the last minute`}>
                      {Array.from({ length: speedSteps }, (_, i) => {
                        const n = d?.[k ? "Down" : "Up"][i] ?? 0;
                        return (
                          <i
                            key={start + i * step}
                            className={"l" + shadeOf(n)}
                            {...on(
                              <>
                                <b>{at(i)}–{at(i + 1)}</b>
                                <span>{w.name} {mbps(n)} Mb/s</span>
                              </>,
                            )}
                          />
                        );
                      })}
                    </span>
                    <span className={"rate " + w.by}>
                      {w.name} <b>{now}</b> <small>Mb/s</small>
                    </span>
                  </Fragment>
                );
              })}
            </li>
          );
        })}
        <li className="axis" aria-hidden>
          {directions.map((w) => (
            <span key={w.by} className={"minute " + w.by}><span>1 min ago</span><span>Now</span></span>
          ))}
        </li>
      </ol>
      {note}
    </>
  );
}

export function Rhythm() {
  const { node, flows, offline, from, to, range, oldest } = useAudit();
  const [mode, choose] = useStored("routa.activity", "connections");
  const fast = mode === "speed";
  const { on, note } = useNote();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [open, toggle] = useState(false);
  // Names go above where there is no room beside the squares.
  const stacked = width < (fast ? 580 : 540);
  const wide = useMedia("(min-width: 961px)");
  const { starts, step, minutes, quarters, days } = useMemo(() => squaresOf(range, from, to), [range, from, to]);
  const devices = [
    ...groupBy(flows, "device").sort((a, b) => b.count - a.count),
    ...offline.map(quiet),
  ];
  // The busiest few. The others open below them, up to a list that is still quick
  // to read; the rest are on the Devices page.
  const listed = useMemo(() => devices.slice(0, 20).map((d) => {
    const squares = new Map<number, Square>(
      starts.map((t, i) => [t, { start: t, end: starts[i + 1] ?? t + step, all: 0 }]),
    );
    for (const f of d.flows) {
      let low = 0, high = starts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (starts[mid] <= f.Started) low = mid;
        else high = mid - 1;
      }
      const s = f.Started >= starts[0] ? squares.get(starts[low]) : undefined;
      if (s) s.all += f.N ?? 1;
    }
    return { name: d.name, squares };
  }), [flows, offline, starts]);
  const peak = Math.max(1, ...listed.flatMap((d) => [...d.squares.values()].map((s) => s.all)));
  // One more than fits is shown rather than folded: the button is as tall.
  const first = wide ? 13 : 5;
  const folds = listed.length > first + 1;
  const shown = open || !folds ? listed : listed.slice(0, first);
  const level = (n: number) => (n ? Math.ceil(4 * Math.sqrt(n / peak)) : 0);
  const time = (t: number) => two(new Date(t).getHours()) + ":" + two(new Date(t).getMinutes());
  const when = (s: Square) =>
    days ? dayName(s.start) : `${dayName(s.start)}, ${time(s.start)}–${time(s.end)}`;
  const square = (s: Square, style?: CSSProperties) =>
    s.start > to ? (
      <i key={s.start} className="later" style={style} />
    ) : oldest && s.start < oldest && !s.all ? (
      // Not empty: these connections did not fit in what was loaded.
      <i
        key={s.start}
        className="unknown"
        style={style}
        {...on(
          <>
            <b>{when(s)}</b>
            <span>Too long ago to be counted here</span>
          </>,
        )}
      />
    ) : (
      <i
        key={s.start}
        className={"l" + level(s.all)}
        style={style}
        {...on(
          <>
            <b>{when(s)}</b>
            <span>{count(s.all, "connection")}</span>
          </>,
        )}
      />
    );
  // Minutes between two labels, for each length of a square.
  const apart = { 1: 5, 2: 10, 5: 30, 10: 30, 15: 60, 30: 120, 120: 360, 180: 720 }[minutes] ?? 0;
  const label = (t: number, i: number) => {
    const d = new Date(t);
    if (quarters)
      return i % 4 === 0 && (stacked ? d.toLocaleDateString(undefined, { weekday: "short" }) : dayName(t));
    if (days) return i % 5 === 0 && starts.length - i > 4 && dayName(t);
    if (minutes === 60) return (starts.length - 1 - i) % 3 === 0 && two(d.getHours());
    // Clear of the end, or the text would stick out.
    return (starts.length - i > 3 || starts.length < 5) && (d.getHours() * 60 + d.getMinutes()) % apart === 0 && time(t);
  };
  // Quarters leave a little more room between days.
  const groups = Math.ceil(starts.length / 4);
  const line = {
    gridTemplateColumns: quarters
      ? `repeat(${groups}, ${"var(--cell) ".repeat(4)} 2px)`
      : `repeat(${starts.length}, var(--cell))`,
  };
  // As large as the card allows beside the names and totals.
  const tight = stacked || (fast && width < 740);
  const gap = tight ? 2 : 4;
  const taken = (quarters ? (starts.length + groups - 1) * gap + 2 * groups : (starts.length - 1) * gap) + (stacked ? 0 : 256);
  const squares = fast ? 2 * speedSteps : starts.length;
  const room = width - (!fast ? taken : 2 * (speedSteps - 1) * gap + (stacked ? 16 : 384));
  const cell = Math.max(6, Math.min(22, Math.floor((10 * room) / squares) / 10));
  const spot = (i: number) => (quarters ? { gridColumn: i + 1 + Math.floor(i / 4) } : undefined);
  return (
    <section className="panel">
      <header className="section-head">
        <h2>Activity</h2>
        {devices.length > listed.length && (
          <a className="more" href={link("Devices")}>All {devices.length}</a>
        )}
        <Segmented label="Activity" value={fast ? "speed" : "connections"} options={[...modes]} onChange={choose} icons />
      </header>
      <div className={"chart rhythm" + (stacked ? " stacked" : "") + (fast ? " fast" : "")} ref={ref} style={{ "--cell": cell + "px", "--gap": gap + "px" } as CSSProperties}>
        {fast ? <DeviceRates node={node.ID} names={shown.map((d) => d.name)} /> : <ol>
          {shown.map((d) => {
            const all = [...d.squares.values()];
            const sum = all.reduce((n, s) => n + s.all, 0);
            return (
              <li key={d.name}>
                <ActiveDot ip={d.name} />
                <a href={link("Devices", { key: d.name })}><DeviceName ip={d.name} /></a>
                <span className="squares cells" style={line} role="img" aria-label={count(sum, "connection")}>
                  {all.map((s, i) => square(s, spot(i)))}
                </span>
                <span className="total" title={count(sum, "connection")}>{sum.toLocaleString()}</span>
              </li>
            );
          })}
          <li className={minutes === 60 ? "axis" : "axis from"} aria-hidden>
            <span className="squares" style={line}>
              {starts.map((t, i) => <span key={t} style={spot(i)}>{label(t, i)}</span>)}
            </span>
          </li>
        </ol>}
        <div className="rhythm-foot">
          {folds && (
            <button type="button" className="unfold" aria-expanded={open} onClick={() => toggle(!open)}>
              <ChevronDown size={15} aria-hidden />
              {open ? "Show fewer" : count(listed.length - shown.length, "more device")}
            </button>
          )}
          {fast ? <p className="scale steps sub">
            {shades.map((from, n) => <span key={n}><i className={"l" + n} />{from}{n > 1 && "+"}</span>)}
            Mb/s
          </p> : <p className="scale sub">
            Less
            {[0, 1, 2, 3, 4].map((n) => <i key={n} className={"l" + n} />)}
            More
            {oldest && starts[0] < oldest && <span className="key"><i className="unknown" />Not counted</span>}
          </p>}
        </div>
        {note}
      </div>
    </section>
  );
}

// The list below at one glance: connections over time, stacked by device.
export function DeviceBars({ flows }: { flows: Bundle[] }) {
  const { from, to } = useAudit();
  const names = useNames();
  const [ref, width] = useWidth<HTMLDivElement>();
  const { on, note } = useNote();
  const slices = width < 560 ? 30 : 72;
  const step = (to - from) / slices;
  const ranked = groupBy(flows, "device").sort((a, b) => b.count - a.count);
  const shown = ranked.slice(0, ranked.length > 6 ? 5 : 6).map((d) => d.name);
  const others = ranked.length - shown.length;
  const bars = Array.from({ length: slices }, () => new Array<number>(shown.length + 1).fill(0));
  for (const f of flows) {
    if (f.Started < from) continue; // else all of these were in the first bar
    const i = Math.min(slices - 1, Math.floor((f.Started - from) / step));
    const k = shown.indexOf(f.device);
    bars[i][k < 0 ? shown.length : k] += f.N ?? 1;
  }
  const sums = bars.map((b) => b.reduce((sum, n) => sum + n, 0));
  const peak = Math.max(1, ...sums);
  const label = (k: number) =>
    k < shown.length ? names[shown[k]] || shown[k] || "Unknown" : count(others, "other");
  return (
    <section className="panel over-time">
      <header className="section-head">
        <h2>Connections over time</h2>
        <ul className="legend">
          {shown.map((ip, k) => (
            <li key={ip} className={deviceHue(ip)}><i />{label(k)}</li>
          ))}
          {others > 0 && <li><i />{label(shown.length)}</li>}
        </ul>
      </header>
      <div className="chart bars" ref={ref} role="img" aria-label={`${count(amountOf(flows), "connection")}, at most ${peak} at a time`}>
        <span className="peak">{peak.toLocaleString()}</span>
        <div className="bars-plot">
          {bars.map((b, i) => (
            <span
              key={i}
              className={sums[i] < peak / 6 ? "thin" : undefined}
              {...on(
                <>
                  <b>{clock(from + i * step)}</b>
                  {b.map((n, k) => n > 0 && (
                    <span key={k} className={"by " + (k < shown.length ? deviceHue(shown[k]) : "")}><i />{label(k)}<em>{n.toLocaleString()}</em></span>
                  ))}
                  {!sums[i] && <span>No connections</span>}
                </>,
              )}
            >
              {b.map((n, k) =>
                n ? <i key={k} className={k < shown.length ? deviceHue(shown[k]) : undefined} style={{ height: (100 * n) / peak + "%" }} /> : null,
              )}
            </span>
          ))}
        </div>
        <RangeAxis />
        {note}
      </div>
    </section>
  );
}

// Squarified treemap: rows of tiles kept as close to square as they get.
type Tile<T> = { item: T; x: number; y: number; w: number; h: number };
function squarify<T>(items: { item: T; value: number }[], width: number, height: number): Tile<T>[] {
  const whole = items.reduce((sum, i) => sum + i.value, 0);
  const area = items.map((i) => ({ item: i.item, a: (i.value / whole) * width * height }));
  const tiles: Tile<T>[] = [];
  let x = 0, y = 0, w = width, h = height, at = 0;
  while (at < area.length) {
    const side = Math.min(w, h);
    let sum = 0, end = at, best = Infinity;
    while (end < area.length) {
      const next = sum + area[end].a;
      const worst = Math.max(
        (side * side * area[at].a) / (next * next),
        (next * next) / (side * side * area[end].a),
      );
      if (worst > best) break;
      best = worst;
      sum = next;
      end++;
    }
    const depth = sum / side;
    let along = 0;
    for (const t of area.slice(at, end)) {
      const length = t.a / depth;
      tiles.push(
        w >= h
          ? { item: t.item, x, y: y + along, w: depth, h: length }
          : { item: t.item, x: x + along, y, w: length, h: depth },
      );
      along += length;
    }
    if (w >= h) (x += depth), (w -= depth);
    else (y += depth), (h -= depth);
    at = end;
  }
  return tiles;
}

// When a site was in use: connections open in each slice of the range, so one
// long upload shows as a block and not as a single bar.
const Usage = memo(function Usage({ of, width, height }: { of: Bundle[]; width: number; height: number }) {
  const { from, to } = useAudit();
  const slices = Math.max(6, Math.min(72, Math.floor(width / 7)));
  const step = (to - from) / slices;
  const slice = (t: number) => Math.min(slices - 1, Math.max(0, Math.floor((t - from) / step)));
  const all = new Array<number>(slices).fill(0);
  for (const f of of)
    for (let i = slice(f.Started); i <= slice(f.Ended || to); i++) all[i] += f.N ?? 1;
  const peak = Math.max(...all);
  const bar = width / slices;
  const bars = all.map((n, i) => {
    const h = n && Math.max(2, (height * n) / peak);
    return n ? `M${i * bar} ${height}v${-h}h${bar - 2}v${h}z` : "";
  });
  return (
    <svg width={width} height={height} aria-hidden>
      <path d={bars.join("")} />
    </svg>
  );
});

const othersKey = "\0others";
function merge(rows: Summary[]): Summary {
  const flows = rows.flatMap((r) => r.flows);
  return {
    ...rows[0],
    flows,
    count: amountOf(flows),
    up: rows.reduce((sum, r) => sum + r.up, 0),
    down: rows.reduce((sum, r) => sum + r.down, 0),
    groups: [],
    peers: new Set(flows.map((f) => f.device)).size,
  };
}

function layOut(flows: Bundle[], width: number, height: number, phone: boolean) {
  const all = busiest(groupBy(flows, "site")).filter((r) => size(r) > 0);
  const whole = all.reduce((sum, r) => sum + size(r), 0);
  // As many sites as can be read, and one block for the rest. That block has
  // its true size too, unless it would be too small for its name.
  const lay = (n: number, least: number) => {
    const rest = all.slice(n);
    const items = all.slice(0, n).map((r) => ({ item: r, value: size(r) }));
    if (rest.length)
      items.push({
        item: { ...rest[0], name: othersKey },
        value: Math.max(rest.reduce((sum, r) => sum + size(r), 0), whole * least),
      });
    items.sort((a, b) => b.value - a.value);
    return squarify(items, width + 4, height + 4);
  };
  const readable = (tiles: Tile<Summary>[]) => tiles.every((t) => t.w >= 88 && t.h >= 56);
  let kept = 0;
  let tiles: Tile<Summary>[] = [];
  if (width)
    for (kept = Math.min(all.length, phone ? 10 : 24); kept; kept--) {
      const least = [0, 0.02, 0.04].concat(kept === 1 ? [0.07, 0.1, 0.14, 0.18] : []);
      const fits = least.map((l) => lay(kept, l)).find(readable);
      if (fits) {
        tiles = fits;
        break;
      }
    }
  // Added up once it is known which sites are in it.
  tiles = tiles.map((t) =>
    t.item.name === othersKey ? { ...t, item: { ...merge(all.slice(kept)), name: othersKey } } : t,
  );
  return { all, whole, kept, tiles };
}

export function SiteMap({ flows }: { flows: Bundle[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const { on, note } = useNote();
  const phone = width < 560;
  const height = phone ? 380 : 340;
  const { all, whole, kept, tiles } = useMemo(() => layOut(flows, width, height, phone), [flows, width, height, phone]);
  if (all.length < 2) return null;
  // Hundreds of sites of the same size have no shape worth drawing.
  if (width && !kept) return null;
  const rows = all.slice(0, kept);
  const others = all.length - kept;
  const groups = [...new Set(rows.map((r) => r.groups[0] ?? ""))].filter(Boolean);
  return (
    <section className="panel">
      <header className="section-head">
        <h2>Traffic by site</h2>
        <span className="legend">{groups.slice(0, 5).map((g) => <GroupTag key={g} name={g} />)}</span>
      </header>
      <div className="chart map" ref={ref} style={{ height }}>
        {tiles.map(({ item: r, x, y, w: outer, h: tall }) => {
              const w = outer - 4, h = tall - 4;
              const rest = r.name === othersKey;
              const name = rest ? "Others" : r.name || "Unknown";
              // What fits: everything, or the essentials.
              const large = w >= 236 && h >= 170;
              const counted = rest && !large && h >= 74;
              const text = (large ? 118 : 46) + (counted ? 18 : 0);
              const room = h - text - 8;
              return (
                <a
                  key={r.name}
                  href={rest ? undefined : link("Sites", { key: r.name })}
                  className={`${rest ? "rest" : groupHue(r.groups[0] ?? "")} ${large ? "large" : ""}`}
                  style={{ left: x, top: y, width: w, height: h }}
                  aria-label={`${name}, ${bytes(size(r))}`}
                  {...on(
                    <>
                      <b>{name}</b>
                      <span>{bytes(size(r))}, {percent(size(r), whole)} of traffic</span>
                      <Amounts of={r} />
                      <span>{count(r.count, "connection")} from {count(r.peers, "device")}</span>
                      {rest
                        ? all.slice(kept, kept + 5).map((o) => (
                            <span key={o.name} className="by">{o.name || "Unknown"}<em>{bytes(size(o))}</em></span>
                          ))
                        : r.groups[0] && <span>Policy group {r.groups[0]}</span>}
                      {others > 5 && rest && <span>and {(others - 5).toLocaleString()} more</span>}
                    </>,
                  )}
                >
                  <span className="title"><span>{name}</span></span>
                  <span className="amount">
                    <b>{bytes(size(r))}</b>
                    {w >= 120 && <span>{percent(size(r), whole)}</span>}
                  </span>
                  {counted && <span className="amount">{count(others, "site")}</span>}
                  {large && (
                    <span className="facts">
                      <span><i className="tx">↑</i> {bytes(r.up)} <i className="rx">↓</i> {bytes(r.down)}</span>
                      <span>
                        {rest
                          ? count(others, "site")
                          : `${count(r.count, "connection")} from ${count(r.peers, "device")}`}
                      </span>
                    </span>
                  )}
                  {room >= 12 && (
                    <Usage of={r.flows} width={w - 20} height={Math.min(room, 150)} />
                  )}
                </a>
              );
            })}
        {note}
      </div>
    </section>
  );
}
