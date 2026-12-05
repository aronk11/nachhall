import { createMock } from "./mock.js";
import { clockTime, esc, hue, humanizeError, initials, isReservedKey, keyLabel, renderText } from "./util.js";

// ── Backend ────────────────────────────────────────────────

const tauri = window.__TAURI__;
const backend = tauri
  ? {
      isMock: false,
      invoke: tauri.core.invoke,
      listen: (cb) => tauri.event.listen("engine", (e) => cb(e.payload)),
      listenUpdate: (cb) => tauri.event.listen("update", (e) => cb(e.payload)),
      window: tauri.window.getCurrentWindow(),
    }
  : createMock();

/** Calls the backend; failures become a toast instead of an unhandled rejection. */
async function call(name, args) {
  try {
    return await backend.invoke(name, args);
  } catch (error) {
    toast(humanizeError(error).text, "error");
    return undefined;
  }
}

// ── State ──────────────────────────────────────────────────

const state = {
  platform: { os: "browser", customFrame: true, version: "" },
  config: null,
  session: 0,
  status: "disconnected",
  /** Set when the user chose to leave, so the disconnect is not shown as an error. */
  leaving: false,
  connectError: null,
  form: { address: "", nickname: "", password: "", save: false },
  snap: null,
  talking: new Set(),
  micMuted: false,
  soundMuted: false,
  filter: "",
  convs: new Map(),
  activeConv: "channel",
  update: { state: "idle" },
  /** The user asked for a check, so "up to date" and failures are worth showing. */
  updateAsked: false,
  updateLater: false,
};

const $ = (id) => document.getElementById(id);
const icon = (name, cls = "") => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
const avatar = (name) => `<span class="avatar" style="--h:${hue(name)}">${esc(initials(name))}</span>`;

const me = () => state.snap?.clients.find((c) => c.id === state.snap.ownClientId);
const clientById = (id) => state.snap?.clients.find((c) => c.id === id);
const channelById = (id) => state.snap?.channels.find((c) => c.id === id);

// ── Toasts ─────────────────────────────────────────────────

let lastToast = { text: "", at: 0 };

function toast(text, kind = "info") {
  const now = Date.now();
  if (text === lastToast.text && now - lastToast.at < 2500) return;
  lastToast = { text, at: now };
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = `${icon(kind === "error" ? "x" : "bell")}<span>${esc(text)}</span>`;
  $("toasts").append(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 220);
  }, kind === "error" ? 7000 : 4500);
}

// ── Updates ────────────────────────────────────────────────

function versionLine() {
  const { version } = state.platform;
  if (!version) return "";
  const u = state.update;
  let note = `<button type="button" class="linkish" data-action="update-check">Nach Updates suchen</button>`;
  if (u.state === "checking") note = `<span>Suche nach Updates …</span>`;
  else if (u.state === "downloading") note = `<span>Lade ${esc(u.version)} …</span>`;
  else if (u.state === "ready") note = `<button type="button" class="linkish" data-action="update-install">${esc(u.version)} installieren</button>`;
  else if (state.updateAsked && u.state === "upToDate") note = `<span>Du hast die neueste Version.</span>`;
  else if (state.updateAsked && u.state === "failed") note = `<span title="${esc(u.message)}">Update-Suche fehlgeschlagen</span> · ${note}`;
  return `<div class="version">Nachhall ${esc(version)} · ${note}</div>`;
}

function renderUpdate() {
  const root = $("update-root");
  const u = state.update;
  if (u.state !== "ready" || state.updateLater) {
    root.innerHTML = "";
  } else {
    const connected = state.status === "connected" || state.status === "connecting";
    const notes = (u.notes ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4);
    root.innerHTML = `
      <div class="update-card" role="status">
        <div class="update-head">${icon("mark")}<b>Nachhall ${esc(u.version)} ist bereit</b></div>
        ${notes.length ? `<ul>${notes.map((l) => `<li>${esc(l.replace(/^[-*]\s*/, ""))}</li>`).join("")}</ul>` : ""}
        <p>${connected ? "Beim Neustart wird die Verbindung kurz getrennt." : "Sonst wird das Update beim Schließen installiert."}</p>
        <div class="update-actions">
          <button type="button" class="btn small" data-action="update-later">Später</button>
          <button type="button" class="btn small primary" data-action="update-install">Jetzt neu starten</button>
        </div>
      </div>`;
  }
  const line = document.querySelector(".connect-foot .version");
  if (line) line.outerHTML = versionLine();
}

function onUpdate(status) {
  state.update = status;
  renderUpdate();
}

async function installUpdate() {
  state.updateLater = true;
  renderUpdate();
  toast("Update wird installiert, Nachhall startet gleich neu.");
  await call("install_update");
}

// ── Connect screen ─────────────────────────────────────────

