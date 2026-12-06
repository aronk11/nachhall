// The in-game overlay. It knows nothing by itself: the main window tells it
// what to show ("overlay-state") and what just happened ("overlay-note"), and
// this page only draws that.

import { accentOf, normalizeAppearance } from "./theme.js";
import { esc } from "./util.js";

/** More people than this do not fit; the rest is summed up in one line. */
const MAX_ROWS = 12;
/** In "only who is talking", a name stays this long after the last word. */
const LINGER_MS = 1200;
const NOTE_MS = 6000;
const MAX_NOTES = 4;

const NOTE_ICONS = { join: "enter", leave: "leave", poke: "bell", message: "message" };

const $ = (id) => document.getElementById(id);
const icon = (name, cls = "") => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;

let model = null;
/** Who was talking at the last update, and when the others fell silent. */
const wasTalking = new Set();
const stopped = new Map();
let lingerTimer = 0;

function applyLook({ config, appearance }) {
  const root = document.documentElement;
  const ap = normalizeAppearance(appearance);
  root.dataset.anchor = config.anchor;
  root.dataset.font = ap.font;
  root.dataset.radius = ap.radius;
  root.dataset.motion = ap.motion ? "on" : "off";
  const accent = accentOf(ap);
  root.dataset.accent = accent.mono ? "mono" : "color";
  if (!accent.mono) {
    root.style.setProperty("--acc-h", String(accent.h));
    root.style.setProperty("--acc-c", String(accent.c));
    // The plates are always dark, so a dark accent is lifted until it shows.
    root.style.setProperty("--acc-l", String(Math.max(accent.l, 0.72)));
  }
  root.style.setProperty("--alpha", String(config.opacity));
  root.style.zoom = config.scale === 1 ? "" : String(config.scale);
}

/** The people to list right now, and when to look again because someone's time is up. */
function visibleMembers(members, show, now) {
  const present = new Set(members.map((m) => m.id));
  for (const id of [...wasTalking]) if (!present.has(id)) wasTalking.delete(id);
  for (const id of [...stopped.keys()]) if (!present.has(id)) stopped.delete(id);
  for (const m of members) {
    if (m.talking) {
      wasTalking.add(m.id);
      stopped.delete(m.id);
    } else if (wasTalking.delete(m.id)) {
      stopped.set(m.id, now);
    }
  }
  if (show !== "talking") return { rows: members, again: Infinity };

  let again = Infinity;
  const rows = members.filter((m) => {
    if (m.talking) return true;
    const at = stopped.get(m.id);
    if (at === undefined) return false;
    const left = LINGER_MS - (now - at);
    if (left <= 0) {
      stopped.delete(m.id);
      return false;
    }
    again = Math.min(again, left);
    return true;
  });
  return { rows, again };
}

function headline({ config, status, channel, micMuted, soundMuted }) {
  if (status === "reconnecting") return ["warn", `<span>Verbindung unterbrochen …</span>`];
  if (config.show !== "talking") return ["", channel ? `${icon("mark")}<span>${esc(channel)}</span>` : ""];
  // Without your own row, being muted still has to be visible somewhere.
  if (soundMuted) return ["warn", `${icon("sound-off")}<span>Ton aus</span>`];
  if (micMuted) return ["warn", `${icon("mic-off")}<span>Mikrofon aus</span>`];
  return ["", ""];
}

