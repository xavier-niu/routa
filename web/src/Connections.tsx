import { Fragment, useEffect, useRef, useState } from "react";
import {
  AppWindow,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ListFilter,
  Server,
  Split,
  X,
} from "lucide-react";
import { date, usePoll, type Connection, type NodeInfo } from "./api";
import { DeviceName, Lane, lasted, SortHead, useSort } from "./components/audit";
import { useCopy } from "./clipboard";
import { Choose } from "./components/Choose";
import { Command, Empty, SearchBox, Segmented } from "./components/controls";
import { DeviceMark, GroupTag, Route, SiteMark } from "./components/marks";
import { Button } from "./components/ui/button";
import { rowLimit } from "./data";
import { splitAddress, toFlow, total, valueOf, type Flow } from "./flows";
import { bytes, clock, count, stretch, time } from "./format";
import { useDebounced, useNames } from "./hooks";
import { usePlaced, useReading } from "./reading";
import { link, type Place } from "./route";

const facets = ["device", "site", "group", "rule", "route", "port"] as const;
type Facet = (typeof facets)[number];
const facetName = {
  device: "Device",
  site: "Site",
  group: "Policy group",
  rule: "Rule",
  route: "Outbound",
  port: "Port",
};
const facetOf = (f: Flow, by: Facet) =>
  by === "port" ? f.port : valueOf(f, by);

const columns = {
  started: (f: Flow) => f.Started,
  device: (f: Flow) => f.device,
  site: (f: Flow) => f.site,
  route: (f: Flow) => f.Outbound,
  up: (f: Flow) => f.Up,
  down: (f: Flow) => f.Down,
  time: (f: Flow) => (f.Ended || Date.now()) - f.Started,
};
type Column = keyof typeof columns;