function renderConnect() {
  const { form, config, status, connectError } = state;
  const busy = status === "connecting";
  const bookmarks = config?.bookmarks ?? [];
  $("connect-view").innerHTML = `
    <form class="connect-form" id="connect-form" novalidate>
      <h1>Rein in den <em>Channel</em>.</h1>
      <p class="lede">Verbinde dich mit einem TeamSpeak-Server. Deine Freunde müssen dafür nichts umstellen.</p>
      ${connectError ? `<div class="form-error" role="alert">${esc(connectError.text)}${connectError.raw ? `<small>${esc(connectError.raw)}</small>` : ""}</div>` : ""}
      <label class="field"><span>Serveradresse</span>
        <input class="input" name="address" value="${esc(form.address)}" placeholder="ts.example.org" autocomplete="off" spellcheck="false" autocapitalize="off" ${busy ? "disabled" : ""}>
      </label>
      <label class="field"><span>Nickname</span>
        <input class="input" name="nickname" value="${esc(form.nickname)}" maxlength="30" autocomplete="off" spellcheck="false" ${busy ? "disabled" : ""}>
      </label>
      <label class="field"><span>Serverpasswort <i>(falls nötig)</i></span>
        <input class="input" name="password" type="password" value="${esc(form.password)}" autocomplete="off" ${busy ? "disabled" : ""}>
      </label>
      <label class="check"><input type="checkbox" name="save" ${form.save ? "checked" : ""} ${busy ? "disabled" : ""}> Als Lesezeichen merken</label>
      ${busy
        ? `<button type="button" class="btn block" data-action="cancel-connect"><span class="spinner"></span> Verbinde … Abbrechen</button>`
        : `<button type="submit" class="btn primary block">Verbinden</button>`}
      <div class="connect-foot">
        <button type="button" class="btn small" data-action="settings">${icon("sliders")} Audio einrichten</button>
        ${versionLine()}
      </div>
    </form>
    <section class="bookmarks">
      <div class="rings" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <h2>Lesezeichen</h2>
      ${bookmarks.length
        ? `<div class="bm-grid">${bookmarks.map((b) => `
            <div class="bm" role="button" tabindex="0" data-action="bookmark" data-id="${esc(b.id)}">
              ${avatar(b.name)}
              <b>${esc(b.name)}</b>
              <span>${esc(b.address)}</span>
              <button class="bm-del" data-action="bookmark-del" data-id="${esc(b.id)}" aria-label="Lesezeichen ${esc(b.name)} löschen">${icon("x")}</button>
            </div>`).join("")}</div>`
        : `<div class="empty"><b>Noch keine Lesezeichen</b>Setz beim Verbinden den Haken bei „Als Lesezeichen merken“, dann steht der Server beim nächsten Mal hier.</div>`}
    </section>`;
}

function readForm() {
  const el = $("connect-form");
  if (!el) return;
  state.form = {
    address: el.address.value,
    nickname: el.nickname.value,
    password: el.password.value,
    save: el.save.checked,
  };
}

async function connect({ address, nickname, password = "", channel = null, save = false }) {
  address = address.trim();
  nickname = nickname.trim();
  state.connectError = null;
  state.leaving = false;
  state.status = "connecting";
  renderConnect();

  let session;
  try {
    session = await backend.invoke("connect", {
      config: { address, nickname, serverPassword: password || null, channel, channelPassword: null },
    });
  } catch (error) {
    state.status = "disconnected";
    state.connectError = humanizeError(error);
    renderConnect();
    return;
  }
  state.session = Math.max(state.session, session);

  // Remember the nickname, and the server if asked to.
  const config = structuredClone(state.config);
  config.nickname = nickname;
  if (save && !config.bookmarks.some((b) => b.address === address)) {
    config.bookmarks.push({ id: crypto.randomUUID(), name: address.replace(/:\d+$/, ""), address, nickname, channel });
  }
  state.form.save = false;
  await saveConfig(config);
}

async function disconnect() {
  state.leaving = true;
  await call("disconnect");
  // The engine confirms with a status event; do not wait for it to update the UI.
  showConnect();
}

function showConnect() {
  state.status = "disconnected";
  state.snap = null;
  state.talking.clear();
  closeMenu();
  $("app").dataset.view = "connect";
  $("session-view").hidden = true;
  $("connect-view").hidden = false;
  $("ping").hidden = true;
  $("tb-server").textContent = "";
  renderConnect();
}

function showSession() {
  state.convs = new Map([
    ["channel", { id: "channel", title: "Channel", items: [], unread: 0 }],
    ["server", { id: "server", title: "Server", items: [], unread: 0 }],
  ]);
  state.activeConv = "channel";
  state.filter = "";
  $("filter").value = "";
  $("app").dataset.view = "session";
  $("connect-view").hidden = true;
  $("session-view").hidden = false;
  $("tree").innerHTML = "";
  $("tiles").innerHTML = "";
  $("stage-head").innerHTML = "";
  renderChat();
  renderSelf();
}

// ── Engine events ──────────────────────────────────────────

function onEngine({ session, event }) {
  // Events of a connection that has since been replaced are stale.
  if (session < state.session) return;
  state.session = session;

  switch (event.type) {
    case "status": return onStatus(event);
    case "snapshot": return onSnapshot(event);
    case "talking": return onTalking(event);
    case "mic": return onMic(event);
    case "chat": return onChat(event);
    case "activity": return onActivity(event);
    case "stats": return onStats(event);
    case "error": return toast(humanizeError(event.message).text, "error");
  }
}

function onStatus({ state: next, detail }) {
  const previous = state.status;
  state.status = next;
  const banner = $("banner");

  if (next === "connected") {
    banner.hidden = true;
    if ($("app").dataset.view !== "session") showSession();
  } else if (next === "reconnecting") {
    banner.hidden = false;
    banner.innerHTML = `<span class="spinner"></span> Verbindung unterbrochen. Nachhall verbindet neu …`;
    state.talking.clear();
    document.querySelectorAll(".talking").forEach((el) => el.classList.remove("talking"));
  } else if (next === "disconnected") {
    if (!state.leaving) {
      state.connectError = previous === "connecting"
        ? humanizeError(detail, "Die Verbindung konnte nicht aufgebaut werden.")
        : humanizeError(detail, "Die Verbindung wurde getrennt.");
      // A clean end without a reason while connected is the server closing on us.
      if (!detail && previous !== "connecting") state.connectError = { text: "Die Verbindung wurde vom Server beendet.", raw: "" };
    }
    state.leaving = false;
    showConnect();
  } else if (next === "connecting" && $("app").dataset.view === "connect") {
    renderConnect();
  }
}