function render() {
  const root = $("overlay");
  clearTimeout(lingerTimer);
  if (!model) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  applyLook(model);

  const [headClass, headHtml] = headline(model);
  const head = $("head");
  head.className = `head ${headClass}`;
  if (head.dataset.html !== headHtml) {
    head.dataset.html = headHtml;
    head.innerHTML = headHtml;
  }

  const members = model.status === "reconnecting" ? [] : model.members;
  const { rows, again } = visibleMembers(members, model.config.show, performance.now());
  if (again < Infinity) lingerTimer = setTimeout(render, again + 20);

  // Too many for the column: you and whoever is talking go first.
  let shown = rows;
  if (rows.length > MAX_ROWS) {
    const first = rows.filter((m) => m.own || m.talking);
    const keep = new Set([...first, ...rows].slice(0, MAX_ROWS).map((m) => m.id));
    shown = rows.filter((m) => keep.has(m.id));
  }
  const more = rows.length - shown.length;

  // Reconcile, so lamps and rings do not restart whenever anything changes.
  const box = $("people");
  const existing = new Map([...box.querySelectorAll(".row[data-id]")].map((el) => [el.dataset.id, el]));
  let previous = null;
  for (const m of shown) {
    const classes = ["plate", "row"];
    if (m.own) classes.push("own");
    if (m.away) classes.push("away");
    if (m.deaf) classes.push("deaf");
    const icons = (m.deaf ? icon("sound-off", "off") : m.muted ? icon("mic-off", "off") : "") + (m.away ? icon("moon", "calm") : "");
    const signature = [m.name, classes.join(" "), icons].join("\u0001");

    const key = String(m.id);
    let el = existing.get(key);
    existing.delete(key);
    if (!el) {
      el = document.createElement("div");
      el.dataset.id = key;
    }
    if (el.dataset.signature !== signature) {
      el.dataset.signature = signature;
      el.className = classes.join(" ");
      el.innerHTML = `<i class="lamp"></i><span class="name">${esc(m.name)}</span>${icons}`;
    }
    el.classList.toggle("talking", Boolean(m.talking));
    const anchor = previous ? previous.nextElementSibling : box.firstElementChild;
    if (anchor !== el) box.insertBefore(el, anchor);
    previous = el;
  }
  for (const el of existing.values()) el.remove();

  let rest = box.querySelector(".more");
  if (more > 0) {
    if (!rest) {
      rest = document.createElement("div");
      rest.className = "plate row more";
    }
    rest.textContent = more === 1 ? "und 1 weitere Person" : `und ${more} weitere`;
    box.append(rest);
  } else {
    rest?.remove();
  }
}

/** A short line that fades by itself: someone came, left, poked or wrote. */
function note({ kind, name, text }) {
  const box = $("notes");
  const el = document.createElement("div");
  el.className = `plate note ${kind}`;
  el.innerHTML = `${icon(NOTE_ICONS[kind] ?? "bell")}<span>${name ? `<b>${esc(name)}</b> ` : ""}${esc(text)}</span>`;
  box.append(el);
  while (box.children.length > MAX_NOTES) box.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 320);
  }, NOTE_MS);
}

/** In a plain browser (`overlay.html?anchor=tr&show=talking`): sample data over a busy backdrop. */
function demo() {
  const query = new URLSearchParams(location.search);
  document.body.style.background = "linear-gradient(135deg, #7fa7c9, #d9c79a 45%, #3f6b4a 70%, #1c2a3a)";
  const names = ["Aron", "Mara", "Jonas Weber", "pixelkatze", "Tomasz", "Lea"];
  model = {
    config: {
      anchor: query.get("anchor") ?? "tl",
      show: query.get("show") ?? "all",
      opacity: Number(query.get("opacity") ?? 0.88),
      scale: Number(query.get("scale") ?? 1),
    },
    appearance: { accent: query.get("accent") ?? "bernstein", font: query.get("font") ?? "nachhall", radius: query.get("radius") ?? "soft" },
    status: "connected",
    channel: "Feierabend",
    micMuted: false,
    soundMuted: false,
    members: names.map((name, i) => ({ id: i + 1, name, own: i === 0, talking: i === 1, muted: i === 3, deaf: i === 4, away: i === 5 })),
  };
  render();
  let tick = 0;
  setInterval(() => {
    tick += 1;
    model.members[1].talking = tick % 3 !== 0;
    model.members[2].talking = tick % 4 === 1;
    model.members[0].talking = tick % 5 === 2;
    render();
    if (tick % 6 === 1) note({ kind: "join", name: "Lea", text: "ist dazugekommen" });
    if (tick % 6 === 3) note({ kind: "message", name: "Mara:", text: "Kommt ihr gleich noch in die Runde? Wir warten im anderen Channel." });
    if (tick % 6 === 5) note({ kind: "poke", name: "Jonas Weber", text: "stupst dich an: Essen ist fertig" });
  }, 1400);
}

const tauri = window.__TAURI__;
if (tauri) {
  await tauri.event.listen("overlay-state", (e) => {
    model = e.payload;
    render();
  });
  await tauri.event.listen("overlay-note", (e) => note(e.payload));
  // Only now can the main window's first update arrive.
  await tauri.event.emitTo("main", "overlay-ready");
} else {
  demo();
}
