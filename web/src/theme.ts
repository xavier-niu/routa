// Appearance: follow the system, or force light or dark. Remembered on this
// device; applied before the first paint (see main.tsx).
export type Theme = "system" | "light" | "dark";

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem("singboxd.theme");
    if (v === "light" || v === "dark") return v;
  } catch {
    // storage unavailable
  }
  return "system";
}

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", t);
}

export function setTheme(t: Theme) {
  try {
    localStorage.setItem("singboxd.theme", t);
  } catch {
    // storage unavailable
  }
  applyTheme(t);
}