function onSnapshot(snap) {
  state.snap = snap;
  const own = me();
  if (own) {
    state.micMuted = own.inputMuted;
    state.soundMuted = own.outputMuted;
  }
  const alive = new Set(snap.clients.map((c) => c.id));
  for (const id of state.talking) if (!alive.has(id)) state.talking.delete(id);

  $("server-name").textContent = snap.server.name;
  const people = snap.clients.filter((c) => !c.isQuery).length;
  $("server-meta").textContent = `${people} von ${snap.server.maxClients} online`;
  $("tb-server").innerHTML = `<b>${esc(snap.server.name)}</b>`;
  document.title = `${snap.server.name} – Nachhall`;

  renderTree();
  renderStage();
  renderSelf();
  renderChatTabs();
}

function onTalking({ clientId, talking }) {
  if (talking) state.talking.add(clientId);
  else state.talking.delete(clientId);
  document.querySelectorAll(`[data-client="${clientId}"]`).forEach((el) => el.classList.toggle("talking", talking));
  if (clientId === state.snap?.ownClientId) $("self").classList.toggle("talking", talking);
}

function onMic({ level, transmitting }) {
  // A little headroom on the display; raw peaks rarely exceed 0.7 in speech.
  const shown = Math.min(1, Math.sqrt(level));
  document.querySelectorAll(".meter").forEach((el) => {
    el.style.setProperty("--level", shown.toFixed(3));
    el.classList.toggle("live", transmitting);
  });
}

function onStats({ pingMs, packetLoss }) {
  const el = $("ping");
  el.hidden = false;
  el.textContent = `${Math.round(pingMs)} ms`;
  el.title = `Paketverlust: ${(packetLoss * 100).toFixed(1)} %`;
  el.className = `ping${pingMs > 150 || packetLoss > 0.05 ? " bad" : pingMs > 70 || packetLoss > 0.01 ? " warn" : ""}`;
}

// ── Channel tree ───────────────────────────────────────────

function clientBadges(c) {
  const out = [];
  if (c.isRecording) out.push(icon("rec", "rec"));
  if (c.away !== null) out.push(icon("moon"));
  if (c.outputMuted || !c.outputHardware) out.push(icon("sound-off", "off"));
  else if (c.inputMuted || !c.inputHardware) out.push(icon("mic-off", "off"));
  if (c.volume === 0) out.push(icon("x"));
  return out.join("");
}

function renderTree() {
  const { snap } = state;
  if (!snap) return;
  const needle = state.filter.trim().toLowerCase();
  const byChannel = new Map();
  for (const c of snap.clients) {
    if (c.isQuery) continue;
    if (!byChannel.has(c.channel)) byChannel.set(c.channel, []);
    byChannel.get(c.channel).push(c);
  }

  const html = [];
  for (const ch of snap.channels) {
    const members = byChannel.get(ch.id) ?? [];
    if (ch.spacer) {
      if (needle) continue;
      const s = ch.spacer;
      if (!s.text) html.push(`<div class="spacer blank"></div>`);
      else if (s.line) html.push(`<div class="spacer line"></div>`);
      else html.push(`<div class="spacer ${s.align === "repeat" ? "left" : s.align}">${esc(s.text)}</div>`);
      continue;
    }
    const channelHit = !needle || ch.name.toLowerCase().includes(needle);
    const shown = needle && !channelHit ? members.filter((c) => c.name.toLowerCase().includes(needle)) : members;
    if (!channelHit && shown.length === 0) continue;

    const current = ch.id === snap.ownChannelId;
    const full = ch.maxClients !== null && members.length >= ch.maxClients;
    const count = ch.maxClients !== null ? `${members.length}/${ch.maxClients}` : members.length || "";
    html.push(`
      <button class="ch${current ? " current" : ""}" style="--depth:${needle ? 0 : ch.depth}" data-action="channel" data-id="${ch.id}"
        title="${esc(ch.topic ?? ch.name)}" ${current ? 'aria-current="true"' : ""}>
        ${icon(ch.hasPassword ? "lock" : "channel")}
        <span class="name">${esc(ch.name)}</span>
        <span class="count">${count}</span>
        ${full ? "" : `<span class="join">Beitreten</span>`}
      </button>`);
    for (const c of shown) {
      const classes = ["cl"];
      if (c.id === snap.ownClientId) classes.push("me");
      if (c.away !== null) classes.push("away");
      if (c.outputMuted) classes.push("deaf");
      if (state.talking.has(c.id)) classes.push("talking");
      html.push(`
        <button class="${classes.join(" ")}" style="--depth:${needle ? 0 : ch.depth}" data-action="client" data-client="${c.id}">
          ${avatar(c.name)}
          <span class="name">${esc(c.name)}</span>
          <span class="badges">${clientBadges(c)}</span>
        </button>`);
    }
  }
  $("tree").innerHTML = html.join("") || `<div class="empty" style="padding:14px 10px">Nichts gefunden.</div>`;
}

// ── Stage: the people in your channel ──────────────────────

function tileSub(c, own) {
  if (c.volume === 0) return ["Für dich stumm", "off", ""];
  if (c.away !== null) return [c.away || "Abwesend", "", icon("moon")];
  if (c.outputMuted || !c.outputHardware) return ["Ton aus", "off", icon("sound-off")];
  if (c.inputMuted || !c.inputHardware) return ["Mikrofon aus", "off", icon("mic-off")];
  if (c.isRecording) return ["Nimmt auf", "off", icon("rec")];
  if (own) return ["Du", "", ""];
  return [c.serverGroups[0] ?? "", "", ""];
}