export function Connections({
  node,
  place,
}: {
  node: NodeInfo;
  place: Place;
}) {
  const recorded = node.Connections === "record";
  // A link that arrives with filters is about connections of any age.
  const [state, setState] = usePlaced(
    "state",
    recorded && facets.some((f) => place.params.has(f)) ? "all" : "active",
  );
  const [query, search] = usePlaced("query", "");
  const [limit, more] = usePlaced("limit", 100);
  const [sort, toggle] = useSort(columns, "started", "connections");
  const [open, inspect] = useState("");
  const names = useNames();
  const chosen = facets
    .filter((f) => place.params.has(f))
    .map((f) => [f, place.params.get(f)!] as const);
  const set = (facet: Facet, value?: string) =>
    link("Connections", {
      params: { ...Object.fromEntries(chosen), [facet]: value },
    });

  // The server searches everything it has kept, so hand it the narrowest text
  // available and apply the exact filters to what comes back.
  const text = useDebounced(query.trim(), 250);
  const narrow =
    text ||
    ["site", "device", "route", "rule", "group"]
      .map((f) => place.params.get(f))
      // Groups are stored as JSON, where these characters are escaped.
      .find((v) => v && !/[<>&"\\]/.test(v)) ||
    "";
  const { data, error } = usePoll<Connection[]>(
    `${node.ID}/connections?state=${state}&limit=${rowLimit}&q=${encodeURIComponent(narrow)}`,
    state === "active" ? 2000 : 8000,
    node.Connections === "off",
  );
  const all = (data ?? []).map(toFlow);
  const rows = all.filter((f) =>
    chosen.every(([by, value]) => facetOf(f, by) === value),
  );
  const value = columns[sort.by];
  rows.sort((a, b) => {
    const x = value(a),
      y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1);
  });
  const filters = place.params.toString();
  // Rows stay put while someone reads them or has one open. New connections
  // wait behind a button instead of pushing the list down.
  const table = useRef<HTMLDivElement>(null);
  const reading = useReading(table);
  const list = [state, filters, text, sort.by, sort.down].join();
  const [, redraw] = useState(0);
  const kept = useRef<{ list: string; rows: Flow[] }>(undefined);
  let shown = rows;
  let waiting = 0;
  if ((reading || open) && kept.current?.list === list && kept.current.rows.length) {
    const now = new Map(rows.map((f) => [f.ID, f]));
    shown = kept.current.rows.map(
      (f) =>
        now.get(f.ID) ??
        // It left the "Open" list because it closed.
        (data && state === "active" && !f.Ended ? { ...f, Ended: Date.now() } : f),
    );
    const old = new Set(shown.map((f) => f.ID));
    waiting = rows.filter((f) => !old.has(f.ID)).length;
  }
  kept.current = { list, rows: shown };
  const picked = shown.find((f) => f.ID === open);
  useEffect(() => {
    if (open && data && !picked) inspect("");
  }, [open, data, picked]);
  const scope = [filters, text, state].join();
  const before = useRef(scope);
  useEffect(() => {
    if (before.current !== scope) more(100);
    before.current = scope;
  }, [scope, more]);
  const refresh = () => {
    kept.current = undefined;
    redraw((n) => n + 1);
    inspect("");
    window.scrollTo(0, 0);
  };

  if (node.Connections === "off")
    return (
      <>
        <header className="page-head">
          <h1>Connections</h1>
        </header>
        <Empty>
          Connection collection is off for this instance. An administrator can
          turn it on in <a href={link("Settings")}>Settings</a>.
        </Empty>
      </>
    );
  const head = { sort, toggle };
  const num = (id: Column) => (sort.by === id ? "num by" : "num");
  // In order of time, a heading per hour gives the eye a place to hold on to.
  // Hours with only a few connections each are put together by day.
  const byTime = sort.by === "started";
  const hours = new Set(shown.map((f) => Math.floor(f.Started / 3600_000))).size;
  const hourly = shown.length >= hours * 8;
  const sections: { at?: ReturnType<typeof stretch>; rows: Flow[]; first: number }[] = [];
  shown.forEach((f, i) => {
    const last = sections[sections.length - 1];
    if (last && (!last.at || (f.Started >= last.at.from && f.Started < last.at.to)))
      last.rows.push(f);
    else
      sections.push({
        at: byTime ? stretch(f.Started, hourly) : undefined,
        rows: [f],
        first: i,
      });
  });
  return (
    <div className={picked ? "with-inspector" : undefined}>
      <div className="min-w-0">
        <header className="page-head">
          <div>
            <h1>Connections</h1>
            <p className="sub">
              {data
                ? `${count(rows.length, "connection")} · TX ${bytes(total(rows, "Up"))} · RX ${bytes(total(rows, "Down"))}`
                : "Loading…"}
              {recorded ? ` · Kept for ${count(node.RetentionDays, "day")}` : " · Open only"}
            </p>
          </div>
          {recorded && (
            <Segmented
              label="State"
              value={state}
              options={[
                { value: "active", label: "Open" },
                { value: "closed", label: "Closed" },
                { value: "all", label: "All" },
              ]}
              onChange={setState}
            />
          )}
        </header>
        <div className="toolbar">
          <SearchBox
            label="Search site, IP, outbound or rule"
            query={query}
            change={search}
          />
          {(["device", "route"] as const).map((by) =>
            place.params.has(by) ? null : (
              <Pick
                key={by}
                label={facetName[by]}
                options={[...new Set(all.map((f) => facetOf(f, by)))].sort()}
                name={(v) => (by === "device" && names[v]) || v || "Unknown"}
                choose={(v) => {
                  location.hash = set(by, v);
                }}
              />
            ),
          )}
        </div>
        {chosen.length > 0 && (
          <div className="chips">
            {chosen.map(([by, v]) => (
              <a key={by} href={set(by)} aria-label={`Remove filter ${facetName[by]} ${v}`}>
                <span className="sub">{facetName[by]}</span>
                {by === "device" ? <DeviceName ip={v} /> : v || "Unknown"}
                <X size={13} aria-hidden />
              </a>
            ))}
            {chosen.length > 1 && <a href={link("Connections")}>Clear all</a>}
          </div>
        )}
        {data && data.length >= rowLimit && (
          <p className="notice">
            Showing {rowLimit.toLocaleString()} matches
            {state === "all" ? ": open ones first, then the newest closed" : ", newest first"}.
            Search to reach older connections.
          </p>
        )}
        {error && data && (
          <p className="notice">Couldn’t refresh connections. Retrying…</p>
        )}
        <div className={waiting > 0 ? "table-wrap has-waiting" : "table-wrap"} ref={table}>
          {waiting > 0 && (
            <div className="waiting">
              <Button size="sm" onClick={refresh} aria-label={`Show ${count(waiting, "new connection")}`}>
                <ArrowUp />
                {waiting.toLocaleString()} new
              </Button>
            </div>
          )}
          <table className="grid-table connections">
            <thead>
              <tr>
                <SortHead id="site" text {...head}>Site</SortHead>
                <SortHead id="device" text {...head}>Device</SortHead>
                <SortHead id="route" text className="opt-1" {...head}>Route</SortHead>
                <SortHead id="up" className="num" {...head}>TX</SortHead>
                <SortHead id="down" className="num" {...head}>RX</SortHead>
                <SortHead id="time" className="num opt-2" {...head}>Lasted</SortHead>
                <SortHead id="started" className="num" {...head}>Opened</SortHead>
              </tr>
            </thead>
            {sections.filter((d) => d.first < limit).map((d) => (
              <tbody key={d.at?.from ?? "all"}>
                {d.at && (
                  <tr className="time-row">
                    <th scope="rowgroup" className="site">
                      <div>
                        <span>
                          {d.at.name} <span className="sub">{d.at.day}</span>
                        </span>
                        <Lane
                          flows={d.rows}
                          span={d.at}
                          slices={hourly ? 60 : 48}
                        />
                      </div>
                    </th>
                    <td className="who">{count(d.rows.length, "connection")}</td>
                    <td className="opt-1" />
                    <td className="num up">{bytes(total(d.rows, "Up"))}</td>
                    <td className="num down">{bytes(total(d.rows, "Down"))}</td>
                    <td className="opt-2" />
                    <td className="when" />
                  </tr>
                )}
                {d.rows.slice(0, limit - d.first).map((f) => (
                  <tr key={f.ID} className={f.ID === open ? "picked" : undefined}>
                    <td className="site">
                      <div>
                        <SiteMark site={f.site} open={!f.Ended} />
                        <button
                          className="cover"
                          aria-expanded={f.ID === open}
                          onClick={() => inspect(f.ID === open ? "" : f.ID)}
                        >
                          {f.site || "Unknown"}
                        </button>
                        <span className="addr sub">
                          {f.port && ":" + f.port} {f.Network.toUpperCase()}
                        </span>
                      </div>
                    </td>
                    <td className="who">
                      <DeviceName ip={f.device} />
                    </td>
                    <td className="opt-1"><Route path={f.path} /></td>
                    <td className={num("up") + (f.Up ? " up" : " up none")}>{bytes(f.Up)}</td>
                    <td className={num("down") + (f.Down ? " down" : " down none")}>{bytes(f.Down)}</td>
                    <td className={num("time") + " opt-2"}>{lasted(f)}</td>
                    <td className={num("started") + " when"}>
                      {byTime ? time(f.Started) : clock(f.Started)}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
        {!shown.length && (
          <Empty>
            {error && !data
              ? "Couldn’t load connections. Retrying…"
              : !data
                ? "Loading connections…"
                : (state === "active" ? "No open connections" : "No connections") +
                  (chosen.length || text ? " match these filters" : "")}
          </Empty>
        )}
        {data && !shown.length && recorded && state !== "all" && (
          <div className="-mt-6 grid justify-items-center">
            <Button variant="outline" onClick={() => setState("all")}>
              {chosen.length || text ? "Search all connections" : "Show all connections"}
            </Button>
          </div>
        )}
        {shown.length > limit && (
          <Button variant="outline" className="mt-4" onClick={() => more(limit + 200)}>
            Show more of {shown.length.toLocaleString()}
          </Button>
        )}
      </div>
      {picked && (
        <Inspector
          key={picked.ID}
          flow={picked}
          node={node}
          close={() => inspect("")}
          any={() => recorded && setState("all")}
        />
      )}
    </div>
  );
}

function Pick({
  label,
  options,
  name,
  choose,
}: {
  label: string;
  options: string[];
  name: (v: string) => string;
  choose: (v: string) => void;
}) {
  return (
    <Choose
      options={options.map((o) => ({
        value: o,
        text: name(o),
        label: <span className="truncate">{name(o)}</span>,
      }))}
      onChange={choose}
    >
      <Button
        variant="outline"
        className="h-9 max-sm:h-11 max-sm:flex-1"
        aria-label={"Filter by " + label.toLowerCase()}
        disabled={!options.length}
      >
        {label}
        <ChevronDown className="text-ink-2" />
      </Button>
    </Choose>
  );
}

// Reads top to bottom the way the request travelled.
// A connection as plain text, to paste into a ticket or a chat.
function describe(f: Flow, device?: string) {
  // Local time with its offset, so it reads the same anywhere.
  const exact = (n: number) => `${bytes(n)} (${n.toLocaleString()} bytes)`;
  const at = (ms: number) => {
    const offset = -new Date(ms).getTimezoneOffset();
    const local = new Date(ms + offset * 60_000).toISOString();
    const zone = new Date(Math.abs(offset) * 60_000).toISOString().slice(11, 16);
    return `${local.slice(0, 10)} ${local.slice(11, 19)} ${offset < 0 ? "-" : "+"}${zone}`;
  };
  const rows = {
    Site: f.site || "Unknown",
    Destination: `${f.Destination} ${f.Network.toUpperCase()}`,
    Device: device ? `${device} (${f.device})` : f.device,
    Source: f.Source,
    App: f.App,
    Rule: f.Rule || "Not reported",
    Route: f.path.join(" → ") || "Unknown",
    TX: exact(f.Up),
    RX: exact(f.Down),
    Opened: at(f.Started),
    Closed: f.Ended ? at(f.Ended) : "Still open",
    Lasted: lasted(f),
    ID: f.ID,
  };
  return Object.entries(rows)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function Inspector({
  flow: f,
  node,
  close,
  any,
}: {
  flow: Flow;
  node: NodeInfo;
  close: () => void;
  any: () => void; // include closed connections in the list
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    // An open menu or dialog takes Escape first.
    const key = (e: KeyboardEvent) =>
      e.key === "Escape" && !e.defaultPrevented && close();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      before?.focus?.({ preventScroll: true });
    };
    // Focus moves once per opened connection, not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const names = useNames();
  const { state, copy } = useCopy();
  const only = (by: Facet, v: string) => link("Connections", { params: { [by]: v } });
  return (
    <aside className="inspector" ref={panel} tabIndex={-1} aria-label="Connection details">
      <header>
        <SiteMark site={f.site} open={!f.Ended} />
        <h2>
          <a href={link("Sites", { key: f.site })}>{f.site || "Unknown site"}</a>
        </h2>
        <Button
          variant="ghost"
          size={state === "failed" ? "default" : "icon"}
          title="Copy these details as text"
          onClick={() => copy(describe(f, names[f.device]))}
        >
          {state === "copied" ? <Check className="text-good" /> : <Copy />}
          <span aria-live="polite" className={state === "failed" ? undefined : "sr-only"}>
            {state === "copied" ? "Copied" : state === "failed" ? "Couldn’t copy" : "Copy"}
          </span>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Close details" onClick={close}>
          <X />
        </Button>
      </header>
      <div className="volume">
        <dl>
          <div>
            <dt><i className="up">↑</i> TX</dt>
            <dd>
              {bytes(f.Up)}
              <small>{f.Up.toLocaleString()} bytes</small>
            </dd>
          </div>
          <div>
            <dt><i className="down">↓</i> RX</dt>
            <dd>
              {bytes(f.Down)}
              <small>{f.Down.toLocaleString()} bytes</small>
            </dd>
          </div>
        </dl>
        <span className="split" aria-hidden>
          <i className="up" style={{ flexGrow: f.Up, minWidth: f.Up ? 2 : 0 }} />
          <i className="down" style={{ flexGrow: f.Down, minWidth: f.Down ? 2 : 0 }} />
        </span>
      </div>
      <ol className="hops">
        <li>
          <DeviceMark ip={f.device} />
          <span>Device</span>
          <a href={link("Devices", { key: f.device })}><DeviceName ip={f.device} both /></a>
          <small>Source port {splitAddress(f.Source)[1] || "unknown"}</small>
        </li>
        {f.App && (
          <li>
            <i className="mark"><AppWindow size={14} aria-hidden /></i>
            <span>App</span>
            <b>{f.App}</b>
          </li>
        )}
        <li>
          <i className="mark"><ListFilter size={14} aria-hidden /></i>
          <span>Rule</span>
          <code>{f.Rule || "Not reported"}</code>
        </li>
        <li>
          <i className="mark"><Split size={14} aria-hidden /></i>
          <span>Route</span>
          <a className="path" href={only("route", f.Outbound)}>
            {f.path.length ? (
              f.path.map((p, i) => (
                <Fragment key={p}>
                  {i > 0 && <ChevronRight size={13} aria-hidden />}
                  {i === 0 ? (
                    <GroupTag name={p} />
                  ) : (
                    <span>{p}</span>
                  )}
                </Fragment>
              ))
            ) : (
              "Unknown"
            )}
          </a>
        </li>
        <li>
          <i className="mark"><Server size={14} aria-hidden /></i>
          <span>Destination</span>
          <code>{f.Destination}</code> <span className="sub">{f.Network.toUpperCase()}</span>
        </li>
      </ol>
      <div className={f.Ended ? "lifespan" : "lifespan open"}>
        <p>
          <small>Opened</small>
          {date(f.Started)}
        </p>
        <span className="for">{lasted(f)}</span>
        <p>
          <small>{f.Ended ? "Closed" : "Now"}</small>
          {f.Ended ? date(f.Ended) : "Still open"}
        </p>
      </div>
      <div className="inspector-actions">
        <Button variant="outline" className="px-2" asChild>
          <a
            href={link("Connections", { params: { device: f.device, site: f.site } })}
            title="All connections from this device to this site"
            onClick={any}
          >
            Show similar
          </a>
        </Button>
        {!f.Ended && (
          <Command
            className="px-2 text-red hover:text-red"
            node={node}
            body={{ Action: "close", ID: f.ID }}
            confirm={{
              title: "Close this connection?",
              body: `This ends the connection to ${f.site}. The app may open a new one.`,
              action: "Close connection",
            }}
          >
            Close connection
          </Command>
        )}
      </div>
    </aside>
  );
}
