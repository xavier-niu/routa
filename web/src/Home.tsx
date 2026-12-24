import { Maximize2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Coverage, NoConnections } from "./components/audit";
import { DevicePicker } from "./components/DevicePicker";
import { RangePicker } from "./components/RangePicker";
import { TotalTraffic } from "./components/TotalTraffic";
import { GroupShare, Paths, Rhythm } from "./components/charts";
import { Button } from "./components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./components/ui/dialog";
import { useAudit } from "./data";
import { bytes, count } from "./format";
import { ConnectionsChart, TrafficChart } from "./Spark";

// A card that opens larger wherever it is clicked. Holding it or dragging along
// it reads the chart instead.
function Larger({
  title,
  ranges,
  devices,
  children,
}: {
  title: string;
  ranges: boolean;
  devices: boolean; // can be told apart
  children: (big: boolean, device: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [device, choose] = useState("");
  const picker = devices && <DevicePicker of={title} device={device} choose={choose} />;
  const button = useRef<HTMLButtonElement>(null);
  const press = useRef({ x: 0, y: 0, at: 0 });
  return (
    <>
      <section
        className="panel larger"
        onPointerDown={(e) => (press.current = { x: e.clientX, y: e.clientY, at: e.timeStamp })}
        onClick={(e) => {
          const { x, y, at } = press.current;
          const held = e.timeStamp - at > 500 || Math.hypot(e.clientX - x, e.clientY - y) > 8;
          // From the keyboard there was no press.
          if (e.detail === 0 || !held) setOpen(true);
        }}
      >
        <header className="section-head">
          <h2>{title}</h2>
          {picker}
          <Button ref={button} variant="ghost" size="icon" aria-label={`Show ${title} larger`} title="Show larger">
            <Maximize2 />
          </Button>
        </header>
        {children(false, device)}
      </section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="larger-view"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            // Not the first range, which would look chosen.
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            button.current?.focus();
          }}
        >
          <header className="section-head">
            <DialogTitle>{title}</DialogTitle>
            {picker}
            {ranges && <RangePicker />}
            <DialogClose />
          </header>
          {children(true, device)}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function Overview() {
  const { node, flows, range, ready, error } = useAudit();
  // Live traffic goes back a minute.
  const traffic = node.Traffic === "record" ? range : "60";
  const off = node.Connections === "off";
  // Which device had the traffic is told by the connections.
  const devices = node.Connections === "record";
  const recorded = node.Traffic === "record";
  const both = devices && recorded;
  const some = flows.length > 0;
  const beside = some || (!off && !ready && !error);
  const groups = (
    <section className="panel">
      <header className="section-head">
        <h2>Policy groups</h2>
      </header>
      {some && <GroupShare />}
    </section>
  );
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{node.Name}</h1>
          <p className="sub">
            <span className={node.Online ? "status" : "status off"}>
              {node.Online ? "Connected" : "Disconnected"}
            </span>
            {node.Version && " sing-box " + node.Version}
            {node.Online &&
              " · " + count(node.Status?.connectionsIn ?? 0, "open connection")}
            {node.Online && ` · ${bytes(node.Status?.memory ?? 0)} memory`}
          </p>
        </div>
        <RangePicker />
      </header>
      <div className="twins">
        <Larger title="Traffic" ranges={traffic !== "60"} devices={both}>
          {(big, device) => <TrafficChart node={node} range={traffic} device={device} big={big} />}
        </Larger>
        {devices && (
          <Larger title="Connections" ranges devices>
            {(big, device) => <ConnectionsChart node={node} range={range} device={device} big={big} />}
          </Larger>
        )}
      </div>
      {recorded && (
        // The second one has its place from the start, or the first would
        // shrink when the connections are there.
        <div className={beside ? "pair" : undefined}>
          <TotalTraffic node={node} range={range} devices={both} />
          {beside && groups}
        </div>
      )}
      {/* Below the first card: it may appear late, and must not push that down. */}
      <Coverage />
      {off && <NoConnections />}
      {some && (
        <>
          <Paths />
          {recorded ? <Rhythm /> : <div className="pair"><Rhythm />{groups}</div>}
        </>
      )}
    </>
  );
}
