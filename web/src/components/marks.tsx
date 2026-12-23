// Small marks that make a row easy to find again.
import { Globe, Laptop, Monitor, Network, Smartphone, Tablet, type LucideProps } from "lucide-react";
import { useRef } from "react";
import { useAudit, useUpdates } from "../data";
import { useDeviceIcon } from "../hooks";

const hues = 6;
// Devices and policy groups are few, so each gets a color of its own until all
// are taken. This browser remembers which, to keep them the same next time.
function palette(key: string) {
  let taken = new Map<string, number>();
  try {
    taken = new Map(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    // start again
  }
  return (name: string) => {
    if (!taken.has(name)) {
      const used = new Array<number>(hues).fill(0);
      for (const hue of taken.values()) used[hue]++;
      // In a fixed order: neighbours in it are the easiest to tell apart.
      taken.set(name, used.indexOf(Math.min(...used)));
      try {
        localStorage.setItem(key, JSON.stringify([...taken]));
      } catch {
        // kept for this visit only
      }
    }
    return "hue-" + taken.get(name);
  };
}
const groupColor = palette("routa.group-hues");
// "direct" is not a group: it means no proxy, so it stays gray.
export const groupHue = (name: string) =>
  !name || /^direct$/i.test(name) ? "" : groupColor(name);
// For the charts, where a device is told apart by its color.
export const deviceHue = palette("routa.device-hues");

const isAddress = (site: string) => !site || /^[\d.]+$|:/.test(site);

// A domain or a bare IP address. "open" adds the green dot of a connection
// that is still open.
export function SiteMark({ site, open }: { site: string; open?: boolean }) {
  const address = isAddress(site);
  const Icon = address ? Network : Globe;
  const label =
    (address ? "IP address" : "Domain") +
    (open === undefined ? "" : open ? ", open" : ", closed");
  return (
    <span className={"mark " + (address ? "ip" : "domain")} role="img" aria-label={label} title={label}>
      <Icon size={14} aria-hidden />
      {open && <i className="dot" />}
    </span>
  );
}

// Green when the device had a connection in the last 15 minutes, gray when not.
// It flashes once each time a refresh brings something new from the device.
export function ActiveDot({ ip }: { ip: string }) {
  const active = useAudit().active.has(ip);
  const label = active ? "Active in the last 15 minutes" : "Inactive for over 15 minutes";
  const updates = useUpdates(ip);
  const first = useRef(updates); // not for what came before it was shown
  return (
    <i
      key={updates}
      className={!active ? "dot away" : updates !== first.current ? "dot flash" : "dot"}
      role="img"
      aria-label={label}
      title={label}
    />
  );
}
// On its side: upright, it looks like a phone at this size.
const TabletIcon = (props: LucideProps) => <Tablet {...props} className="-rotate-90" />;
// What a device can be shown as, each on a color of its own. It is a desktop
// until someone says otherwise.
export const deviceIcons = [
  { value: "desktop", label: "Desktop", icon: Monitor, hue: "hue-0" },
  { value: "laptop", label: "Laptop", icon: Laptop, hue: "hue-2" },
  { value: "tablet", label: "Tablet", icon: TabletIcon, hue: "hue-1" },
  { value: "phone", label: "Phone", icon: Smartphone, hue: "hue-4" },
];
// A device, with its dot on the corner.
export function DeviceMark({ ip }: { ip: string }) {
  const kind = useDeviceIcon(ip);
  const { icon: Icon, hue } = deviceIcons.find((d) => d.value === kind) ?? deviceIcons[0];
  return (
    <span className={"mark " + hue}>
      <Icon size={14} aria-hidden />
      <ActiveDot ip={ip} />
    </span>
  );
}

export const GroupTag = ({ name }: { name: string }) => (
  <span className={"tag " + groupHue(name)} title={name}>
    <i />
    <span className="truncate">{name}</span>
  </span>
);

// The group that chose the route, then where it left the network.
export function Route({ path }: { path: string[] }) {
  if (!path.length) return <span className="sub">Unknown</span>;
  const last = path[path.length - 1];
  return (
    <span className="route" title={path.join(" → ")}>
      <GroupTag name={path[0]} />
      {path.length > 1 && (
        <>
          <span className="truncate">{last}</span>
        </>
      )}
    </span>
  );
}
