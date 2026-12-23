import { Fragment, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, ListFilter, Pencil } from "lucide-react";
import { Coverage, DeviceName, Lane, lanePeak, NoConnections, RangeAxis, SortHead, useSort } from "./components/audit";
import { RangePicker } from "./components/RangePicker";
import { Empty, SearchBox, Segmented } from "./components/controls";
import { DeviceBars, SiteMap } from "./components/charts";
import { DeviceMark, deviceIcons, GroupTag, SiteMark } from "./components/marks";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";
import type { Known } from "./api";
import { useAudit } from "./data";
import { amount, groupBy, quiet, total, valueOf, type Bundle, type Dimension, type Summary } from "./flows";
import { bytes, clock, count, lately } from "./format";
import { ErrorText } from "./components/ErrorText";
import { saveDevice, useDeviceIcon, useNames } from "./hooks";
import { recall, remember, usePlaced, useReading } from "./reading";
import { link, type Place } from "./route";

type Kind = "Devices" | "Sites";
const dimension = { Devices: "device", Sites: "site" } as const;
const heading = {
  device: "Devices",
  site: "Sites",
  group: "Policy groups",
  rule: "Rules",
  route: "Outbounds",
};

export function Activity({ kind, place }: { kind: Kind; place: Place }) {
  return place.key === undefined ? (
    <List kind={kind} place={place} />
  ) : (
    <Profile key={kind + place.key} kind={kind} name={place.key} />
  );
}

const mark = (by: Dimension, name: string) =>
  by === "device" ? (
    <DeviceMark ip={name} />
  ) : by === "site" ? (
    <SiteMark site={name} />
  ) : null;
const label = (by: Dimension, name: string) =>
  by === "device" ? (
    <DeviceName ip={name} both />
  ) : by === "site" ? (
    <SiteName site={name} />
  ) : (
    name || "Unknown"
  );
// Lets a long text break at the given places instead of inside a word.
const Breakable = ({ text, after }: { text: string; after: RegExp }) =>
  text.split(after).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
// A site breaks before "example.com".
const SiteName = ({ site }: { site: string }) => (
  <Breakable text={site || "Unknown"} after={/(?<=\.)(?=[^.]+\.[^.\d]+$)/} />
);

const views = [
  { value: "all", label: "All" },
  { value: "group", label: "Policy group" },
  { value: "rule", label: "Rule" },
];

function List({ kind, place }: { kind: Kind; place: Place }) {
  const by = dimension[kind];
  const view = place.params.get("view");
  const within =
    kind === "Sites" && (view === "group" || view === "rule") ? view : undefined;
  const { flows, offline } = useAudit();
  const [query, search] = usePlaced("query", "");
  const names = useNames();
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => !q ? flows : flows.filter((f) =>
    [
      f[by] || "unknown",
      by === "device" ? names[f.device] : "",
      within ? valueOf(f, within) : "",
    ].some((text) => text?.toLowerCase().includes(q)),
  ), [flows, q, by, within, names]);
  const others =
    by === "device"
      ? offline.filter((d) =>
          [d.Address, names[d.Address]].some((text) => text?.toLowerCase().includes(q)),
        )
      : [];
  return (
    <>
      <header className="page-head">
        <h1>{kind}</h1>
        <RangePicker />
      </header>
      <Coverage />
      {flows.length || (by === "device" && offline.length) ? (
        <>
          <div className="toolbar">
            <SearchBox
              label={"Search " + kind.toLowerCase()}
              query={query}
              change={search}
            />
            {kind === "Sites" && (
              <Segmented
                label="Group sites by"
                options={views}
                value={within ?? "all"}
                onChange={(v) => {
                  location.hash = link("Sites", {
                    params: { view: v === "all" ? undefined : v },
                  });
                }}
              />
            )}
          </div>
          {kind === "Devices" ? (
            matches.length > 0 && <DeviceBars flows={matches} />
          ) : (
            <SiteMap flows={matches} />
          )}
          <Breakdown
            key={within}
            flows={matches}
            all={flows}
            by={by}
            offline={others}
            within={within}
            to={(name) => link(kind, { key: name })}
          />
          {!matches.length && !others.length && <Empty>No {kind.toLowerCase()} match</Empty>}
        </>
      ) : (
        <NoConnections />
      )}
    </>
  );
}

