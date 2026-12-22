// Appearance: follow the system, or force light or dark. Remembered on this
// device; applied before the first paint (see main.tsx).
export type Theme = "system" | "light" | "dark";

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem("routa.theme");
    if (v === "light" || v === "dark") return v;
  } catch {
    // storage unavailable
  }
  return "system";
}

const system = matchMedia("(prefers-color-scheme: dark)");
export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", t);
  // The browser's own bar around the page.
  const dark = t === "dark" || (t === "system" && system.matches);
  document
    .querySelector("meta[name=theme-color]")
    ?.setAttribute("content", dark ? "#0b0e14" : "#f4f6fa");
}
system.addEventListener("change", () => applyTheme(getTheme()));

export function setTheme(t: Theme) {
  try {
    localStorage.setItem("routa.theme", t);
  } catch {
    // storage unavailable
  }
  applyTheme(t);
}
