import { ChevronDown } from "lucide-react";
import { useAudit } from "../data";
import { groupBy, quiet } from "../flows";
import { DeviceName } from "./audit";
import { Choose } from "./Choose";
import { Button } from "./ui/button";
import { useNames } from "../hooks";

// What a chart is about: one device, or all of them while it is "".
export function DevicePicker({
  of,
  device,
  choose,
}: {
  of: string; // the chart
  device: string;
  choose: (device: string) => void;
}) {
  const { flows, offline } = useAudit();
  const names = useNames();
  // As on the Devices page. The chosen one stays when another range is
  // without it.
  const ips = [
    ...groupBy(flows, "device").sort((a, b) => b.count - a.count),
    ...offline.map(quiet),
  ].map((d) => d.name).filter(Boolean);
  if (device && !ips.includes(device)) ips.unshift(device);
  const show = (ip: string) => (ip ? <DeviceName ip={ip} /> : "All devices");
  return (
    // It is on cards that open when clicked, which it must not do.
    <span className="device-picker" onClick={(e) => e.stopPropagation()}>
      <Choose
        value={device}
        onChange={choose}
        options={["", ...ips].map((ip) => ({
          value: ip,
          text: ip ? names[ip] || ip : "All devices",
          label: <span className="truncate">{show(ip)}</span>,
        }))}
      >
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Device in ${of}: ${device ? names[device] || device : "all"}`}
        >
          <span className="truncate">{show(device)}</span>
          <ChevronDown className="text-ink-2" />
        </Button>
      </Choose>
    </span>
  );
}