const columns = {
  name: (r: Summary) => r.name,
  count: (r: Summary) => r.count,
  peers: (r: Summary) => r.peers,
  up: (r: Summary) => r.up,
  down: (r: Summary) => r.down,
  last: (r: Summary) => r.last,
  group: (r: Summary) => r.groups[0] ?? "",
};
// The busiest group, and the rest behind "+2". A tap opens it too, since
// tooltips otherwise need a mouse or keyboard.
function Groups({ names }: { names: string[] }) {
  const [open, toggle] = useState(false);
  if (!names.length) return <span className="sub">Unknown</span>;
  return (
    <span className="groups">
      <GroupTag name={names[0]} />
      {names.length > 1 && (
        <Tooltip open={open} onOpenChange={toggle}>
          <TooltipTrigger
            className="more-groups"
            aria-label={`${count(names.length - 1, "more group")}`}
            onClick={(e) => {
              e.preventDefault();
              toggle(true);
            }}
          >
            +{names.length - 1}
          </TooltipTrigger>
          <TooltipContent>
            <ul>
              {names.map((n) => (
                <li key={n}><GroupTag name={n} /></li>
              ))}
            </ul>
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}

// Rows share one time axis, so bursts and gaps line up from row to row. With
// "within", they sit under the policy group or rule that handled them, and a
// site handled by two groups appears in both.
function Breakdown({
  flows,
  all = flows,
  offline = [],
  by,
  within,
  to,
  peers = true,
  first = 50,
}: {
  flows: Bundle[];
  all?: Bundle[]; // before a search
  offline?: Known[]; // listed after the devices in flows
  by: Dimension;
  within?: "group" | "rule";
  to: (name: string) => string;
  peers?: boolean;
  first?: number;
}) {
  const [sort, toggle] = useSort(columns, "up", by);
  const [limits, more] = usePlaced<Record<string, number>>("limits" + by, {});
  // Devices tell when each was last active, the others when one last opened.
  const seen = by === "device";
  // Devices are compared with each other, so their bars have one scale, which
  // a search does not change.
  const { from, to: until, lastSeen } = useAudit();
  const most = useMemo(
    () => (seen ? lanePeak(groupBy(all, by), { from, to: until }) : undefined),
    [all, by, seen, from, until],
  );
  const value = seen && sort.by === "last" ? (r: Summary) => r.seen : columns[sort.by];
  // Totals keep changing. While someone reads the list its order does not, and
  // a name that turns up meanwhile goes last.
  const table = useRef<HTMLDivElement>(null);
  const reading = useReading(table);
  const order = sort.by + sort.down;
  const ranks = useRef<{ order: string; of: Map<string, Map<string, number>> }>({
    order,
    of: new Map(),
  });
  if (ranks.current.order !== order) ranks.current = { order, of: new Map() };
  const summarize = (list: Bundle[], key: Dimension, section = "") => {
    const rank = reading ? ranks.current.of.get(key + section) : undefined;
    let all = groupBy(list, key);
    if (key === "device")
      all = all
        .map((r) => ({ ...r, seen: Math.max(r.seen, lastSeen.get(r.name) ?? 0) }))
        .concat(offline.map(quiet));
    const rows = all.sort((a, b) => {
      const i = rank?.get(a.name) ?? Infinity,
        j = rank?.get(b.name) ?? Infinity;
      if (i !== j) return i - j;
      if (sort.by !== "name" && sort.by !== "last") {
        // Nothing to compare: these stay below, the most recent first.
        const none = +!a.flows.length - +!b.flows.length;
        if (none || !a.flows.length) return none || b.seen - a.seen;
      }
      const x = value(a),
        y = value(b);
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1);
    });
    ranks.current.of.set(key + section, new Map(rows.map((r, i) => [r.name, i])));
    return rows;
  };
  const [left] = useState(() => recall<string>("left" + by));
  const sections = within ? summarize(flows, within) : [undefined];
  const head = { sort, toggle };
  const num = (id: keyof typeof columns) => (sort.by === id ? "num by" : "num");
  const sites = by === "site";
  const cells = (r: Summary) => !r.flows.length ? (
    <>
      <td className="lane" />
      <td className="num opt-1">–</td>
      {peers && <td className="num opt-2">–</td>}
      <td className="num">–</td>
      <td className="num">–</td>
      <td className={num("last") + " opt-2"}>{clock(r.seen)}</td>
    </>
  ) : (
    <>
      <td className="lane"><Lane flows={r.flows} most={most} /></td>
      {sites && within !== "group" && (
        <td className="opt-1 clip"><Groups names={r.groups} /></td>
      )}
      {!sites && <td className={num("count") + " opt-1"}>{r.count.toLocaleString()}</td>}
      {!sites && peers && <td className={num("peers") + " opt-2"}>{r.peers.toLocaleString()}</td>}
      <td className={num("up")}>{bytes(r.up)}</td>
      <td className={num("down")}>{bytes(r.down)}</td>
      <td className={num("last") + " opt-2"}>
        {!seen ? clock(r.last) : r.active ? "Now" : clock(r.seen)}
      </td>
    </>
  );
  return (
    <div className="table-wrap" ref={table}>
      <table className={within ? "grid-table breakdown grouped" : "grid-table breakdown"}>
        <thead>
          <tr>
            <SortHead id="name" text {...head}>{heading[by].slice(0, -1)}</SortHead>
            <th className="lane"><RangeAxis /></th>
            {sites && within !== "group" && (
              <SortHead id="group" text className="opt-1" {...head}>Group</SortHead>
            )}
            {!sites && (
              <SortHead id="count" className="num opt-1" {...head}>Connections</SortHead>
            )}
            {!sites && peers && (
              <SortHead id="peers" className="num opt-2" {...head}>
                {by === "device" ? "Sites" : "Devices"}
              </SortHead>
            )}
            <SortHead id="up" className="num" {...head}>TX</SortHead>
            <SortHead id="down" className="num" {...head}>RX</SortHead>
            <SortHead id="last" className="num opt-2" {...head}>
              {seen ? "Last active" : "Last opened"}
            </SortHead>
          </tr>
        </thead>
        {sections.map((section) => {
          const id = section?.name ?? "";
          const rows = summarize(section?.flows ?? flows, by, "/" + id);
          const limit = limits[id] ?? (within ? 10 : first);
          return (
            <tbody key={id}>
              {within && section && (
                <tr className="group-row">
                  <th scope="rowgroup" className="name">
                    <div className="entity">
                    {within === "rule" && <ListFilter size={15} aria-hidden />}
                    <a
                      className="cover"
                      href={link("Connections", { params: { [within]: section.name } })}
                    >
                      {within === "group" && section.name ? (
                        <GroupTag name={section.name} />
                      ) : (
                        <Breakable text={section.name || "Not reported"} after={/(?<=[=,[])/} />
                      )}
                    </a>
                    <span className="sub">{count(rows.length, "site")}</span>
                    </div>
                  </th>
                  {cells(section)}
                </tr>
              )}
              {rows.slice(0, limit).map((r) => (
                <tr key={r.name} className={(left === id + "/" + r.name ? "left" : "") + (r.flows.length ? "" : " offline")}>
                  <td className="name">
                    <div className="entity">
                    {mark(by, r.name)}
                    <a
                      className="cover"
                      href={to(r.name)}
                      onClick={() => remember("left" + by, id + "/" + r.name)}
                    >
                      {label(by, r.name)}
                      {!r.flows.length && <span className="sub ago">Last active {lately(r.seen)}</span>}
                    </a>
                    </div>
                  </td>
                  {cells(r)}
                </tr>
              ))}
              {rows.length > limit && (
                <tr className="more-row">
                  <td colSpan={7}>
                    <Button
                      variant="outline"
                      onClick={() => more({ ...limits, [id]: limit + 50 })}
                    >
                      Show more of {rows.length.toLocaleString()}
                    </Button>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

function Profile({ kind, name }: { kind: Kind; name: string }) {
  const by = dimension[kind];
  const { flows: all, offline } = useAudit();
  const flows = useMemo(() => all.filter((f) => f[by] === name), [all, by, name]);
  const others = (["device", "site", "route"] as const).filter((d) => d !== by);
  const away = by === "device" && offline.find((d) => d.Address === name);
  const here = (extra: Record<string, string> = {}) =>
    link("Connections", { params: { [by]: name, ...extra } });
  return (
    <>
      <header className="page-head">
        <div className="min-w-0">
          <a className="back" href={link(kind)}>
            <ArrowLeft size={14} aria-hidden />
            {kind}
          </a>
          {by === "device" ? (
            <DeviceTitle ip={name} />
          ) : (
            <h1>{name || "Unknown " + by}</h1>
          )}
          {flows.length > 0 && (
            <p className="sub">
              {count(amount(flows), "connection")} · TX{" "}
              {bytes(total(flows, "Up"))} · RX {bytes(total(flows, "Down"))} ·{" "}
              {amount(flows.filter((f) => !f.Ended))} open now
            </p>
          )}
          {away && <p className="sub">Last active {clock(away.Last)}</p>}
        </div>
        <RangePicker />
      </header>
      <Coverage />
      {flows.length ? (
        <>
          {others.map((d) => {
            return (
              <section key={d}>
                <header className="section-head">
                  <h2>{heading[d]}</h2>
                  <span className="sub">
                    {new Set(flows.map((f) => valueOf(f, d))).size.toLocaleString()}
                  </span>
                </header>
                <Breakdown flows={flows} by={d} to={(v) => here({ [d]: v })} peers={false} first={12} />
              </section>
            );
          })}
          <Button variant="outline" className="mt-8" asChild>
            <a href={here()}>
              Open all {amount(flows).toLocaleString()} connections
              <ArrowRight aria-hidden />
            </a>
          </Button>
        </>
      ) : (
        <NoConnections />
      )}
    </>
  );
}

function DeviceTitle({ ip }: { ip: string }) {
  const names = useNames();
  const icon = useDeviceIcon(ip);
  const [picked, pick] = useState(icon);
  const [editing, change] = useState(false);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const edit = (on: boolean) => {
    fail("");
    pick(icon);
    change(on);
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    wait(true);
    try {
      const name = String(new FormData(e.currentTarget).get("name")).trim();
      await saveDevice(ip, { name, icon: picked });
      edit(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  };
  if (editing)
    return (
      <form
        className="rename"
        onSubmit={submit}
        onKeyDown={(e) => e.key === "Escape" && edit(false)}
      >
        <Input
          className="w-64"
          name="name"
          aria-label={"Name for " + ip}
          placeholder="Living room NAS"
          defaultValue={names[ip]}
          maxLength={60}
          autoFocus
        />
        <Segmented label="Icon" value={picked} options={deviceIcons} onChange={pick} />
        <Button disabled={busy}>Save</Button>
        <Button type="button" variant="outline" onClick={() => edit(false)}>
          Cancel
        </Button>
        <ErrorText error={error} />
      </form>
    );
  return (
    <div className="device-title">
      <DeviceMark ip={ip} />
      <h1 className={names[ip] ? undefined : "addr"}>{names[ip] ?? ip}</h1>
      {names[ip] && <span className="addr sub">{ip}</span>}
      <Button variant="outline" onClick={() => edit(true)}>
        <Pencil className="size-3.5" aria-hidden />
        Edit device
      </Button>
    </div>
  );
}