function renderStage() {
  const { snap } = state;
  if (!snap) return;
  const channel = channelById(snap.ownChannelId);
  const members = snap.clients.filter((c) => c.channel === snap.ownChannelId && !c.isQuery);
  // You first, then everyone else in server order.
  members.sort((a, b) => (b.id === snap.ownClientId) - (a.id === snap.ownClientId));

  const path = [];
  for (let c = channel && channelById(channel.parent); c; c = channelById(c.parent)) path.unshift(c.name);
  $("stage-head").innerHTML = channel ? `
    <div class="eyebrow">${esc(path.length ? path.join(" / ") : "Dein Channel")}</div>
    <h2>${esc(channel.name)} ${channel.hasPassword ? icon("lock") : ""}</h2>
    ${channel.topic ? `<p>${esc(channel.topic)}</p>` : ""}` : "";

  // Reconcile instead of re-rendering, so tiles do not flicker or replay
  // their entrance animation whenever anything on the server changes.
  const tiles = $("tiles");
  const existing = new Map([...tiles.querySelectorAll(".tile")].map((el) => [Number(el.dataset.client), el]));
  tiles.querySelector(".stage-empty")?.remove();

  let previous = null;
  for (const c of members) {
    const own = c.id === snap.ownClientId;
    const [text, subClass, subIcon] = tileSub(c, own);
    const classes = ["tile"];
    if (c.away !== null) classes.push("away");
    if (c.outputMuted) classes.push("deaf");
    if (c.volume === 0) classes.push("quiet");
    const signature = [c.name, classes.join(" "), text, subClass, subIcon].join("\u0001");

    let el = existing.get(c.id);
    existing.delete(c.id);
    if (!el) {
      el = document.createElement("button");
      el.dataset.action = "client";
      el.dataset.client = c.id;
    }
    if (el.dataset.signature !== signature) {
      el.dataset.signature = signature;
      el.className = classes.join(" ");
      el.innerHTML = `${avatar(c.name)}<span class="name">${esc(c.name)}</span><span class="sub ${subClass}">${subIcon}${esc(text)}</span>`;
    }
    el.classList.toggle("talking", state.talking.has(c.id));
    const anchor = previous ? previous.nextElementSibling : tiles.firstElementChild;
    if (anchor !== el) tiles.insertBefore(el, anchor);
    previous = el;
  }
  for (const el of existing.values()) el.remove();

  if (members.length <= 1) {
    tiles.insertAdjacentHTML("beforeend", `<div class="stage-empty"><b>Gerade ist niemand sonst hier.</b>Sobald jemand dazukommt, siehst du ihn an dieser Stelle.</div>`);
  }
}

// ── Self panel ─────────────────────────────────────────────

function selfStatus() {
  const own = me();
  const audio = state.config.audio;
  if (own?.away != null) return "Abwesend";
  if (state.soundMuted) return "Ton aus";
  if (state.micMuted) return "Mikrofon aus";
  if (audio.mode === "pushToTalk") return audio.pttKey ? `Push-to-Talk <kbd>${esc(keyLabel(audio.pttKey))}</kbd>` : "Push-to-Talk – keine Taste gewählt";
  if (audio.mode === "continuous") return "Sendet dauerhaft";
  return "Sprachaktivierung";
}

function renderSelf() {
  const own = me();
  const name = own?.name ?? state.config.nickname;
  const audio = state.config.audio;
  const away = own?.away != null;
  const el = $("self");
  el.classList.toggle("talking", state.talking.has(state.snap?.ownClientId));
  el.innerHTML = `
    <div class="self-row">
      ${avatar(name)}
      <button class="self-id" data-action="rename" title="Nickname ändern">
        <b>${esc(name)}</b><span>${selfStatus()}</span>
      </button>
    </div>
    <div class="meter" style="--threshold:${audio.mode === "voiceActivity" ? Math.sqrt(audio.vadThreshold).toFixed(3) : 0}">
      <i></i>${audio.mode === "voiceActivity" ? "<u></u>" : ""}
    </div>
    <div class="self-actions">
      <button class="icon-btn${state.micMuted ? " on" : ""}" data-action="toggle-mic" aria-pressed="${state.micMuted}" title="Mikrofon ${state.micMuted ? "einschalten" : "stummschalten"}">${icon(state.micMuted ? "mic-off" : "mic")}</button>
      <button class="icon-btn${state.soundMuted ? " on" : ""}" data-action="toggle-sound" aria-pressed="${state.soundMuted}" title="Ton ${state.soundMuted ? "einschalten" : "ausschalten"}">${icon(state.soundMuted ? "sound-off" : "sound")}</button>
      <button class="icon-btn${away ? " on calm" : ""}" data-action="toggle-away" aria-pressed="${away}" title="${away ? "Wieder da" : "Als abwesend markieren"}">${icon("moon")}</button>
      <button class="icon-btn" data-action="settings" title="Einstellungen">${icon("sliders")}</button>
      <button class="icon-btn leave" data-action="disconnect" title="Verbindung trennen">${icon("power")}</button>
    </div>`;
}

async function toggleMic() {
  state.micMuted = !state.micMuted;
  renderSelf();
  await call("set_mic_muted", { muted: state.micMuted });
}

async function toggleSound() {
  state.soundMuted = !state.soundMuted;
  renderSelf();
  await call("set_sound_muted", { muted: state.soundMuted });
}

// ── Chat ───────────────────────────────────────────────────

