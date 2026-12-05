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
const LINKABLE = /^(?:https?|ts3server):\/\//i;

/** A clickable link. Both values are already escaped. */
const link = (url, label) => `<a class="link" href="#" data-action="open-link" data-url="${url}" title="${url}">${label}</a>`;

/**
 * Turns a TeamSpeak chat message into safe HTML.
 * Everything is escaped first; web and ts3server links become clickable
 * (the app opens them, never the page itself), all other BBCode is dropped.
 */
export function renderText(text) {
  let s = esc(text);
  s = s.replace(/\[url(?:=([^\]]*))?\]([\s\S]*?)\[\/url\]/gi, (_, target, label) => {
    const url = (target ?? label).trim();
    return LINKABLE.test(url) ? link(url, label.replace(BBCODE_TAGS, "")) : label;
  });
  s = s.replace(BBCODE_TAGS, "");
  s = s.replace(/(^|[\s(])((?:https?|ts3server):\/\/[^\s<]+)/gi, (_, before, raw) => {
    // Punctuation at the end belongs to the sentence, not the link.
    const url = raw.replace(/[.,:!?)]+$/, "");
    return `${before}${link(url, url)}${raw.slice(url.length)}`;
  });
  return s;
}

/** Reads a `ts3server://host?port=…&channel=…` link. Returns `null` for anything else. */
export function parseServerLink(url) {
  const m = /^ts3server:\/\/([^/?#]+)\/?(?:\?([^#]*))?/i.exec(String(url).trim());
  if (!m) return null;
  const params = new URLSearchParams(m[2] ?? "");
  let address;
  try {
    address = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const port = params.get("port");
  if (port && /^\d+$/.test(port) && !/:\d+$/.test(address)) address += `:${port}`;
  return {
    address,
    nickname: params.get("nickname") || null,
    password: params.get("password") ?? "",
    channel: params.get("channel") || null,
    channelPassword: params.get("channelpassword") || null,
  };
}

/** The other way round: a link others can click to land in the same channel. */
export function serverLink(address, channelPath) {
  const m = /^(.*?)(?::(\d+))?$/.exec(String(address).trim());
  const params = new URLSearchParams();
  if (m[2] && m[2] !== "9987") params.set("port", m[2]);
  if (channelPath) params.set("channel", channelPath);
  const query = params.toString().replace(/\+/g, "%20");
  return `ts3server://${m[1]}${query ? `?${query}` : ""}`;
}

const ERROR_HINTS = [
  [/timeout|not acked/i, "Der Server antwortet nicht. Stimmt die Adresse?"],
  [/resolve|dns/i, "Die Adresse konnte nicht gefunden werden."],
  [/password/i, "Das Passwort stimmt nicht."],
  [/\bbann?ed\b|\bban\b/i, "Du bist auf diesem Server gesperrt."],
  [/too.?many.?clones/i, "Du bist mit dieser Identität dort schon verbunden – in TeamSpeak oder einem zweiten Nachhall-Fenster. Trenne dich dort zuerst."],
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
  Space: "Leertaste", CapsLock: "Feststell", Pause: "Pause", ScrollLock: "Rollen", PrintScreen: "Druck",
  Insert: "Einfg", Delete: "Entf", Home: "Pos1", End: "Ende", PageUp: "Bild ↑", PageDown: "Bild ↓", Tab: "Tab",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc", Enter: "Enter",
  Backspace: "Rück", ContextMenu: "Menü", NumLock: "Num",
  ShiftLeft: "Umschalt", ShiftRight: "Umschalt rechts", ControlLeft: "Strg", ControlRight: "Strg rechts",
  AltLeft: "Alt", AltRight: "Alt Gr", MetaLeft: "Win", MetaRight: "Win rechts",
  NumpadAdd: "Num +", NumpadSubtract: "Num −", NumpadMultiply: "Num ×", NumpadDivide: "Num ÷",
  NumpadDecimal: "Num ,", NumpadEnter: "Num Enter",
  Mouse3: "Mausrad-Klick", Mouse4: "Maus 4 (Zurück)", Mouse5: "Maus 5 (Vor)",
};

/** What the keys print on a German keyboard, used until the real layout is known. */
let layout = new Map(Object.entries({
  Backquote: "^", Minus: "ß", Equal: "´", BracketLeft: "Ü", BracketRight: "+", Backslash: "#",
  Semicolon: "Ö", Quote: "Ä", Comma: ",", Period: ".", Slash: "-", IntlBackslash: "<", KeyY: "Z", KeyZ: "Y",
}));

/** Takes the keyboard layout from `navigator.keyboard.getLayoutMap()`. */
export function setKeyboardLayout(map) {
  if (map?.size) layout = new Map([...map].map(([code, key]) => [code, key.toUpperCase()]));
}

const MOD_NAMES = { Ctrl: "Strg", Shift: "Umschalt", Alt: "Alt", Meta: "Win" };
const PRINTABLE = /^(Key|Digit)|^(Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash)$/;

function keyName(code) {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (/^Numpad\d$/.test(code)) return `Num ${code.slice(6)}`;
  if (PRINTABLE.test(code) && layout.has(code)) return layout.get(code);
  if (/^VK\d+$/.test(code)) return `Taste ${code.slice(2)}`;
  return code.replace(/^Key/, "").replace(/^Digit/, "");
}

/** A readable label for a binding: `Ctrl+Shift+KeyM` → „Strg + Umschalt + M“. */
export function keyLabel(binding) {
  if (!binding) return "Keine";
  const parts = binding.split("+");
  const key = parts.pop();
  return [...parts.map((m) => MOD_NAMES[m] ?? m), keyName(key)].join(" + ");
}

export const isModifierCode = (code) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code);

/** The binding a key press inside the window stands for, in the backend's format. */
export function bindingFromEvent(e) {
  // Alt Gr reports Ctrl and Alt at once; the key itself is enough.
  if (e.code === "AltRight") return "AltRight";
  const mods = [];
  if (e.ctrlKey && !/^Control/.test(e.code)) mods.push("Ctrl");
  if (e.shiftKey && !/^Shift/.test(e.code)) mods.push("Shift");
  if (e.altKey && !/^Alt/.test(e.code)) mods.push("Alt");
  if (e.metaKey && !/^Meta/.test(e.code)) mods.push("Meta");
  return [...mods, e.code].join("+");
}

/**
 * Whether a binding matches a key press, the way the backend matches:
 * extra modifiers held down do not stop a match.
 */
export function bindingMatches(binding, e) {
  if (!binding) return false;
  const parts = binding.split("+");
  const key = parts.pop();
  if (key !== e.code) return false;
  const held = { Ctrl: e.ctrlKey, Shift: e.shiftKey, Alt: e.altKey, Meta: e.metaKey };
  return parts.every((m) => held[m]);
}

export function clockTime(date = new Date()) {
  return date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}
