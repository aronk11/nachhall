// Pure helpers. No DOM access in here, so they can be tested with plain Node.

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for use in HTML content and attribute values. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** A stable hue (0–359) per name, so everyone keeps their colour. */
export function hue(name) {
  let h = 2166136261;
  for (const ch of String(name)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

/** Up to two initials: first letters of the first two words, else the first two letters. */
export function initials(name) {
  const words = String(name).split(/[\s._\-|/]+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, "")).filter(Boolean);
  if (words.length === 0) return "?";
  const first = Array.from(words[0]);
  const letters = words.length > 1 ? [first[0], Array.from(words[1])[0]] : first.slice(0, 2);
  return letters.join("").toUpperCase();
}

const BBCODE_TAGS = /\[\/?(?:b|i|u|s|color|size|img|center|left|right|hr|list|\*|url)(?:=[^\]]*)?\]/gi;

/**
 * Turns a TeamSpeak chat message into safe HTML.
 * Everything is escaped first; links are only underlined, never made
 * clickable, and all other BBCode is dropped.
 */
export function renderText(text) {
  let s = esc(text);
  s = s.replace(/\[url(?:=[^\]]*)?\]([\s\S]*?)\[\/url\]/gi, (_, label) => `<u>${label}</u>`);
  s = s.replace(BBCODE_TAGS, "");
  s = s.replace(/(^|[\s(])((?:https?|ts3server):\/\/[^\s<]+)/g, "$1<u>$2</u>");
  return s;
}

const ERROR_HINTS = [
  [/timeout|not acked/i, "Der Server antwortet nicht. Stimmt die Adresse?"],
  [/resolve|dns/i, "Die Adresse konnte nicht gefunden werden."],
  [/password/i, "Das Passwort stimmt nicht."],
  [/\bbann?ed\b|\bban\b/i, "Du bist auf diesem Server gesperrt."],
  [/max.?clients|server.?is.?full/i, "Der Server ist voll."],
  [/nickname.{0,12}in.?use/i, "Dieser Nickname ist dort schon vergeben."],
  [/flood/i, "Zu viele Anfragen. Warte einen Moment."],
  [/permission/i, "Dafür fehlt dir die Berechtigung."],
  [/identity file .* damaged/i, "Deine Identitätsdatei ist beschädigt."],
  [/requested audio device is not available/i, "Kein Audiogerät gefunden."],
];

/** Maps an engine error to a sentence a person can act on, keeping the original. */
export function humanizeError(raw, fallback = "Das hat nicht geklappt.") {
  const text = String(raw ?? "").trim();
  if (!text) return { text: fallback, raw: "" };
  const hit = ERROR_HINTS.find(([pattern]) => pattern.test(text));
  return hit ? { text: hit[1], raw: text } : { text, raw: "" };
}

const KEY_NAMES = {
  Backquote: "^", Space: "Leertaste", CapsLock: "Feststell", Pause: "Pause", ScrollLock: "Rollen",
  Insert: "Einfg", Home: "Pos1", End: "Ende", PageUp: "Bild↑", PageDown: "Bild↓", Tab: "Tab",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", IntlBackslash: "<",
};

/** A short label for a `KeyboardEvent.code`. */
export function keyLabel(code) {
  if (!code) return "Keine";
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");
}

/** Keys that make no sense for push-to-talk because they are needed to operate the app. */
export function isReservedKey(code) {
  return ["Escape", "Enter", "NumpadEnter", "Backspace", "Delete"].includes(code)
    || /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code);
}

export function clockTime(date = new Date()) {
  return date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}