function conversation(id, title) {
  if (!state.convs.has(id)) state.convs.set(id, { id, title, items: [], unread: 0 });
  return state.convs.get(id);
}

function pushItem(conv, item) {
  conv.items.push({ ...item, at: new Date() });
  if (conv.items.length > 500) conv.items.splice(0, conv.items.length - 500);
  if (conv.id === state.activeConv) renderMessages();
  else if (item.kind === "msg") {
    conv.unread += 1;
    renderChatTabs();
  }
}

function onChat(msg) {
  let conv;
  if (msg.target.kind === "client") {
    const other = clientById(msg.target.clientId);
    conv = conversation(`client:${msg.target.clientId}`, other?.name ?? msg.fromName);
    conv.clientId = msg.target.clientId;
  } else {
    conv = conversation(msg.target.kind);
  }
  pushItem(conv, { kind: "msg", fromId: msg.fromId, name: msg.fromName, own: msg.own, text: msg.text });
  if (!msg.own && msg.target.kind === "client" && conv.id !== state.activeConv) {
    toast(`${msg.fromName}: ${msg.text.slice(0, 120)}`);
  }
}

function onActivity({ kind, name, detail }) {
  const b = `<b>${esc(name)}</b>`;
  switch (kind) {
    case "joinedChannel": return pushItem(conversation("channel"), { kind: "sys", html: `${b} ist dazugekommen` });
    case "leftChannel": return pushItem(conversation("channel"), { kind: "sys", html: `${b} ist gegangen` });
    case "connected": return pushItem(conversation("server"), { kind: "sys", html: `${b} ist online${detail ? ` in ${esc(detail)}` : ""}` });
    case "disconnected": return pushItem(conversation("server"), { kind: "sys", html: `${b} ist offline` });
    case "poke":
      toast(`${name} stupst dich an${detail ? `: ${detail}` : "."}`);
      return pushItem(conversation("server"), { kind: "sys", html: `${b} stupst dich an${detail ? `: ${esc(detail)}` : ""}` });
  }
}

function renderChatTabs() {
  const tabs = [...state.convs.values()].map((conv) => {
    const title = conv.id === "channel" ? (channelById(state.snap?.ownChannelId)?.name ?? "Channel") : conv.title;
    const closable = conv.id.startsWith("client:");
    return `
      <button class="tab${conv.id === state.activeConv ? " active" : ""}" role="tab" aria-selected="${conv.id === state.activeConv}" data-action="tab" data-id="${esc(conv.id)}">
        <span>${esc(title)}</span>
        ${conv.unread ? `<i class="dot">${conv.unread > 99 ? "99+" : conv.unread}</i>` : ""}
        ${closable ? `<i class="close" data-action="tab-close" data-id="${esc(conv.id)}" aria-label="Schließen">${icon("x")}</i>` : ""}
      </button>`;
  });
  $("chat-tabs").innerHTML = tabs.join("");
}

function renderMessages() {
  const conv = state.convs.get(state.activeConv);
  const box = $("messages");
  if (!conv || conv.items.length === 0) {
    box.innerHTML = `<div class="chat-empty">Noch nichts geschrieben.</div>`;
    return;
  }
  const html = [];
  let previous = null;
  for (const item of conv.items) {
    if (item.kind === "sys") {
      html.push(`<div class="sys">${item.html}</div>`);
      previous = null;
      continue;
    }
    // Consecutive messages of one person within three minutes share a header.
    const grouped = previous && previous.fromId === item.fromId && item.at - previous.at < 180_000;
    html.push(grouped
      ? `<div class="msg${item.own ? " own" : ""}"><div class="body">${renderText(item.text)}</div></div>`
      : `<div class="msg first${item.own ? " own" : ""}">${avatar(item.name)}<div class="head"><b>${esc(item.name)}</b><time>${clockTime(item.at)}</time></div><div class="body">${renderText(item.text)}</div></div>`);
    previous = item;
  }
  box.innerHTML = html.join("");
  box.scrollTop = box.scrollHeight;
}

function renderChat() {
  renderChatTabs();
  renderMessages();
  const conv = state.convs.get(state.activeConv);
  $("composer-input").placeholder = conv?.id === "server" ? "An alle auf dem Server" : conv?.id === "channel" ? "An den Channel" : `An ${conv?.title ?? ""}`;
}

function openConversation(id) {
  const conv = state.convs.get(id);
  if (!conv) return;
  state.activeConv = id;
  conv.unread = 0;
  renderChat();
}

async function sendMessage(text) {
  const conv = state.convs.get(state.activeConv);
  if (!conv || !text.trim()) return;
  const target = conv.id.startsWith("client:") ? { kind: "client", clientId: conv.clientId } : { kind: conv.id };
  await call("send_message", { target, text });
}

// ── Context menu ───────────────────────────────────────────

function closeMenu() { $("menu-root").innerHTML = ""; }

