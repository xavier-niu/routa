import { useContext, useState, type ComponentType, type ReactNode } from "react";
import { cn } from "cn";
import { LoaderCircle, Search, X, type LucideProps } from "lucide-react";
import { AdminAccess, control, type NodeInfo } from "../api";
import { qualityOf, type Quality } from "../region";
import { ask } from "./confirm";
import { Hint } from "./Hint";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
// A few choices side by side, the pill sliding to the one picked.
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  icons,
}: {
  value: T;
  options: { value: T; label: string; icon?: ComponentType<LucideProps> }[];
  onChange: (v: T) => void;
  label: string;
  icons?: boolean; // only these, the labels show when pointed at
}) {
  const at = options.findIndex((o) => o.value === value);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative grid h-fit w-fit shrink-0 auto-cols-fr grid-flow-col rounded-[10px] bg-fill p-0.5"
    >
      <span
        aria-hidden
        className="absolute inset-y-0.5 left-0.5 rounded-[8px] bg-thumb shadow-[0_1px_3px_rgb(20_30_60/.16)] transition-transform duration-250 ease-[cubic-bezier(.32,.72,0,1)]"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${at * 100}%)`,
        }}
      />
      {options.map(({ icon: Icon, ...o }) => {
        const button = (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            onClick={() => onChange(o.value)}
            className={cn(
              // Fingers get a few more pixels than the eye sees.
              "relative h-7 rounded-[7px] px-3 text-[13px] whitespace-nowrap transition-colors after:absolute after:inset-x-0 after:-inset-y-1.5 max-sm:px-2.5",
              o.value === value
                ? "font-medium text-ink"
                : "text-ink-2 hover:text-ink",
            )}
          >
            {Icon ? (
              // A narrow screen has room for the icons only.
              <span className="flex items-center justify-center gap-1.5">
                <Icon size={icons ? 16 : 15} aria-hidden />
                <span className={icons ? "sr-only" : "max-sm:sr-only"}>{o.label}</span>
              </span>
            ) : (
              o.label
            )}
          </button>
        );
        return icons ? <Hint key={o.value} text={o.label} side="top">{button}</Hint> : button;
      })}
    </div>
  );
}

const tones: Record<Quality, string> = {
  great: "bg-good",
  ok: "bg-[#eab308]",
  slow: "bg-red",
  down: "bg-red",
  unknown: "bg-fill",
};
export function Latency({ ms }: { ms?: number }) {
  const delay = ms && ms > 0 ? ms : undefined;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <i className={cn("size-2 rounded-full", tones[qualityOf(delay)])} aria-hidden />
      <span className="text-right text-xs tabular-nums text-ink-2">
        {delay ? delay + " ms" : "—"}
      </span>
    </span>
  );
}

export function SearchBox({
  query,
  change,
  label,
}: {
  query: string;
  change: (q: string) => void;
  label: string;
}) {
  return (
    <label className="search">
      <Search size={15} aria-hidden />
      <Input
        aria-label={label}
        className="pr-9 pl-9"
        type="text"
        placeholder={label}
        value={query}
        onChange={(e) => change(e.target.value)}
      />
      {query && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Clear search"
          onClick={() => change("")}
        >
          <X />
        </Button>
      )}
    </label>
  );
}
export function Command({
  node,
  body,
  children,
  confirm,
  className,
}: {
  node: NodeInfo;
  body: Record<string, string>;
  children: ReactNode;
  confirm?: { title: string; body?: string; action: string };
  className?: string;
}) {
  const [state, set] = useState("");
  if (!useContext(AdminAccess)) return null;
  return (
    <Button
      variant="outline"
      className={className}
      disabled={!node.Online || !!state}
      onClick={async () => {
        if (confirm && !(await ask(confirm))) return;
        set("Working");
        try {
          await control(node.ID, body);
          set("Done");
        } catch {
          set("Failed");
        }
        setTimeout(() => set(""), 1800);
      }}
    >
      {state === "Working" ? (
        <LoaderCircle size={15} className="animate-spin" />
      ) : (
        state || children
      )}
    </Button>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
