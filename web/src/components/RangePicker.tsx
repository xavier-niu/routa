import { ChevronDown, Clock, LoaderCircle, ZoomOut } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { useAudit } from "../data";
import { between, longest, parseRange, presets, rangeName } from "../range";
import { ErrorText } from "./ErrorText";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

// As a date field wants it, in local time.
const local = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function RangePicker() {
  const { wanted, range, before, goBack } = useAudit();
  const [open, show] = useState(false);
  return (
    <div className="range-picker">
      {before && (
        <Button variant="ghost" size="icon" aria-label="Zoom out" title={"Back to " + rangeName(before)} onClick={goBack}>
          <ZoomOut />
        </Button>
      )}
      <Popover open={open} onOpenChange={show}>
        <PopoverTrigger asChild>
          <Button variant="outline" aria-label={"Time range: " + rangeName(wanted)}>
            {wanted === range ? <Clock className="text-ink-2" /> : <LoaderCircle className="animate-spin text-ink-2" />}
            {rangeName(wanted)}
            <ChevronDown className="text-ink-2" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="range-menu" aria-label="Time range">
          <Menu done={() => show(false)} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Menu({ done }: { done: () => void }) {
  const { wanted, setRange, node } = useAudit();
  const [error, fail] = useState("");
  const { seconds, from, to } = parseRange(wanted);
  const [now] = useState(() => Date.now());
  const kept = node.RetentionDays * 86400;
  const choose = (range: string) => {
    setRange(range);
    done();
  };
  return (
    <>
      <div role="radiogroup" aria-label="Built-in ranges" className="range-presets">
        {presets.filter((p) => p.seconds <= kept).map((p) => (
          <button
            key={p.seconds}
            type="button"
            role="radio"
            aria-checked={wanted === String(p.seconds)}
            className={cn(wanted === String(p.seconds) && "on")}
            onClick={() => choose(String(p.seconds))}
          >
            {p.text}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const [a, b] = ["from", "to"].map((n) => new Date(String(form.get(n))).getTime());
          if (!a || !b) return fail("Enter a start and an end");
          if (b <= a) return fail("The end must be after the start");
          if (a > now) return fail("The start is in the future");
          if (b - a > longest * 1000) return fail(`Choose ${longest / 86400} days or less`);
          choose(between(a, b));
        }}
      >
        <label>
          From
          <Input type="datetime-local" name="from" defaultValue={local(from ?? now - seconds * 1000)} min={local(now - kept * 1000)} max={local(now)} />
        </label>
        <label>
          To
          <Input type="datetime-local" name="to" defaultValue={local(to ?? now)} />
        </label>
        <ErrorText error={error} />
        <Button>Apply</Button>
        <p className="sub">Or drag across a chart on Overview.</p>
      </form>
    </>
  );
}
