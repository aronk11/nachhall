// Appearance: colour scheme, accent, type, size, density, corners, stage layout.
// The stylesheet reads data attributes and a few custom properties on <html>;
// this module is the only place that sets them.

/** Accent presets. `l`/`c`/`h` are the fill in OKLCH; `ink` is the text on it. */
export const ACCENTS = [
  { id: "bernstein", label: "Bernstein", h: 70, c: 0.15, l: 0.8, ink: "dark" },
  { id: "gelb", label: "Signalgelb", h: 96, c: 0.17, l: 0.87, ink: "dark" },
  { id: "orange", label: "Orange", h: 47, c: 0.18, l: 0.72, ink: "dark" },
  { id: "rot", label: "Rot", h: 26, c: 0.2, l: 0.62, ink: "light" },
  { id: "magenta", label: "Magenta", h: 355, c: 0.2, l: 0.63, ink: "light" },
  { id: "violett", label: "Violett", h: 300, c: 0.17, l: 0.62, ink: "light" },
  { id: "blau", label: "Blau", h: 258, c: 0.17, l: 0.62, ink: "light" },
  { id: "tuerkis", label: "Türkis", h: 195, c: 0.12, l: 0.76, ink: "dark" },
  { id: "gruen", label: "Grün", h: 150, c: 0.17, l: 0.78, ink: "dark" },
  { id: "graphit", label: "Graphit", mono: true },
];

export const DEFAULT_APPEARANCE = Object.freeze({
  mode: "system",
  black: false,
  tint: "graphit",
  accent: "bernstein",
  hue: 258,
  font: "nachhall",
  scale: 1,
  density: "normal",
  radius: "soft",
  stage: "tiles",
  motion: true,
});

const CHOICES = {
  mode: ["system", "light", "dark"],
  tint: ["graphit", "neutral", "sand"],
  accent: [...ACCENTS.map((a) => a.id), "custom"],
  font: ["nachhall", "system", "geist"],
  density: ["compact", "normal", "roomy"],
  radius: ["sharp", "soft", "round"],
  stage: ["tiles", "list"],
};
export const SCALES = [0.9, 1, 1.1, 1.25];

/** Fills gaps and drops values this version does not know. */
export function normalizeAppearance(raw) {
  const out = { ...DEFAULT_APPEARANCE };
  if (!raw || typeof raw !== "object") return out;
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (allowed.includes(raw[key])) out[key] = raw[key];
  }
  if (typeof raw.black === "boolean") out.black = raw.black;
  if (typeof raw.motion === "boolean") out.motion = raw.motion;
  if (Number.isFinite(raw.hue)) out.hue = ((Math.round(raw.hue) % 360) + 360) % 360;
  if (Number.isFinite(raw.scale)) out.scale = SCALES.reduce((best, s) => (Math.abs(s - raw.scale) < Math.abs(best - raw.scale) ? s : best), 1);
  return out;
}

/** A free hue as an accent: yellows and greens stay light with dark text, the rest carry white. */
export function customAccent(h) {
  const bright = h >= 50 && h <= 200;
  return { h, c: 0.16, l: bright ? 0.8 : 0.63, ink: bright ? "dark" : "light" };
}

export const accentOf = (ap) => (ap.accent === "custom" ? customAccent(ap.hue) : ACCENTS.find((a) => a.id === ap.accent) ?? ACCENTS[0]);

const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)");
const CACHE_KEY = "nachhall.appearance";
let current = normalizeAppearance(null);
/** Only a page that applied a look follows the system; the overlay sets its own. */
let live = false;

export function applyAppearance(raw) {
  current = normalizeAppearance(raw);
  live = true;
  const ap = current;
  const root = document.documentElement;
  const dark = ap.mode === "dark" || (ap.mode === "system" && (systemDark?.matches ?? true));
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.depth = ap.black ? "black" : "normal";
  root.dataset.tint = ap.tint;
  root.dataset.font = ap.font;
  root.dataset.density = ap.density;
  root.dataset.radius = ap.radius;
  root.dataset.stage = ap.stage;
  root.dataset.motion = ap.motion ? "on" : "off";
  root.style.zoom = ap.scale === 1 ? "" : String(ap.scale);

  const accent = accentOf(ap);
  root.dataset.accent = accent.mono ? "mono" : "color";
  for (const key of ["h", "c", "l"]) {
    if (accent.mono) root.style.removeProperty(`--acc-${key}`);
    else root.style.setProperty(`--acc-${key}`, String(accent[key]));
  }
  root.dataset.ink = accent.mono ? "auto" : accent.ink;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", dark ? "dark" : "light");
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(ap));
  } catch {
    // Storage may be unavailable; the config file is the source of truth anyway.
  }
  return ap;
}

/** The look from the last run, so the window does not flash the default first. */
export function applyCachedAppearance() {
  let cached = null;
  try {
    cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
  } catch {
    cached = null;
  }
  applyAppearance(cached);
}

systemDark?.addEventListener?.("change", () => {
  if (live && current.mode === "system") applyAppearance(current);
});
