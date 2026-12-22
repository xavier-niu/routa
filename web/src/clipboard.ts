import { useEffect, useState } from "react";

// Browsers offer the clipboard only on HTTPS and localhost. Routa is often
// opened over plain HTTP inside a tailnet, so the older way is the fallback.
async function write(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const before = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  document.body.append(area);
  area.select();
  const done = document.execCommand("copy");
  area.remove();
  before?.focus({ preventScroll: true });
  if (!done) throw Error("Copying is not allowed");
}

// What happened to the last copy, for two seconds.
export function useCopy() {
  const [state, set] = useState<"copied" | "failed">();
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => set(undefined), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = (text: string) =>
    write(text).then(
      () => set("copied"),
      () => set("failed"),
    );
  return { state, copy };
}