function openClientMenu(clientId, anchor) {
  const c = clientById(clientId);
  if (!c) return;
  const own = c.id === state.snap.ownClientId;
  const percent = Math.round(c.volume * 100);
  $("menu-root").innerHTML = `
    <div class="menu" role="menu" data-client-menu="${c.id}">
      <div class="menu-head">${avatar(c.name)}<div><b>${esc(c.name)}</b><span>${esc(own ? "Das bist du" : c.serverGroups.join(", ") || channelById(c.channel)?.name || "")}</span></div></div>
      ${own ? `
        <button class="menu-item" role="menuitem" data-action="rename">${icon("enter")} Nickname ändern</button>` : `
        <button class="menu-item" role="menuitem" data-action="menu-message">${icon("message")} Nachricht schreiben</button>
        <button class="menu-item" role="menuitem" data-action="menu-poke">${icon("bell")} Anstupsen</button>
        <div class="menu-sep"></div>
        <div class="menu-slider">
          <label><span>Lautstärke für dich</span><output>${percent} %</output></label>
          <input type="range" min="0" max="200" step="5" value="${percent}" style="--fill:${percent / 2}%" data-input="client-volume" aria-label="Lautstärke von ${esc(c.name)}">
        </div>
        <button class="menu-item" role="menuitem" data-action="menu-mute">${icon(c.volume === 0 ? "sound" : "sound-off")} ${c.volume === 0 ? "Wieder hören" : "Für mich stummschalten"}</button>`}
    </div>`;
  const menu = $("menu-root").firstElementChild;
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  // Open beside the anchor, flipped or shifted so it stays inside the window.
  let left = a.right + 8;
  if (left + m.width > innerWidth - 8) left = Math.max(8, a.left - m.width - 8);
  const top = Math.max(8, Math.min(a.top, innerHeight - m.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

// ── Modals ─────────────────────────────────────────────────

let modalCleanup = null;

function closeModal() {
  modalCleanup?.();
  modalCleanup = null;
  $("modal-root").innerHTML = "";
}

/** Asks for one line of text. Resolves to the text, or `null` if cancelled. */
function prompt({ title, text = "", label, value = "", type = "text", confirm = "OK", maxLength = 100, optional = false }) {
  return new Promise((resolve) => {
    closeModal();
    $("modal-root").innerHTML = `
      <div class="scrim" data-action="modal-dismiss">
        <form class="modal narrow" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
          <div class="modal-body">
            ${text ? `<p>${esc(text)}</p>` : ""}
            <label class="field"><span>${esc(label)}</span><input class="input" name="value" type="${type}" value="${esc(value)}" maxlength="${maxLength}" autocomplete="off"></label>
          </div>
          <div class="modal-foot"><button type="button" class="btn" data-action="modal-close">Abbrechen</button><button type="submit" class="btn primary">${esc(confirm)}</button></div>
        </form>
      </div>`;
    const form = $("modal-root").querySelector("form");
    let done = false;
    const finish = (result) => { if (!done) { done = true; resolve(result); } };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = form.value.value;
      if (!optional && !v.trim()) return form.value.focus();
      finish(v);
      closeModal();
    });
    modalCleanup = () => finish(null);
    form.value.focus();
    form.value.select();
  });
}

async function joinChannel(id) {
  const ch = channelById(id);
  if (!ch || id === state.snap.ownChannelId) return;
  let password = null;
  if (ch.hasPassword) {
    password = await prompt({ title: ch.name, text: "Dieser Channel ist mit einem Passwort geschützt.", label: "Passwort", type: "password", confirm: "Beitreten" });
    if (password === null) return;
  }
  await call("join_channel", { channelId: id, password });
}

async function rename() {
  closeMenu();
  const name = await prompt({ title: "Nickname ändern", label: "Nickname (3 bis 30 Zeichen)", value: me()?.name ?? state.config.nickname, maxLength: 30, confirm: "Übernehmen" });
  if (name === null) return;
  if (state.status === "connected") await call("set_nickname", { name });
  await saveConfig({ ...state.config, nickname: name.trim() });
  renderSelf();
}

async function toggleAway() {
  const own = me();
  if (!own) return;
  if (own.away != null) return void (await call("set_away", { message: null }));
  const message = await prompt({ title: "Abwesend", text: "Die anderen sehen den Text neben deinem Namen.", label: "Nachricht (optional)", confirm: "Als abwesend markieren", maxLength: 80, optional: true });
  if (message !== null) await call("set_away", { message: message.trim() });
}

// ── Settings ───────────────────────────────────────────────

/** Saves the config. Returns `false` if the backend rejected it. */
async function saveConfig(config) {
  try {
    const warning = await backend.invoke("save_config", { config });
    state.config = config;
    if (warning) toast(warning, "error");
    return true;
  } catch (error) {
    toast(humanizeError(error).text, "error");
    return false;
  }
}

async function openSettings() {
  closeMenu();
  closeModal();
  const devices = (await call("list_devices")) ?? { inputs: [], outputs: [] };
  const draft = structuredClone(state.config);
  const a = draft.audio;
  let listening = false;

  const deviceOptions = (list, selected) => {
    const known = list.some((d) => d.id === selected);
    return `<option value="">Systemstandard</option>`
      + list.map((d) => `<option value="${esc(d.id)}" ${d.id === selected ? "selected" : ""}>${esc(d.name)}</option>`).join("")
      + (selected && !known ? `<option value="${esc(selected)}" selected>Nicht angeschlossen</option>` : "");
  };
  const pct = (v) => `${Math.round(v * 100)} %`;

  const render = () => {
    $("modal-root").innerHTML = `
      <div class="scrim" data-action="modal-dismiss">
        <div class="modal" role="dialog" aria-modal="true" aria-label="Einstellungen">
          <div class="modal-head"><h3>Einstellungen</h3><button class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
          <div class="modal-body">
            <div class="section">Geräte</div>
            <div class="grid2">
              <label class="field"><span>Mikrofon</span><select class="select" data-set="inputDevice">${deviceOptions(devices.inputs, a.inputDevice)}</select></label>
              <label class="field"><span>Ausgabe</span><select class="select" data-set="outputDevice">${deviceOptions(devices.outputs, a.outputDevice)}</select></label>
            </div>

            <div class="section">Wann du zu hören bist</div>
            <div class="seg" role="radiogroup">
              ${[["voiceActivity", "Sprachaktivierung"], ["pushToTalk", "Push-to-Talk"], ["continuous", "Immer"]].map(([mode, label]) =>
                `<button role="radio" aria-checked="${a.mode === mode}" class="${a.mode === mode ? "active" : ""}" data-mode="${mode}">${label}</button>`).join("")}
            </div>
            ${a.mode === "voiceActivity" ? `
              <div class="slider-row">
                <label><span>Ab dieser Lautstärke senden</span><output>${pct(Math.sqrt(a.vadThreshold))}</output></label>
                <div class="vad"><div class="meter"><i></i></div>
                  <input type="range" min="0" max="100" value="${Math.round(Math.sqrt(a.vadThreshold) * 100)}" data-range="vadThreshold" aria-label="Schwelle der Sprachaktivierung"></div>
                <small>${state.status === "connected" ? "Sprich normal: der Balken sollte beim Reden über die Marke gehen, in Pausen darunter bleiben." : "Der Pegel wird angezeigt, sobald du verbunden bist."}</small>
              </div>` : ""}
            ${a.mode === "pushToTalk" ? `
              <div class="row" style="margin-top:12px">
                <div><b>Taste</b><small>Gilt systemweit, solange du verbunden bist.</small></div>
                <button class="keycap${listening ? " listening" : ""}" data-action="capture-key">${listening ? "Taste drücken …" : esc(keyLabel(a.pttKey))}</button>
              </div>
              <div class="note">Die Taste steht anderen Programmen währenddessen nicht zur Verfügung. Nimm eine, die du sonst nicht brauchst, etwa F13 oder Pause.</div>` : ""}

            <div class="section">Klang</div>
            <div class="row">
              <div><b>Rauschunterdrückung</b><small>Filtert Lüfter, Tastatur und Hintergrund heraus.</small></div>
              <button class="switch" role="switch" aria-checked="${a.denoise}" data-action="toggle-denoise" aria-label="Rauschunterdrückung"></button>
            </div>
            <div class="slider-row">
              <label><span>Mikrofonverstärkung</span><output>${pct(a.inputGain)}</output></label>
              <input type="range" min="0" max="300" step="5" value="${Math.round(a.inputGain * 100)}" style="--fill:${a.inputGain / 3 * 100}%" data-range="inputGain" aria-label="Mikrofonverstärkung">
            </div>
            <div class="slider-row">
              <label><span>Lautstärke der anderen</span><output>${pct(a.masterVolume)}</output></label>
              <input type="range" min="0" max="200" step="5" value="${Math.round(a.masterVolume * 100)}" style="--fill:${a.masterVolume / 2 * 100}%" data-range="masterVolume" aria-label="Lautstärke der anderen">
            </div>
          </div>
        </div>
      </div>`;
  };

  const commit = async () => {
    await saveConfig(structuredClone(draft));
    if ($("app").dataset.view === "session") renderSelf();
  };

  const onKey = (e) => {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    listening = false;
    if (e.code === "Backspace" || e.code === "Delete") a.pttKey = null;
    else if (e.code !== "Escape" && !isReservedKey(e.code)) a.pttKey = e.code;
    render();
    commit();
  };
  const onClick = (e) => {
    const mode = e.target.closest("[data-mode]")?.dataset.mode;
    if (mode) {
      a.mode = mode;
      render();
      commit();
    } else if (e.target.closest('[data-action="toggle-denoise"]')) {
      a.denoise = !a.denoise;
      render();
      commit();
    } else if (e.target.closest('[data-action="capture-key"]')) {
      listening = !listening;
      render();
    }
  };
  const readRange = (el) => {
    const v = Number(el.value) / 100;
    // The threshold slider is perceptual (square-root scale), like the meter.
    a[el.dataset.range] = el.dataset.range === "vadThreshold" ? v * v : v;
    el.style.setProperty("--fill", `${(Number(el.value) / Number(el.max)) * 100}%`);
    el.closest(".slider-row").querySelector("output").textContent = pct(v);
  };
  const onInput = (e) => {
    if (!e.target.dataset?.range) return;
    readRange(e.target);
    backend.invoke("preview_audio", { audio: a }).catch(() => {});
  };
  const onChange = (e) => {
    if (e.target.dataset?.set) a[e.target.dataset.set] = e.target.value || null;
    else if (e.target.dataset?.range) readRange(e.target);
    else return;
    commit();
  };

  const root = $("modal-root");
  window.addEventListener("keydown", onKey, true);
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("change", onChange);
  modalCleanup = () => {
    window.removeEventListener("keydown", onKey, true);
    root.removeEventListener("click", onClick);
    root.removeEventListener("input", onInput);
    root.removeEventListener("change", onChange);
    // Drop any slider preview that was never committed.
    backend.invoke("preview_audio", { audio: state.config.audio }).catch(() => {});
  };
  render();
}

// ── Global event handling ──────────────────────────────────

const actions = {
  "win-min": () => backend.window?.minimize(),
  "win-max": () => backend.window?.toggleMaximize(),
  "win-close": () => backend.window?.close(),
  "cancel-connect": () => disconnect(),
  settings: () => openSettings(),
  "update-check": () => {
    state.updateAsked = true;
    call("check_update");
  },
  "update-install": () => installUpdate(),
  "update-later": () => {
    state.updateLater = true;
    renderUpdate();
  },
  disconnect: () => disconnect(),
  "toggle-mic": () => toggleMic(),
  "toggle-sound": () => toggleSound(),
  "toggle-away": () => toggleAway(),
  rename: () => rename(),
  "modal-close": () => closeModal(),
  "modal-dismiss": (el, e) => { if (e.target === el) closeModal(); },
  channel: (el) => joinChannel(Number(el.dataset.id)),
  client: (el) => openClientMenu(Number(el.dataset.client), el),
  tab: (el) => openConversation(el.dataset.id),
  "tab-close": (el) => {
    state.convs.delete(el.dataset.id);
    if (state.activeConv === el.dataset.id) state.activeConv = "channel";
    renderChat();
  },
  bookmark: (el) => {
    const b = state.config.bookmarks.find((x) => x.id === el.dataset.id);
    if (!b || state.status === "connecting") return;
    readForm();
    state.form.address = b.address;
    state.form.nickname = b.nickname || state.form.nickname || state.config.nickname;
    connect({ address: b.address, nickname: state.form.nickname, password: state.form.password, channel: b.channel });
  },
  "bookmark-del": async (el) => {
    readForm();
    await saveConfig({ ...state.config, bookmarks: state.config.bookmarks.filter((b) => b.id !== el.dataset.id) });
    renderConnect();
  },
  "menu-message": () => {
    const c = clientById(menuClient());
    closeMenu();
    if (!c) return;
    const conv = conversation(`client:${c.id}`, c.name);
    conv.clientId = c.id;
    openConversation(conv.id);
    $("composer-input").focus();
  },
  "menu-poke": async () => {
    const c = clientById(menuClient());
    closeMenu();
    if (!c) return;
    const text = await prompt({ title: `${c.name} anstupsen`, label: "Nachricht (optional)", confirm: "Anstupsen", optional: true });
    if (text !== null) await call("poke", { clientId: c.id, text: text.trim() });
  },
  "menu-mute": async () => {
    const c = clientById(menuClient());
    closeMenu();
    if (c) await call("set_client_volume", { clientId: c.id, volume: c.volume === 0 ? 1 : 0 });
  },
};

const menuClient = () => Number($("menu-root").firstElementChild?.dataset.clientMenu);

document.addEventListener("click", (e) => {
  if (!e.target.closest(".menu")) closeMenu();
  // The innermost element with an action wins (e.g. the delete button inside a bookmark).
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const run = actions[el.dataset.action];
  if (run) {
    e.stopPropagation();
    run(el, e);
  }
});

document.addEventListener("contextmenu", (e) => {
  const el = e.target.closest("[data-client]");
  // Outside of text fields the browser's own menu has nothing useful to offer.
  if (!e.target.closest("input, .messages")) e.preventDefault();
  if (el) openClientMenu(Number(el.dataset.client), el);
});

document.addEventListener("submit", (e) => {
  if (e.target.id === "connect-form") {
    e.preventDefault();
    readForm();
    connect(state.form);
  } else if (e.target.id === "composer") {
    e.preventDefault();
    const input = $("composer-input");
    const text = input.value;
    input.value = "";
    sendMessage(text);
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "filter") {
    state.filter = e.target.value;
    renderTree();
  } else if (e.target.dataset?.input === "client-volume") {
    const percent = Number(e.target.value);
    e.target.style.setProperty("--fill", `${percent / 2}%`);
    e.target.closest(".menu-slider").querySelector("output").textContent = `${percent} %`;
    const c = clientById(menuClient());
    if (c) {
      c.volume = percent / 100;
      backend.invoke("set_client_volume", { clientId: c.id, volume: c.volume }).catch(() => {});
    }
  }
});

const isTyping = (target) => target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable]");
let pttDown = false;

function setPtt(down) {
  if (pttDown === down) return;
  pttDown = down;
  backend.invoke("set_ptt", { down }).catch(() => {});
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if ($("menu-root").firstElementChild) closeMenu();
    else closeModal();
    return;
  }
  if (e.key === "Enter" && e.target.matches?.('.bm[role="button"]')) return void e.target.click();

  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.code === "KeyM" && state.status === "connected") {
    e.preventDefault();
    return void (e.shiftKey ? toggleSound() : toggleMic());
  }
  if (mod && e.code === "Comma") {
    e.preventDefault();
    return void openSettings();
  }

  // Push-to-talk while the window has focus. The global shortcut covers the rest.
  const audio = state.config?.audio;
  if (audio?.mode === "pushToTalk" && e.code === audio.pttKey && !isTyping(e.target) && state.status === "connected") {
    e.preventDefault();
    if (!e.repeat) setPtt(true);
  }
});

document.addEventListener("keyup", (e) => {
  if (e.code === state.config?.audio.pttKey) setPtt(false);
});
// Never keep transmitting because the key-up went to another window.
window.addEventListener("blur", () => setPtt(false));

// ── Start ──────────────────────────────────────────────────

async function start() {
  state.platform = (await call("platform")) ?? state.platform;
  state.config = await backend.invoke("load_config");
  state.form.nickname = state.config.nickname;

  const { os, customFrame } = state.platform;
  document.body.classList.toggle("mac", os === "macos" && customFrame);
  $("wincontrols").hidden = !(customFrame && os !== "macos" && backend.window);

  await backend.listen(onEngine);
  if (backend.listenUpdate) {
    await backend.listenUpdate(onUpdate);
    state.update = (await call("update_status")) ?? state.update;
  }
  renderConnect();
  renderUpdate();
  $("connect-form").address.focus();

  // `?demo` in a browser jumps straight into the mock server.
  if (backend.isMock && new URLSearchParams(location.search).has("demo")) {
    connect({ address: "ts.feierabend.example", nickname: state.config.nickname });
  }
}

start().catch((error) => {
  document.body.insertAdjacentHTML("beforeend", `<pre style="padding:24px;color:#ff7366;white-space:pre-wrap">Nachhall konnte nicht starten:\n${esc(error?.stack ?? error)}</pre>`);
});
