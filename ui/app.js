import { createMock } from "./mock.js";
import { BADGES, badgeUrl } from "./badges.js";
import { createPermEditor } from "./perms.js";
import { configureSounds, play } from "./sounds.js";
import { ACCENTS, DEFAULT_APPEARANCE, SCALES, accentOf, applyAppearance, applyCachedAppearance, customAccent, normalizeAppearance } from "./theme.js";
import {
  bindingFromEvent, bindingMatches, clockTime, esc, hue, humanizeError, initials, isModifierCode, keyLabel,
  parseServerLink, renderText, serverLink, setKeyboardLayout,
} from "./util.js";

// The look of the last run goes on before anything is drawn.
applyCachedAppearance();

// ── Backend ────────────────────────────────────────────────

const tauri = window.__TAURI__;
const backend = tauri
  ? {
      isMock: false,
      invoke: tauri.core.invoke,
      listen: (cb) => tauri.event.listen("engine", (e) => cb(e.payload)),
      listenUpdate: (cb) => tauri.event.listen("update", (e) => cb(e.payload)),
      /** Mute changes made by a global hotkey. */
      listenLocal: (cb) => tauri.event.listen("local-state", (e) => cb(e.payload)),
      /** Hotkeys the UI carries out itself (away). */
      listenHotkey: (cb) => tauri.event.listen("hotkey", (e) => cb(e.payload)),
      /** The in-game overlay is a second window; it is told what to show. */
      emitOverlay: (event, payload) => tauri.event.emitTo("overlay", event, payload).catch(() => {}),
      listenOverlayReady: (cb) => tauri.event.listen("overlay-ready", () => cb()),
      /** A fullscreen program (a game) came to the front or left it. */
      listenFullscreen: (cb) => tauri.event.listen("fullscreen", (e) => cb(e.payload)),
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
  platform: { os: "browser", customFrame: true, version: "", hookHotkeys: false, overlay: false, tray: false },
  config: null,
  session: 0,
  status: "disconnected",
  /** The server of the current or last connection attempt. */
  target: null,
  /** Messages that arrived in the open conversation while the window was in the background. */
  unseen: 0,
  /** Nachhall's own identity ({ uid, level }) and the ones found in TeamSpeak. */
  identity: null,
  tsIdentities: null,
  /** Set when the user chose to leave, so the disconnect is not shown as an error. */
  leaving: false,
  connectError: null,
  form: { address: "", nickname: "", password: "", save: false },
  snap: null,
  talking: new Set(),
  /** The people whose remembered volume the engine has been told, as `client id:uid`. */
  volumesApplied: new Set(),
  micMuted: false,
  soundMuted: false,
  filter: "",
  convs: new Map(),
  activeConv: "channel",
  update: { state: "idle" },
  /** The user asked for a check, so "up to date" and failures are worth showing. */
  updateAsked: false,
  updateLater: false,
  /** The overlay settings are open: show it now, with sample people if need be. */
  overlayPreview: false,
  /** Put away with the hotkey, until the hotkey or a new connection brings it back. */
  overlayHidden: false,
  focused: document.hasFocus(),
  /** A fullscreen program, most likely a game, is in front. */
  fullscreenApp: false,
};

const $ = (id) => document.getElementById(id);
const icon = (name, cls = "") => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
const avatar = (name) => `<span class="avatar" style="--h:${hue(name)}">${esc(initials(name))}</span>`;

// ── Pictures from the server: avatars and icons ────────────
//
// The engine fetches them and keeps them on disk. The interface asks for each
// one once and then holds it as a blob for as long as it runs.

/** `kind:key` → blob URL, or `null` while the picture is not there (yet). */
const pictures = new Map();
let pictureRedraw = 0;

function picture(kind, key) {
  const id = `${kind}:${key}`;
  if (!pictures.has(id)) {
    pictures.set(id, null);
    loadPicture(kind, key);
  }
  return pictures.get(id);
}

async function loadPicture(kind, key) {
  const id = `${kind}:${key}`;
  let data = null;
  try {
    data = await backend.invoke("asset", { kind, key: String(key) });
  } catch { /* shown without the picture */ }
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+\/=]+)$/.exec(data ?? "");
  if (!match) return;
  const bytes = Uint8Array.from(atob(match[2]), (ch) => ch.charCodeAt(0));
  const old = pictures.get(id);
  pictures.set(id, URL.createObjectURL(new Blob([bytes], { type: match[1] })));
  if (old) URL.revokeObjectURL(old);
  // Several usually arrive together; draw once.
  clearTimeout(pictureRedraw);
  pictureRedraw = setTimeout(redrawPeople, 80);
}

/** Everything that shows avatars or icons, drawn again. */
function redrawPeople() {
  if (!state.snap) return;
  drawServerName();
  renderTree();
  renderStage();
  renderSelf();
}

/** A person's picture if they have one, their initials otherwise. */
function avatarOf(c) {
  const url = c?.avatar ? picture("avatar", c.avatar) : null;
  return url ? `<span class="avatar pic"><img src="${url}" alt="" draggable="false"></span>` : avatar(c?.name ?? "?");
}

const serverGroup = (id) => state.snap?.serverGroups.find((g) => g.id === id);
const channelGroup = (id) => state.snap?.channelGroups.find((g) => g.id === id);

/**
 * The icon of a group, channel or person: a picture from the server, or a
 * plain mark for the ones that are built into TeamSpeak's own client.
 */
function rankIcon(id, title) {
  if (!id) return "";
  if (id < 1000) return `<svg class="ic rank" style="--h:${(id * 0.6 + 20) % 360}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title><use href="#i-shield"/></svg>`;
  const url = picture("icon", id);
  return url ? `<img class="rank" src="${url}" alt="${esc(title)}" title="${esc(title)}" draggable="false">` : "";
}

/** What marks a person: the icons of their groups, their own icon, their badges. */
function ranksOf(c) {
  const out = [];
  for (const id of c.serverGroupIds ?? []) {
    const g = serverGroup(id);
    if (g?.icon) out.push(rankIcon(g.icon, g.name));
  }
  const cg = channelGroup(c.channelGroup);
  if (cg?.icon && cg.id !== state.snap.server.defaultChannelGroup) out.push(rankIcon(cg.icon, cg.name));
  if (c.icon) out.push(rankIcon(c.icon, "Eigenes Symbol"));
  for (const id of c.badges ?? []) {
    if (BADGES[id]) out.push(`<img class="rank badge" src="${badgeUrl(id)}" alt="${esc(BADGES[id][0])}" title="${esc(`${BADGES[id][0]} – ${BADGES[id][1]}`)}" draggable="false" loading="lazy">`);
  }
  return out.filter(Boolean).slice(0, 7).join("");
}

/** The groups that want their name shown before or after the nickname. */
function nameTags(c, where) {
  const groups = [...(c.serverGroupIds ?? []).map(serverGroup), channelGroup(c.channelGroup)];
  return groups.filter((g) => g?.nameMode === where).map((g) => `<span class="tag">${esc(g.name)}</span>`).join("");
}

function drawServerName() {
  const { server } = state.snap;
  $("server-name").innerHTML = `${rankIcon(server.icon, "Symbol des Servers")}${esc(server.name)}`;
}

const me = () => state.snap?.clients.find((c) => c.id === state.snap.ownClientId);
const clientById = (id) => state.snap?.clients.find((c) => c.id === id);
const channelById = (id) => state.snap?.channels.find((c) => c.id === id);

/** `Parent/Child` — how TeamSpeak names a channel when connecting or in links. */
function channelPath(id) {
  const names = [];
  for (let c = channelById(id); c; c = channelById(c.parent)) names.unshift(c.name.replaceAll("/", "\\/"));
  return names.join("/");
}

/** Flashes the taskbar entry when something needs the user and the window is in the background. */
function attention() {
  if (document.hasFocus()) return;
  backend.window?.requestUserAttention?.(2).catch(() => {});
}

/** Unread messages show up in the window title (and so in the taskbar). */
function updateTitle() {
  let unread = state.unseen;
  for (const conv of state.convs.values()) unread += conv.unread;
  const base = state.snap ? `${state.snap.server.name} – Nachhall` : "Nachhall";
  document.title = unread ? `(${unread}) ${base}` : base;
  updateTray();
}

let trayText = "";

/** The icon next to the clock says where you are when the pointer rests on it. */
function updateTray() {
  if (!state.platform.tray) return;
  const channel = state.snap && channelById(state.snap.ownChannelId);
  const text = (state.status === "connected" && state.snap
    ? `Nachhall – ${state.snap.server.name}${channel ? ` · ${channel.name}` : ""}`
    : "Nachhall – nicht verbunden").slice(0, 120);
  if (text === trayText) return;
  trayText = text;
  backend.invoke("set_tray_status", { text }).catch(() => {});
}

/** The global binding for an action, if there is one. */
function hotkeyFor(action) {
  const c = state.config;
  if (action === "pushToTalk") return c.audio.mode === "pushToTalk" ? c.audio.pttKey : null;
  return c.hotkeys?.[action] ?? null;
}

const withKey = (text, action) => {
  const key = hotkeyFor(action);
  return key ? `${text} (${keyLabel(key)})` : text;
};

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
  else if (state.updateAsked && u.state === "failed") note = `<span title="${esc(u.message)}">Update-Suche fehlgeschlagen</span> ${note}`;
  return `<div class="version"><span>Nachhall ${esc(version)}</span>${note}</div>`;
}

function renderUpdate() {
  const root = $("update-root");
  const u = state.update;
  if (u.state !== "ready" || state.updateLater) {
    root.innerHTML = "";
  } else {
    const connected = state.status === "connected" || state.status === "connecting";
    // Changelog entries wrap onto indented lines; those belong to the entry above.
    const notes = (u.notes ?? "").replace(/\n[ \t]+(?![-*])/g, " ").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4);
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
  const line = document.querySelector("#connect-view .version");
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

function bookmarkCard(b) {
  return `
    <div class="bm" role="button" tabindex="0" data-action="bookmark" data-id="${esc(b.id)}" title="Verbinden mit ${esc(b.address)}">
      ${avatar(b.name)}
      <span class="bm-text">
        <b><span>${esc(b.name)}</span>${b.hasPassword ? icon("lock", "bm-lock") : ""}</b>
        <span class="bm-sub"><span>${esc(b.address)}</span>${b.channel ? `<span class="bm-ch">${icon("channel")}<span>${esc(b.channel)}</span></span>` : ""}</span>
      </span>
      <div class="bm-tools">
        <button class="bm-tool" data-action="bookmark-edit" data-id="${esc(b.id)}" aria-label="Lesezeichen ${esc(b.name)} bearbeiten" title="Bearbeiten">${icon("edit")}</button>
        <button class="bm-tool danger" data-action="bookmark-del" data-id="${esc(b.id)}" aria-label="Lesezeichen ${esc(b.name)} löschen" title="Löschen">${icon("x")}</button>
      </div>
    </div>`;
}

function renderConnect() {
  const { form, config, status, connectError } = state;
  const busy = status === "connecting";
  const bookmarks = config?.bookmarks ?? [];
  const last = config?.ui?.lastServer;
  $("connect-view").innerHTML = `
    <aside class="servers" aria-label="Lesezeichen">
      <div class="servers-head"><h2>Lesezeichen</h2><button type="button" class="icon-btn small ghost" data-action="bookmark-new" title="Lesezeichen anlegen" aria-label="Lesezeichen anlegen">${icon("plus")}</button></div>
      ${bookmarks.length
        ? `<div class="bm-list">${bookmarks.map(bookmarkCard).join("")}</div>`
        : `<div class="empty"><b>Noch keine Lesezeichen</b>Setz beim Verbinden den Haken bei „Als Lesezeichen merken“. Dann steht der Server beim nächsten Mal hier, auf Wunsch mit Passwort.
            <div><button type="button" class="btn small" data-action="bookmark-new">${icon("plus")} Lesezeichen anlegen</button></div></div>`}
      ${last && config.ui.autoConnect ? `<p class="auto-note">${icon("enter")}<span>Beim Start verbindet Nachhall automatisch mit <b>${esc(last.address)}</b>.</span></p>` : ""}
      <div class="connect-foot">
        <div class="foot-row">
          <button type="button" class="btn small" data-action="settings">${icon("sliders")} Einstellungen</button>
          <span class="foot-mutes" id="foot-mutes">${muteButtons(" small")}</span>
        </div>
      </div>
    </aside>
    <section class="connect-main">
    ${identityHint()}
    <form class="connect-form" id="connect-form" novalidate>
      <h1>Mit einem Server verbinden</h1>
      <p class="lede">Nachhall spricht mit jedem TeamSpeak-Server. Deine Freunde müssen dafür nichts umstellen.</p>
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
    </form>
    <div class="connect-meta">${versionLine()}</div>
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

async function connect({ address, nickname, password = "", channel = null, channelPassword = null, save = false, bookmarkId = null }) {
  address = address.trim();
  nickname = nickname.trim();
  if (state.status === "connected" || state.status === "reconnecting") {
    state.leaving = true;
    await rememberChannel();
    await call("disconnect");
    showConnect();
  }
  state.connectError = null;
  state.leaving = false;
  state.status = "connecting";
  state.form.address = address;
  renderConnect();

  // Straight into a channel with a remembered password.
  if (channel && !channelPassword) channelPassword = await storedChannelPassword(channelKey(address, channel));

  let session;
  try {
    session = await backend.invoke("connect", {
      config: { address, nickname, serverPassword: password || null, channel, channelPassword },
    });
  } catch (error) {
    state.status = "disconnected";
    state.connectError = humanizeError(error);
    renderConnect();
    return;
  }
  state.session = Math.max(state.session, session);
  state.target = { address, channel, bookmarkId };

  // Remember the nickname, and the server if asked to.
  if (save && !bookmarkId) {
    const existing = state.config.bookmarks.find((b) => b.address === address);
    bookmarkId = existing?.id ?? crypto.randomUUID();
    state.target.bookmarkId = bookmarkId;
    const stored = password ? (await call("set_bookmark_password", { id: bookmarkId, password })) !== undefined : false;
    await updateConfig((config) => {
      if (!config.bookmarks.some((b) => b.id === bookmarkId)) {
        config.bookmarks.push({ id: bookmarkId, name: address.replace(/:\d+$/, ""), address, nickname, channel, hasPassword: false });
      }
      if (stored) config.bookmarks.find((b) => b.id === bookmarkId).hasPassword = true;
    });
  }
  state.form.save = false;
  state.form.password = "";
  await updateConfig((config) => { config.nickname = nickname; });
}

/** Connects to a bookmark, with its stored password. */
async function connectBookmark(b) {
  readForm();
  const nickname = b.nickname || state.config.nickname;
  const password = b.hasPassword ? (await call("bookmark_password", { id: b.id })) ?? "" : state.form.password;
  await connect({ address: b.address, nickname, password, channel: b.channel, bookmarkId: b.id });
}

/** Stores where we are, so the next start can come back to the same channel. */
async function rememberChannel() {
  if (!state.target) return;
  const lastServer = {
    address: state.target.address,
    channel: (state.snap && channelPath(state.snap.ownChannelId)) || state.target.channel || null,
    bookmarkId: state.target.bookmarkId,
  };
  await updateConfig((config) => { config.ui.lastServer = lastServer; });
}

async function disconnect() {
  state.leaving = true;
  await rememberChannel();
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
  state.unseen = 0;
  state.convs = new Map();
  updateTitle();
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
    case "asset": return void loadPicture(event.kind, event.key);
    case "perms": return permEditor.onReply(event);
    case "error": return joinRefused(event.message) ? undefined : toast(humanizeError(event.message).text, "error");
  }
}

function onStatus({ state: next, detail }) {
  const previous = state.status;
  state.status = next;
  // What was asked about permissions over the old connection gets no answer.
  if (next !== "connected") permEditor.reset();
  // The engine starts every connection without anyone's volume.
  if (next !== "connected" || previous !== "connected") state.volumesApplied.clear();
  const banner = $("banner");

  if (next === "connected") {
    banner.hidden = true;
    if ($("app").dataset.view !== "session") showSession();
    if (previous !== "connected") {
      play("connected");
      state.overlayHidden = false;
    }
    if (previous === "connecting") rememberChannel();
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
      play("disconnected");
      attention();
      if (previous !== "connecting") rememberChannel();
    }
    state.leaving = false;
    showConnect();
  } else if (next === "connecting" && $("app").dataset.view === "connect") {
    renderConnect();
  }
  syncOverlay();
  updateTray();
}

function onSnapshot(snap) {
  state.snap = snap;
  joinSucceeded(snap);
  applyVolumes(snap);
  const own = me();
  if (own) {
    state.micMuted = own.inputMuted;
    state.soundMuted = own.outputMuted;
  }
  const alive = new Set(snap.clients.map((c) => c.id));
  for (const id of state.talking) if (!alive.has(id)) state.talking.delete(id);

  drawServerName();
  const people = snap.clients.filter((c) => !c.isQuery).length;
  $("server-meta").textContent = `${people} von ${snap.server.maxClients} online`;
  $("tb-server").innerHTML = `<b>${esc(snap.server.name)}</b>`;
  updateTitle();

  renderTree();
  renderStage();
  renderSelf();
  renderChatTabs();
  pushOverlay();
  permEditor.onSnapshot();
}

function onTalking({ clientId, talking }) {
  if (talking) state.talking.add(clientId);
  else state.talking.delete(clientId);
  document.querySelectorAll(`[data-client="${clientId}"]`).forEach((el) => el.classList.toggle("talking", talking));
  if (clientId === state.snap?.ownClientId) $("self").classList.toggle("talking", talking);
  pushOverlay();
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
        ${ch.icon ? `<span class="ranks">${rankIcon(ch.icon, "Symbol des Channels")}</span>` : ""}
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
          ${avatarOf(c)}
          <span class="name">${nameTags(c, "before")}${esc(c.name)}${nameTags(c, "after")}</span>
          <span class="ranks">${ranksOf(c)}</span>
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
    <div class="stage-title">
      <div>
        <div class="crumbs">${esc(path.length ? path.join(" / ") : "Dein Channel")}</div>
        <h2>${esc(channel.name)} ${channel.hasPassword ? icon("lock") : ""}</h2>
      </div>
      <button class="btn small" data-action="copy-invite" title="Einen Link kopieren, über den andere direkt in diesen Channel kommen">${icon("link")} Einladen</button>
    </div>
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
    if (own) classes.push("own");
    const face = avatarOf(c);
    const ranks = ranksOf(c);
    const signature = [c.name, classes.join(" "), text, subClass, subIcon, face, ranks].join("\u0001");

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
      el.innerHTML = `${face}<span class="name">${esc(c.name)}</span><span class="sub ${subClass}">${subIcon}<span class="sub-text">${esc(text)}</span>${ranks ? `<span class="ranks">${ranks}</span>` : ""}</span>`;
    }
    el.classList.toggle("talking", state.talking.has(c.id));
    const anchor = previous ? previous.nextElementSibling : tiles.firstElementChild;
    if (anchor !== el) tiles.insertBefore(el, anchor);
    previous = el;
  }
  for (const el of existing.values()) el.remove();

  tiles.toggleAttribute("data-alone", members.length <= 1);
  if (members.length <= 1) {
    tiles.insertAdjacentHTML("beforeend", `<div class="stage-empty"><b>Gerade ist niemand sonst hier.</b>Sobald jemand dazukommt, siehst du ihn an dieser Stelle. Mit „Einladen“ kopierst du einen Link, der direkt hierher führt.</div>`);
  }
  layoutStage();
}

/**
 * Sizes the tiles to the room the stage has: picks the column count that gives
 * the largest tiles, up to a comfortable maximum, and hands the result to the
 * stylesheet. The list view needs none of this.
 */
function layoutStage() {
  const tiles = $("tiles");
  const count = tiles.querySelectorAll(".tile").length;
  if (!count || document.documentElement.dataset.stage !== "tiles") return;
  const style = getComputedStyle(tiles);
  const gap = parseFloat(style.columnGap) || 12;
  const width = tiles.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  let height = tiles.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  // Alone, the hint below the tile needs its share.
  if (tiles.hasAttribute("data-alone")) height -= 96;
  if (width <= 0 || height <= 0) return;

  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    let w = Math.min((width - gap * (cols - 1)) / cols, 460);
    const h = Math.min((height - gap * (rows - 1)) / rows, 360, w / 1.15);
    w = Math.min(w, h * 1.6);
    const size = Math.min(w, h * 1.3);
    if (!best || size > best.size + 0.5) best = { size, cols, w, h };
  }
  tiles.style.setProperty("--cols", best.cols);
  tiles.style.setProperty("--tile-w", `${Math.max(150, Math.floor(best.w))}px`);
  tiles.style.setProperty("--tile-h", `${Math.max(150, Math.floor(best.h))}px`);
}

async function copyInvite(channelId = state.snap?.ownChannelId) {
  if (!state.target) return;
  const url = serverLink(state.target.address, channelPath(channelId));
  try {
    await navigator.clipboard.writeText(url);
    toast("Einladungslink kopiert. Wer ihn öffnet, landet direkt in diesem Channel.");
  } catch {
    toast(`Einladungslink: ${url}`);
  }
}

// ── Self panel ─────────────────────────────────────────────

function selfStatus() {
  const own = me();
  const audio = state.config.audio;
  if (own?.away != null) return own.away ? `Abwesend: ${esc(own.away)}` : "Abwesend";
  if (state.soundMuted) return "Ton aus";
  if (state.micMuted) return "Mikrofon aus";
  if (audio.mode === "pushToTalk") return audio.pttKey ? `Push-to-Talk <kbd>${esc(keyLabel(audio.pttKey))}</kbd>` : "Push-to-Talk – keine Taste gewählt";
  if (audio.mode === "continuous") return "Sendet dauerhaft";
  return "Sprachaktivierung";
}

/** The two mute buttons, shared by the self panel and the connect screen. */
function muteButtons(extra = "") {
  const mic = withKey(state.micMuted ? "Mikrofon einschalten" : "Mikrofon stummschalten", "toggleMic");
  const sound = withKey(state.soundMuted ? "Ton einschalten" : "Ton ausschalten", "toggleSound");
  return `
    <button type="button" class="icon-btn${extra}${state.micMuted ? " on" : ""}" data-action="toggle-mic" aria-pressed="${state.micMuted}" title="${esc(mic)}" aria-label="${esc(mic)}">${icon(state.micMuted ? "mic-off" : "mic")}</button>
    <button type="button" class="icon-btn${extra}${state.soundMuted ? " on" : ""}" data-action="toggle-sound" aria-pressed="${state.soundMuted}" title="${esc(sound)}" aria-label="${esc(sound)}">${icon(state.soundMuted ? "sound-off" : "sound")}</button>`;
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
      ${own ? avatarOf(own) : avatar(name)}
      <button class="self-id" data-action="rename" title="Nickname ändern">
        <b>${esc(name)}</b><span>${selfStatus()}</span>
      </button>
    </div>
    <div class="meter" style="--threshold:${audio.mode === "voiceActivity" ? Math.sqrt(audio.vadThreshold).toFixed(3) : 0}">
      <i></i>${audio.mode === "voiceActivity" ? "<u></u>" : ""}
    </div>
    <div class="self-actions">
      ${muteButtons()}
      <button class="icon-btn${away ? " on calm" : ""}" data-action="toggle-away" aria-pressed="${away}" title="${esc(withKey(away ? "Wieder da" : "Als abwesend markieren", "toggleAway"))}">${icon("moon")}</button>
      <button class="icon-btn" data-action="settings" title="Einstellungen (Strg + ,)">${icon("sliders")}</button>
      <button class="icon-btn leave" data-action="disconnect" title="Verbindung trennen">${icon("power")}</button>
    </div>`;
}

/** Shows the mute state wherever it is visible right now. */
function renderMutes() {
  if ($("app").dataset.view === "session") renderSelf();
  else {
    const row = $("foot-mutes");
    if (row) row.innerHTML = muteButtons(" small");
  }
}

async function toggleMic() {
  state.micMuted = !state.micMuted;
  play(state.micMuted ? "micOff" : "micOn");
  renderMutes();
  pushOverlay();
  await call("set_mic_muted", { muted: state.micMuted });
}

async function toggleSound() {
  state.soundMuted = !state.soundMuted;
  play(state.soundMuted ? "soundOff" : "soundOn");
  renderMutes();
  pushOverlay();
  await call("set_sound_muted", { muted: state.soundMuted });
}

/** A global hotkey changed the mute state; the backend already applied it. */
function onLocalState({ micMuted, soundMuted, changed }) {
  state.micMuted = micMuted;
  state.soundMuted = soundMuted;
  if (changed === "mic") play(micMuted ? "micOff" : "micOn");
  else play(soundMuted ? "soundOff" : "soundOn");
  renderMutes();
  pushOverlay();
}

function onHotkey(action) {
  if (action === "toggleAway" && state.status === "connected") {
    // From a hotkey there is no time for a dialog: away without a message.
    call("set_away", { message: me()?.away != null ? null : "" });
  } else if (action === "toggleOverlay") {
    state.overlayHidden = !state.overlayHidden;
    syncOverlay();
  }
}

// ── Overlay: the channel on top of the game ────────────────

const OVERLAY_ANCHORS = ["tl", "tc", "tr", "ml", "mr", "bl", "bc", "br"];
const OVERLAY_ANCHOR_NAMES = {
  tl: "Oben links", tc: "Oben Mitte", tr: "Oben rechts", ml: "Mitte links", mr: "Mitte rechts",
  bl: "Unten links", bc: "Unten Mitte", br: "Unten rechts",
};
const OVERLAY_SCALES = [0.85, 1, 1.15, 1.3];
const DEFAULT_OVERLAY = Object.freeze({
  enabled: true,
  anchor: "tl",
  /** `all`: everyone in the channel. `talking`: only who speaks right now. */
  show: "all",
  notify: true,
  opacity: 0.88,
  scale: 1,
  /**
   * `games`: while a fullscreen program is in front. `away`: whenever Nachhall
   * itself is not in front. `always`: all the time.
   */
  when: "games",
});

/** Fills gaps and drops values this version does not know. */
function normalizeOverlay(raw) {
  const out = { ...DEFAULT_OVERLAY };
  if (!raw || typeof raw !== "object") return out;
  for (const key of ["enabled", "notify"]) if (typeof raw[key] === "boolean") out[key] = raw[key];
  if (OVERLAY_ANCHORS.includes(raw.anchor)) out.anchor = raw.anchor;
  if (raw.show === "all" || raw.show === "talking") out.show = raw.show;
  if (["games", "away", "always"].includes(raw.when)) out.when = raw.when;
  if (Number.isFinite(raw.opacity)) out.opacity = Math.min(1, Math.max(0.4, raw.opacity));
  if (OVERLAY_SCALES.includes(raw.scale)) out.scale = raw.scale;
  return out;
}

/** People for the preview in the settings while nobody real is there. */
const OVERLAY_SAMPLE = [
  { id: -1, name: "Du", own: true, talking: false, muted: false, deaf: false, away: false },
  { id: -2, name: "Mara", own: false, talking: true, muted: false, deaf: false, away: false },
  { id: -3, name: "Jonas", own: false, talking: false, muted: true, deaf: false, away: false },
];

/** What the overlay should show right now. `config` lets the settings preview unsaved values. */
function overlayState(config = state.config.ui.overlay) {
  const snap = state.snap;
  const live = snap && (state.status === "connected" || state.status === "reconnecting");
  let members = OVERLAY_SAMPLE;
  let channel = "Dein Channel";
  if (live) {
    channel = channelById(snap.ownChannelId)?.name ?? "";
    members = snap.clients
      .filter((c) => c.channel === snap.ownChannelId && !c.isQuery)
      .map((c) => {
        const own = c.id === snap.ownClientId;
        return {
          id: c.id,
          name: c.name,
          own,
          talking: state.talking.has(c.id),
          // Your own mutes apply at once, before the server has confirmed them.
          muted: own ? state.micMuted : c.inputMuted || !c.inputHardware,
          deaf: own ? state.soundMuted : c.outputMuted || !c.outputHardware,
          away: c.away !== null,
        };
      })
      .sort((a, b) => b.own - a.own);
  }
  return {
    config,
    appearance: state.config.ui.appearance,
    status: live ? state.status : "preview",
    channel,
    members,
    micMuted: state.micMuted,
    soundMuted: state.soundMuted,
  };
}

let overlayPlaced = "";
let overlayPlacing = false;

/**
 * Creates, shows, hides or removes the overlay window as the situation asks.
 * Requests run one after another, and only the latest wish counts.
 */
async function placeOverlay() {
  if (!state.platform.overlay || !state.config || overlayPlacing) return;
  overlayPlacing = true;
  try {
    for (;;) {
      const ov = state.config.ui.overlay;
      const preview = state.overlayPreview;
      const online = state.status === "connected" || state.status === "reconnecting";
      const wanted = ov.enabled && (online || preview);
      const itsTime = ov.when === "always" || (ov.when === "away" ? !state.focused : state.fullscreenApp);
      const visible = wanted && (preview || (!state.overlayHidden && itsTime));
      const wish = { wanted, visible, anchor: ov.anchor, scale: ov.scale };
      const key = JSON.stringify(wish);
      if (key === overlayPlaced) break;
      try {
        await backend.invoke("sync_overlay", wish);
      } catch (error) {
        console.warn("overlay", error);
        break;
      }
      overlayPlaced = key;
    }
  } finally {
    overlayPlacing = false;
  }
}

function pushOverlay(config) {
  if (!state.platform.overlay || !state.config?.ui.overlay.enabled) return;
  backend.emitOverlay?.("overlay-state", overlayState(config));
}

/** Call after anything the overlay shows or depends on has changed. */
function syncOverlay() {
  placeOverlay();
  pushOverlay();
}

/** A short line in the overlay: someone came, left, poked or wrote. */
function overlayNote(kind, name, text) {
  const ov = state.config?.ui.overlay;
  if (!state.platform.overlay || !ov?.enabled || !ov.notify) return;
  backend.emitOverlay?.("overlay-note", { kind, name, text });
}

/** Chat text without TeamSpeak's formatting tags, cut to what fits a note. */
function plainText(text) {
  const plain = String(text).replace(/\[\/?[a-z*]+(?:=[^\]]*)?\]/gi, "").replace(/\s+/g, " ").trim();
  return plain.length > 160 ? `${plain.slice(0, 159)}…` : plain;
}

// ── Chat ───────────────────────────────────────────────────

function conversation(id, title) {
  if (!state.convs.has(id)) state.convs.set(id, { id, title, items: [], unread: 0 });
  return state.convs.get(id);
}

function pushItem(conv, item) {
  conv.items.push({ ...item, at: new Date() });
  if (conv.items.length > 500) conv.items.splice(0, conv.items.length - 500);
  if (conv.id === state.activeConv) {
    renderMessages();
    if (item.kind === "msg" && !item.own && !document.hasFocus()) {
      state.unseen += 1;
      updateTitle();
    }
  } else if (item.kind === "msg") {
    conv.unread += 1;
    renderChatTabs();
    updateTitle();
  }
}

function onChat(msg) {
  let conv;
  if (msg.target.kind === "client") {
    // The engine keys private chats by the other person, also for our own echo.
    const other = clientById(msg.target.clientId);
    conv = conversation(`client:${msg.target.clientId}`, other?.name ?? msg.fromName);
    conv.clientId = msg.target.clientId;
  } else {
    conv = conversation(msg.target.kind);
  }
  pushItem(conv, { kind: "msg", fromId: msg.fromId, name: msg.fromName, own: msg.own, text: msg.text });
  if (!msg.own) overlayNote("message", `${msg.fromName}:`, plainText(msg.text));
  if (!msg.own && msg.target.kind === "client") {
    play("message");
    attention();
    if (conv.id !== state.activeConv) toast(`${msg.fromName}: ${msg.text.slice(0, 120)}`);
  }
}

function onActivity({ kind, name, detail }) {
  const b = `<b>${esc(name)}</b>`;
  switch (kind) {
    case "joinedChannel":
      play("join");
      overlayNote("join", name, "ist dazugekommen");
      return pushItem(conversation("channel"), { kind: "sys", html: `${b} ist dazugekommen` });
    case "leftChannel":
      play("leave");
      overlayNote("leave", name, "ist gegangen");
      return pushItem(conversation("channel"), { kind: "sys", html: `${b} ist gegangen` });
    case "connected": return pushItem(conversation("server"), { kind: "sys", html: `${b} ist online${detail ? ` in ${esc(detail)}` : ""}` });
    case "disconnected": return pushItem(conversation("server"), { kind: "sys", html: `${b} ist offline` });
    case "poke":
      play("poke");
      attention();
      overlayNote("poke", name, detail ? `stupst dich an: ${plainText(detail)}` : "stupst dich an");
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
    box.innerHTML = `<div class="chat-empty">${conv?.id.startsWith("client:") ? "Nur ihr zwei seht, was hier steht." : "Noch nichts geschrieben."}</div>`;
    return;
  }
  // Only follow new messages if the user has not scrolled up to read.
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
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
  const last = conv.items[conv.items.length - 1];
  if (atBottom || last.own || box.dataset.conv !== conv.id) box.scrollTop = box.scrollHeight;
  box.dataset.conv = conv.id;
}

function renderChat() {
  renderChatTabs();
  renderMessages();
  updateTitle();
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

const sent = [];
let sentIndex = -1;

async function sendMessage(text) {
  const conv = state.convs.get(state.activeConv);
  if (!conv || !text.trim()) return;
  sent.push(text);
  if (sent.length > 50) sent.shift();
  sentIndex = -1;
  const target = conv.id.startsWith("client:") ? { kind: "client", clientId: conv.clientId } : { kind: conv.id };
  await call("send_message", { target, text });
}

// ── Links ──────────────────────────────────────────────────

async function openLink(url) {
  const server = parseServerLink(url);
  if (!server) return void call("open_link", { url });
  if (state.status === "connected" || state.status === "connecting") {
    const ok = await confirmDialog({
      title: "Server wechseln?",
      text: `Der Link führt zu ${server.address}${server.channel ? ` (${server.channel})` : ""}. Die aktuelle Verbindung wird dafür getrennt.`,
      confirm: "Wechseln",
    });
    if (!ok) return;
  }
  const bookmark = state.config.bookmarks.find((b) => b.address === server.address);
  await connect({
    address: server.address,
    nickname: server.nickname || bookmark?.nickname || state.config.nickname,
    password: server.password || (bookmark?.hasPassword ? (await call("bookmark_password", { id: bookmark.id })) ?? "" : ""),
    channel: server.channel,
    channelPassword: server.channelPassword,
    bookmarkId: bookmark?.id ?? null,
  });
}

// ── Volume per person ──────────────────────────────────────
//
// How loud someone is for you is kept by the unique id of their identity, so
// it holds on every server and after a restart. The engine only knows the
// people of the running connection; it is told the remembered value the first
// time someone is seen.

function applyVolumes(snap) {
  const stored = state.config.ui.volumes ?? {};
  const seen = new Set();
  for (const c of snap.clients) {
    if (!c.uid || c.id === snap.ownClientId) continue;
    const key = `${c.id}:${c.uid}`;
    seen.add(key);
    if (state.volumesApplied.has(key)) continue;
    state.volumesApplied.add(key);
    const volume = stored[c.uid];
    if (volume === undefined || volume === c.volume) continue;
    c.volume = volume;
    backend.invoke("set_client_volume", { clientId: c.id, volume }).catch(() => {});
  }
  // Client ids are handed out again; whoever left is forgotten here, too.
  for (const key of state.volumesApplied) if (!seen.has(key)) state.volumesApplied.delete(key);
}

/** Keeps the volume chosen for a person, or forgets it once it is back at 100 %. */
function rememberVolume(uid, volume) {
  if (!uid || (state.config.ui.volumes?.[uid] ?? 1) === volume) return;
  updateConfig((config) => {
    const volumes = { ...(config.ui.volumes ?? {}) };
    if (volume === 1) delete volumes[uid];
    else volumes[uid] = volume;
    config.ui.volumes = volumes;
  });
}

// ── Context menu ───────────────────────────────────────────

function closeMenu() { $("menu-root").innerHTML = ""; }

function placeMenu(anchor, at) {
  const menu = $("menu-root").firstElementChild;
  const m = menu.getBoundingClientRect();
  let left, top;
  if (at) {
    left = Math.min(at.x, innerWidth - m.width - 8);
    top = Math.min(at.y, innerHeight - m.height - 8);
  } else {
    // Open beside the anchor, flipped or shifted so it stays inside the window.
    const a = anchor.getBoundingClientRect();
    left = a.right + 8;
    if (left + m.width > innerWidth - 8) left = Math.max(8, a.left - m.width - 8);
    top = Math.min(a.top, innerHeight - m.height - 8);
  }
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

function openClientMenu(clientId, anchor, at) {
  const c = clientById(clientId);
  if (!c) return;
  const own = c.id === state.snap.ownClientId;
  const percent = Math.round(c.volume * 100);
  $("menu-root").innerHTML = `
    <div class="menu" role="menu" data-client-menu="${c.id}">
      <div class="menu-head">${avatarOf(c)}<div><b>${esc(c.name)}</b><span>${esc(own ? "Das bist du" : c.serverGroups.join(", ") || channelById(c.channel)?.name || "")}</span></div></div>
      <button class="menu-item" role="menuitem" data-action="menu-profile">${icon("user")} Profil ansehen</button>
      ${c.dbId ? `<button class="menu-item" role="menuitem" data-action="menu-perms-client">${icon("shield")} Rechte und Ränge</button>` : ""}
      ${own ? `
        <button class="menu-item" role="menuitem" data-action="rename">${icon("enter")} Nickname ändern</button>
        <button class="menu-item" role="menuitem" data-action="toggle-away">${icon("moon")} ${c.away != null ? "Wieder da" : "Als abwesend markieren"}</button>` : `
        <button class="menu-item" role="menuitem" data-action="menu-message">${icon("message")} Nachricht schreiben</button>
        <button class="menu-item" role="menuitem" data-action="menu-poke">${icon("bell")} Anstupsen</button>
        ${c.channel !== state.snap.ownChannelId ? `<button class="menu-item" role="menuitem" data-action="channel" data-id="${c.channel}">${icon("enter")} Zu ${esc(c.name)} wechseln</button>` : ""}
        <div class="menu-sep"></div>
        <div class="menu-slider">
          <label><span>Lautstärke für dich</span><output>${percent} %</output></label>
          <input type="range" min="0" max="200" step="5" value="${percent}" style="--fill:${percent / 2}%" data-input="client-volume" aria-label="Lautstärke von ${esc(c.name)}">
        </div>
        <button class="menu-item" role="menuitem" data-action="menu-mute">${icon(c.volume === 0 ? "sound" : "sound-off")} ${c.volume === 0 ? "Wieder hören" : "Für mich stummschalten"}</button>`}
    </div>`;
  placeMenu(anchor, at);
}

function openChannelMenu(channelId, anchor, at) {
  const ch = channelById(channelId);
  if (!ch || ch.spacer) return;
  const current = ch.id === state.snap.ownChannelId;
  const remembered = ch.hasPassword && state.target && hasChannelPassword(channelKey(state.target.address, channelPath(ch.id)));
  $("menu-root").innerHTML = `
    <div class="menu" role="menu">
      <div class="menu-head">${icon(ch.hasPassword ? "lock" : "channel")}<div><b>${esc(ch.name)}</b><span>${esc(ch.topic ?? (current ? "Hier bist du" : ""))}</span></div></div>
      ${current ? "" : `<button class="menu-item" role="menuitem" data-action="channel" data-id="${ch.id}">${icon("enter")} Beitreten</button>`}
      <button class="menu-item" role="menuitem" data-action="menu-invite" data-id="${ch.id}">${icon("link")} Einladungslink kopieren</button>
      <button class="menu-item" role="menuitem" data-action="menu-perms-channel" data-id="${ch.id}">${icon("shield")} Rechte des Channels</button>
      ${remembered ? `<button class="menu-item" role="menuitem" data-action="menu-forget-password" data-id="${ch.id}">${icon("lock")} Gespeichertes Passwort vergessen</button>` : ""}
    </div>`;
  placeMenu(anchor, at);
}

// ── Profile: who somebody is ───────────────────────────────

function openProfile(clientId) {
  closeMenu();
  const c = clientById(clientId);
  if (!c) return;
  closeModal();
  const own = c.id === state.snap.ownClientId;
  const chip = (g) => `<span class="chip">${rankIcon(g.icon, g.name)}${esc(g.name)}</span>`;
  const groups = (c.serverGroupIds ?? []).map(serverGroup).filter(Boolean);
  const cg = channelGroup(c.channelGroup);
  const badges = (c.badges ?? []).filter((id) => BADGES[id]);
  const channel = channelById(c.channel);
  $("modal-root").innerHTML = `
    <div class="scrim" data-action="modal-dismiss">
      <div class="modal profile" role="dialog" aria-modal="true" aria-label="Profil von ${esc(c.name)}">
        <div class="modal-head"><h3>Profil</h3><button type="button" class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
        <div class="modal-body">
          <div class="profile-top">
            ${avatarOf(c)}
            <div><b>${esc(c.name)}</b><span>${esc(own ? "Das bist du" : channel ? `In ${channel.name}` : "")}</span></div>
          </div>
          ${c.description ? `<p class="profile-text">${esc(c.description)}</p>` : ""}
          <div class="section">Ränge</div>
          <div class="chips">${groups.map(chip).join("") || `<span class="none">Keine</span>`}</div>
          ${c.dbId ? `<div class="row-end"><button class="btn small" data-action="profile-perms" data-id="${c.dbId}">${icon("shield")} Rechte und Ränge</button></div>` : ""}
          ${cg ? `<div class="section">In diesem Channel</div><div class="chips">${chip(cg)}</div>` : ""}
          ${badges.length ? `
          <div class="section">Abzeichen</div>
          <div class="badge-list">${badges.map((id) => `<div><img src="${badgeUrl(id)}" alt="" draggable="false"><span><b>${esc(BADGES[id][0])}</b><small>${esc(BADGES[id][1])}</small></span></div>`).join("")}</div>` : ""}
          <div class="section">Kennung</div>
          <div class="facts">
            ${c.country ? `<div><span>Land</span><b>${esc(c.country)}</b></div>` : ""}
            <div><span>Eindeutige ID</span><b class="mono">${esc(c.uid || "unbekannt")}</b></div>
            <div><span>Datenbank-ID</span><b class="mono">${c.dbId ?? "–"}</b></div>
          </div>
        </div>
      </div>
    </div>`;
}

// ── Modals ─────────────────────────────────────────────────

let modalCleanup = null;
/** Counts dialogs, so one that is still loading notices it has been replaced. */
let modalTicket = 0;

function closeModal() {
  modalTicket += 1;
  modalCleanup?.();
  modalCleanup = null;
  $("modal-root").innerHTML = "";
}

/** The permission editor lives in its own file; this is what it needs from here. */
const permEditor = createPermEditor({
  $, esc, icon, toast, state, backend, me, channelById, serverGroup, channelGroup, rankIcon,
  closeMenu, closeModal, prompt, confirmDialog,
  setModalCleanup: (cleanup) => { modalCleanup = cleanup; },
});

/**
 * Asks for one line of text. Resolves to the text, or `null` if cancelled.
 * With `check` (the label of a checkbox, ticked to begin with) it resolves to
 * `{ value, checked }` instead.
 */
function prompt({ title, text = "", label, value = "", type = "text", confirm = "OK", maxLength = 100, optional = false, check = null }) {
  return new Promise((resolve) => {
    closeModal();
    $("modal-root").innerHTML = `
      <div class="scrim" data-action="modal-dismiss">
        <form class="modal narrow" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
          <div class="modal-body">
            ${text ? `<p>${esc(text)}</p>` : ""}
            <label class="field"><span>${esc(label)}</span><input class="input" name="value" type="${type}" value="${esc(value)}" maxlength="${maxLength}" autocomplete="off"></label>
            ${check ? `<label class="check in-modal"><input type="checkbox" name="check" checked> ${esc(check)}</label>` : ""}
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
      finish(check ? { value: v, checked: form.check.checked } : v);
      closeModal();
    });
    modalCleanup = () => finish(null);
    form.value.focus();
    form.value.select();
  });
}

/** Asks a yes/no question. Resolves to `true` if confirmed. */
function confirmDialog({ title, text, confirm = "OK", danger = false }) {
  return new Promise((resolve) => {
    closeModal();
    $("modal-root").innerHTML = `
      <div class="scrim" data-action="modal-dismiss">
        <form class="modal narrow" role="alertdialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
          <div class="modal-body"><p>${esc(text)}</p></div>
          <div class="modal-foot"><button type="button" class="btn" data-action="modal-close">Abbrechen</button><button type="submit" class="btn ${danger ? "danger" : "primary"}">${esc(confirm)}</button></div>
        </form>
      </div>`;
    const form = $("modal-root").querySelector("form");
    let done = false;
    const finish = (result) => { if (!done) { done = true; resolve(result); } };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      finish(true);
      closeModal();
    });
    modalCleanup = () => finish(false);
    form.querySelector('[type="submit"]').focus();
  });
}

// ── Channel passwords ──────────────────────────────────────
//
// A remembered channel password sits in the system's credential store, like
// the server passwords of bookmarks. The config only lists which channels
// have one, as `address|channel path`, so the interface knows without asking.

const channelKey = (address, path) => `${String(address).trim().toLowerCase()}|${path}`;
const hasChannelPassword = (key) => Boolean(state.config?.ui.channelPasswords?.includes(key));

/** The remembered password for a channel, or `null`. */
async function storedChannelPassword(key) {
  if (!hasChannelPassword(key)) return null;
  try {
    return (await backend.invoke("channel_password", { key })) || null;
  } catch {
    return null;
  }
}

async function rememberChannelPassword(key, password) {
  if ((await call("set_channel_password", { key, password })) === undefined) return;
  if (!hasChannelPassword(key)) await updateConfig((config) => { config.ui.channelPasswords = [...(config.ui.channelPasswords ?? []), key]; });
}

/** Dropping the name from the config also removes the password from the store. */
async function forgetChannelPassword(key) {
  if (!hasChannelPassword(key)) return;
  await updateConfig((config) => { config.ui.channelPasswords = (config.ui.channelPasswords ?? []).filter((k) => k !== key); });
}

/** The join that is under way, until the server says how it went. */
let pendingJoin = null;

async function joinChannel(id, { wrong = false } = {}) {
  closeMenu();
  const ch = channelById(id);
  if (!ch || !state.target || id === state.snap.ownChannelId) return;
  const key = channelKey(state.target.address, channelPath(id));
  let password = null;
  let remember = false;
  let fromStore = false;
  if (ch.hasPassword) {
    const stored = wrong ? null : await storedChannelPassword(key);
    if (stored) {
      password = stored;
      fromStore = true;
    } else {
      const answer = await prompt({
        title: ch.name,
        text: wrong ? "Das gespeicherte Passwort stimmt nicht mehr. Gib bitte das neue ein." : "Dieser Channel ist mit einem Passwort geschützt.",
        label: "Passwort",
        type: "password",
        confirm: "Beitreten",
        check: "Passwort merken",
      });
      if (answer === null) return;
      password = answer.value;
      remember = answer.checked;
    }
  }
  pendingJoin = ch.hasPassword ? { id, key, password, remember, fromStore, at: Date.now() } : null;
  await call("join_channel", { channelId: id, password });
}

/** We arrived: a password that worked may now be kept. */
function joinSucceeded(snap) {
  const join = pendingJoin;
  if (!join || snap.ownChannelId !== join.id) return;
  pendingJoin = null;
  if (join.remember) rememberChannelPassword(join.key, join.password);
}

/**
 * The server refused a join because of the password. If that password came
 * from the store it is outdated: forget it and ask. Returns whether the error
 * is dealt with, so it is not shown a second time.
 */
function joinRefused(message) {
  const join = pendingJoin;
  if (!join || Date.now() - join.at > 15000 || !/password/i.test(String(message))) return false;
  pendingJoin = null;
  if (!join.fromStore) return false;
  forgetChannelPassword(join.key).then(() => joinChannel(join.id, { wrong: true }));
  return true;
}

async function rename() {
  closeMenu();
  const name = await prompt({ title: "Nickname ändern", label: "Nickname (3 bis 30 Zeichen)", value: me()?.name ?? state.config.nickname, maxLength: 30, confirm: "Übernehmen" });
  if (name === null) return;
  if (state.status === "connected") await call("set_nickname", { name });
  await updateConfig((config) => { config.nickname = name.trim(); });
  renderSelf();
}

async function toggleAway() {
  closeMenu();
  const own = me();
  if (!own) return;
  if (own.away != null) return void (await call("set_away", { message: null }));
  const message = await prompt({ title: "Abwesend", text: "Die anderen sehen den Text neben deinem Namen.", label: "Nachricht (optional)", confirm: "Als abwesend markieren", maxLength: 80, optional: true });
  if (message !== null) await call("set_away", { message: message.trim() });
}

/** Creates or edits a bookmark, including its stored password. */
async function editBookmark(id = null) {
  closeModal();
  const existing = id ? state.config.bookmarks.find((b) => b.id === id) : null;
  const b = existing ?? { id: crypto.randomUUID(), name: "", address: "", nickname: null, channel: null, hasPassword: false };
  $("modal-root").innerHTML = `
    <div class="scrim" data-action="modal-dismiss">
      <form class="modal narrow" role="dialog" aria-modal="true" aria-label="Lesezeichen" novalidate>
        <div class="modal-head"><h3>${existing ? "Lesezeichen bearbeiten" : "Neues Lesezeichen"}</h3><button type="button" class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
        <div class="modal-body">
          <div class="form-error" role="alert" hidden></div>
          <label class="field"><span>Serveradresse</span><input class="input" name="address" value="${esc(b.address)}" placeholder="ts.example.org" autocomplete="off" spellcheck="false"></label>
          <label class="field"><span>Name <i>(wie es hier angezeigt wird)</i></span><input class="input" name="name" value="${esc(b.name)}" maxlength="40" autocomplete="off"></label>
          <div class="grid2">
            <label class="field"><span>Nickname <i>(optional)</i></span><input class="input" name="nickname" value="${esc(b.nickname ?? "")}" maxlength="30" placeholder="${esc(state.config.nickname)}" autocomplete="off" spellcheck="false"></label>
            <label class="field"><span>Channel <i>(optional)</i></span><input class="input" name="channel" value="${esc(b.channel ?? "")}" placeholder="Lobby/Unterchannel" autocomplete="off" spellcheck="false"></label>
          </div>
          <label class="field" style="margin-top:14px"><span>Serverpasswort <i>${b.hasPassword ? "(gespeichert – leer lassen, um es zu behalten)" : "(optional)"}</i></span>
            <input class="input" name="password" type="password" autocomplete="new-password" placeholder="${b.hasPassword ? "••••••••" : ""}"></label>
          ${b.hasPassword ? `<label class="check"><input type="checkbox" name="forget"> Gespeichertes Passwort löschen</label>` : ""}
          <p class="hint">${icon("lock")} Passwörter liegen in der Windows-Anmeldeinformationsverwaltung, nicht in der Einstellungsdatei.</p>
        </div>
        <div class="modal-foot"><button type="button" class="btn" data-action="modal-close">Abbrechen</button><button type="submit" class="btn primary">Speichern</button></div>
      </form>
    </div>`;
  const form = $("modal-root").querySelector("form");
  const error = form.querySelector(".form-error");
  form.address.focus();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const address = form.address.value.trim();
    const nickname = form.nickname.value.trim();
    if (!address) {
      error.hidden = false;
      error.textContent = "Bitte eine Serveradresse eingeben.";
      return form.address.focus();
    }
    if (nickname && (nickname.length < 3 || nickname.length > 30)) {
      error.hidden = false;
      error.textContent = "Der Nickname muss 3 bis 30 Zeichen lang sein.";
      return form.nickname.focus();
    }
    let hasPassword = b.hasPassword;
    if (form.forget?.checked) {
      if ((await call("set_bookmark_password", { id: b.id, password: null })) === undefined) return;
      hasPassword = false;
    }
    if (form.password.value) {
      if ((await call("set_bookmark_password", { id: b.id, password: form.password.value })) === undefined) return;
      hasPassword = true;
    }
    const next = {
      ...b,
      address,
      name: form.name.value.trim() || address.replace(/:\d+$/, ""),
      nickname: nickname || null,
      channel: form.channel.value.trim() || null,
      hasPassword,
    };
    const ok = await updateConfig((config) => {
      const i = config.bookmarks.findIndex((x) => x.id === b.id);
      if (i >= 0) config.bookmarks[i] = next;
      else config.bookmarks.push(next);
    });
    if (!ok) return;
    closeModal();
    readForm();
    renderConnect();
  });
}

async function deleteBookmark(id) {
  const b = state.config.bookmarks.find((x) => x.id === id);
  if (!b) return;
  const ok = await confirmDialog({
    title: "Lesezeichen löschen?",
    text: `„${b.name}“ verschwindet aus der Liste${b.hasPassword ? ", das gespeicherte Passwort ebenfalls" : ""}.`,
    confirm: "Löschen",
    danger: true,
  });
  if (!ok) return;
  readForm();
  await updateConfig((config) => {
    config.bookmarks = config.bookmarks.filter((x) => x.id !== id);
    if (config.ui.lastServer?.bookmarkId === id) config.ui.lastServer.bookmarkId = null;
  });
  renderConnect();
}

// ── Settings ───────────────────────────────────────────────

let configQueue = Promise.resolve();

/**
 * Changes the config and saves it. Changes run one after another, each on the
 * latest state, so two of them never overwrite each other. Resolves to `false`
 * if the backend rejected the result.
 */
function updateConfig(change) {
  const run = configQueue.then(async () => {
    const config = structuredClone(state.config);
    change(config);
    try {
      const warning = await backend.invoke("save_config", { config });
      state.config = config;
      configureSounds(config.ui);
      if (warning) toast(warning, "error");
      return true;
    } catch (error) {
      toast(humanizeError(error).text, "error");
      return false;
    }
  });
  configQueue = run;
  return run;
}

/** The hotkeys the settings offer, in order. */
const HOTKEYS = [
  { id: "pushToTalk", title: "Push-to-Talk", text: "Gedrückt halten, um zu sprechen." },
  { id: "toggleMic", title: "Mikrofon an/aus", text: "Schaltet dein Mikrofon stumm oder wieder ein." },
  { id: "toggleSound", title: "Ton an/aus", text: "Du hörst niemanden und bist selbst stumm." },
  { id: "toggleAway", title: "Abwesend", text: "Markiert dich als abwesend oder wieder da." },
  { id: "toggleOverlay", title: "Overlay ein/aus", text: "Blendet das Overlay im Spiel aus oder wieder ein." },
];

/** The ones that make sense on this system. */
const hotkeyList = () => HOTKEYS.filter((hk) => hk.id !== "toggleOverlay" || state.platform.overlay);

const getBinding = (draft, id) => (id === "pushToTalk" ? draft.audio.pttKey : draft.hotkeys[id]) ?? null;
function setBinding(draft, id, value) {
  if (id === "pushToTalk") draft.audio.pttKey = value;
  else draft.hotkeys[id] = value;
}

async function openSettings(page = "audio") {
  closeMenu();
  closeModal();
  // Listing the devices takes a moment. If the settings are asked for again in
  // that time (a double click), only the last request may go on: two of them
  // would each listen for clicks, and every hotkey recording would cancel itself.
  const ticket = modalTicket;
  const devices = (await call("list_devices")) ?? { inputs: [], outputs: [] };
  if (ticket !== modalTicket) return;
  const draft = structuredClone(state.config);
  const a = draft.audio;
  const hook = state.platform.hookHotkeys;
  /** The hotkey being recorded, if any. */
  let capturing = null;
  /** The modifier pressed first while recording inside the window. */
  let loneModifier = null;
  /** Lets the window's own key event step in if the system-wide hook stays silent. */
  let captureFallback = 0;
  // Without a connection the settings open the microphone themselves, so the
  // meter and the voice-activation threshold can be set up beforehand.
  const micTest = state.status !== "connected";
  if (micTest) backend.invoke("start_mic_test").catch(() => {});
  /** "Hear yourself" is running. */
  let loopback = false;
  const setLoopback = (on) => {
    if (loopback === on) return;
    loopback = on;
    backend.invoke("set_loopback", { on }).catch(() => {});
  };

  const deviceOptions = (list, selected) => {
    const known = list.some((d) => d.id === selected);
    return `<option value="">Systemstandard</option>`
      + list.map((d) => `<option value="${esc(d.id)}" ${d.id === selected ? "selected" : ""}>${esc(d.name)}</option>`).join("")
      + (selected && !known ? `<option value="${esc(selected)}" selected>Nicht angeschlossen</option>` : "");
  };
  const pct = (v) => `${Math.round(v * 100)} %`;

  const keyRow = (hk) => {
    const value = getBinding(draft, hk.id);
    const listening = capturing === hk.id;
    const inactive = hk.id === "pushToTalk" && a.mode !== "pushToTalk";
    return `
      <div class="row hk-row${inactive ? " inactive" : ""}">
        <div><b>${esc(hk.title)}</b><small>${inactive ? `Wirkt, sobald du oben „Push-to-Talk“ wählst.` : esc(hk.text)}</small></div>
        <div class="hk-keys">
          <button class="keycap${listening ? " listening" : ""}${value ? "" : " empty"}" data-action="capture" data-hk="${hk.id}">${listening ? "Taste drücken …" : esc(value ? keyLabel(value) : "Festlegen")}</button>
          ${value && !listening ? `<button class="icon-btn clear-key" data-action="clear-key" data-hk="${hk.id}" title="Entfernen" aria-label="${esc(hk.title)}: Taste entfernen">${icon("x")}</button>` : `<span class="clear-key"></span>`}
        </div>
      </div>`;
  };

  const audioPage = () => `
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
        <small>Sprich normal: Der Balken wird grün, sobald du gesendet wirst. In Pausen sollte er grau bleiben.</small>
      </div>` : `
      <div class="slider-row">
        <label><span>Pegel</span></label>
        <div class="meter big"><i></i></div>
      </div>`}
    ${a.mode === "pushToTalk" ? keyRow(HOTKEYS[0]) : ""}
    <div class="row" style="margin-top:12px">
      <div><b>Hör dich selbst</b><small>Spielt dein Mikrofon so ab, wie die anderen dich hören: mit Verstärkung, Rauschunterdrückung und ${a.mode === "pushToTalk" ? "nur, solange du die Taste hältst" : a.mode === "voiceActivity" ? "Sendeschwelle" : "ohne Pause"}. Am besten mit Kopfhörern, sonst pfeift es.${loopback && state.micMuted ? " <b>Dein Mikrofon ist gerade stumm.</b>" : loopback && !micTest ? " Die anderen im Channel hören dich dabei wie gewohnt." : ""}</small></div>
      <button class="switch" role="switch" aria-checked="${loopback}" data-action="toggle-loopback" aria-label="Hör dich selbst"></button>
    </div>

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
    </div>`;

  const hotkeyPage = () => `
    <div class="section">Überall, auch im Spiel</div>
    ${hotkeyList().map(keyRow).join("")}
    <div class="note">${hook
      ? "Klick auf ein Feld und drück die Taste oder Kombination – Maustasten 3 bis 5 gehen auch. Esc bricht ab, Entf entfernt die Belegung. Andere Programme bekommen die Taste weiterhin mit."
      : "Klick auf ein Feld und drück die Taste oder Kombination. Esc bricht ab, Entf entfernt die Belegung. Die Tasten gelten, solange du verbunden bist."}</div>
    <div class="section">Im Nachhall-Fenster</div>
    <div class="shortcut-list">
      <div><span>Mikrofon an/aus</span><kbd>Strg + M</kbd></div>
      <div><span>Ton an/aus</span><kbd>Strg + Umschalt + M</kbd></div>
      <div><span>Einstellungen</span><kbd>Strg + ,</kbd></div>
      <div><span>Channel oder Person suchen</span><kbd>Strg + F</kbd></div>
      <div><span>Chat schreiben</span><kbd>Strg + Enter</kbd></div>
    </div>`;

  const generalPage = () => {
    const last = draft.ui.lastServer;
    return `
    <div class="section">Start</div>
    <div class="row">
      <div><b>Automatisch verbinden</b><small>${last ? `Beim Start direkt zu ${esc(last.address)}${last.channel ? ` (${esc(last.channel)})` : ""}.` : "Beim Start direkt zum zuletzt genutzten Server."}</small></div>
      <button class="switch" role="switch" aria-checked="${draft.ui.autoConnect}" data-action="toggle-autoconnect" aria-label="Automatisch verbinden"></button>
    </div>
    ${state.platform.tray ? `
    <div class="row">
      <div><b>Im Hintergrund weiterlaufen</b><small>Schließt du das Fenster, während du verbunden bist, bleibt Nachhall als Symbol neben der Uhr. Ein Klick darauf holt das Fenster zurück, ein Rechtsklick bietet „Beenden“.</small></div>
      <button class="switch" role="switch" aria-checked="${draft.ui.closeToTray !== false}" data-action="toggle-tray" aria-label="Im Hintergrund weiterlaufen"></button>
    </div>` : ""}
    <div class="section">Töne</div>
    <div class="row">
      <div><b>Hinweistöne</b><small>Wenn jemand kommt oder geht, dich anstupst oder anschreibt, und beim Stummschalten.</small></div>
      <button class="switch" role="switch" aria-checked="${draft.ui.sounds}" data-action="toggle-sounds" aria-label="Hinweistöne"></button>
    </div>
    ${draft.ui.sounds ? `
    <div class="slider-row">
      <label><span>Lautstärke der Töne</span><output>${pct(draft.ui.soundVolume)}</output></label>
      <input type="range" min="0" max="100" step="5" value="${Math.round(draft.ui.soundVolume * 100)}" style="--fill:${draft.ui.soundVolume * 100}%" data-range="soundVolume" aria-label="Lautstärke der Töne">
    </div>
    <div class="sound-test">
      ${[["join", "Kommt"], ["leave", "Geht"], ["poke", "Anstupser"], ["message", "Nachricht"], ["micOff", "Stumm"]].map(([s, label]) =>
        `<button class="btn small" data-sound="${s}">${icon("sound")} ${label}</button>`).join("")}
    </div>` : ""}
    <div class="section">Über</div>
    <div class="about">${versionLine() || "Nachhall"}</div>`;
  };

  draft.ui.appearance = normalizeAppearance(draft.ui.appearance);
  const seg = (key, options, wide = false) => `
    <div class="seg${wide ? " wide" : ""}" role="radiogroup">
      ${options.map(([value, label]) => {
        const on = draft.ui.appearance[key] === value;
        return `<button role="radio" aria-checked="${on}" class="${on ? "active" : ""}" data-ap="${key}" data-value="${value}">${label}</button>`;
      }).join("")}
    </div>`;
  const appearancePage = () => {
    const ap = draft.ui.appearance;
    const swatch = (a) => {
      const on = ap.accent === a.id;
      const color = a.mono ? "" : ` style="--sw:oklch(${a.l} ${a.c} ${a.h})"`;
      return `<button class="swatch${a.mono ? " mono" : ""}" role="radio" aria-checked="${on}" data-ap="accent" data-value="${a.id}" title="${a.label}" aria-label="${a.label}"${color}></button>`;
    };
    const custom = customAccent(ap.hue);
    const accentName = ap.accent === "custom" ? "Eigener Farbton" : accentOf(ap).label;
    return `
    <div class="section">Farben</div>
    <div class="row">
      <div><b>Farbschema</b><small>„System“ folgt der Einstellung von ${state.platform.os === "macos" ? "macOS" : state.platform.os === "linux" ? "deinem Desktop" : "Windows"}.</small></div>
      ${seg("mode", [["system", "System"], ["light", "Hell"], ["dark", "Dunkel"]])}
    </div>
    ${ap.mode === "light" ? "" : `
    <div class="row">
      <div><b>Tiefes Schwarz</b><small>Macht das dunkle Schema fast schwarz, gut für OLED-Bildschirme.</small></div>
      <button class="switch" role="switch" aria-checked="${ap.black}" data-action="toggle-black" aria-label="Tiefes Schwarz"></button>
    </div>`}
    <div class="row">
      <div><b>Grundton</b><small>Die Färbung der grauen Flächen.</small></div>
      ${seg("tint", [["graphit", "Kühl"], ["neutral", "Neutral"], ["sand", "Warm"]])}
    </div>
    <div class="row"><div><b>Akzentfarbe</b><small>${esc(accentName)}</small></div></div>
    <div class="swatches" role="radiogroup" aria-label="Akzentfarbe">
      ${ACCENTS.map(swatch).join("")}
      <button class="swatch custom" role="radio" aria-checked="${ap.accent === "custom"}" data-ap="accent" data-value="custom" title="Eigener Farbton" aria-label="Eigener Farbton"></button>
    </div>
    ${ap.accent === "custom" ? `
    <div class="hue-row">
      <input type="range" min="0" max="359" value="${ap.hue}" data-hue aria-label="Farbton der Akzentfarbe" style="--accent:oklch(${custom.l} ${custom.c} ${custom.h})">
    </div>` : ""}

    <div class="section">Schrift und Größe</div>
    <div class="row">
      <div><b>Schrift</b><small>Nachhall setzt Namen und Überschriften in einer DIN-Schrift.</small></div>
      ${seg("font", [["nachhall", "Nachhall"], ["system", "System"], ["geist", "Geist"]])}
    </div>
    <div class="row">
      <div><b>Größe</b><small>Vergrößert oder verkleinert die ganze Oberfläche.</small></div>
      <div class="seg" role="radiogroup">
        ${SCALES.map((s) => `<button role="radio" aria-checked="${ap.scale === s}" class="${ap.scale === s ? "active" : ""}" data-ap="scale" data-value="${s}">${Math.round(s * 100)} %</button>`).join("")}
      </div>
    </div>
    <div class="row">
      <div><b>Dichte</b><small>Wie viel Platz Zeilen und Listen bekommen.</small></div>
      ${seg("density", [["compact", "Kompakt"], ["normal", "Normal"], ["roomy", "Luftig"]])}
    </div>
    <div class="row">
      <div><b>Ecken</b><small>Gilt auch für die Avatare.</small></div>
      ${seg("radius", [["sharp", "Eckig"], ["soft", "Sanft"], ["round", "Rund"]])}
    </div>

    <div class="section">Dein Channel</div>
    <div class="row">
      <div><b>Ansicht</b><small>Die Leute in deinem Channel als Kacheln oder als Liste mit Signallampe.</small></div>
      ${seg("stage", [["tiles", "Kacheln"], ["list", "Liste"]])}
    </div>
    <div class="row">
      <div><b>Animationen</b><small>Die Echo-Ringe beim Sprechen und das Einblenden von Fenstern.</small></div>
      <button class="switch" role="switch" aria-checked="${ap.motion}" data-action="toggle-motion" aria-label="Animationen"></button>
    </div>
    <div class="row-end"><button class="btn small" data-action="appearance-reset">Aussehen zurücksetzen</button></div>`;
  };
  const setAppearance = (change) => {
    change(draft.ui.appearance);
    draft.ui.appearance = applyAppearance(draft.ui.appearance);
    layoutStage();
    render();
    commit();
  };

  draft.ui.overlay = normalizeOverlay(draft.ui.overlay);
  const overlayPage = () => {
    const ov = draft.ui.overlay;
    const pick = (key, options) => `
      <div class="seg" role="radiogroup">
        ${options.map(([value, label]) => `<button role="radio" aria-checked="${ov[key] === value}" class="${ov[key] === value ? "active" : ""}" data-ov="${key}" data-value="${value}">${label}</button>`).join("")}
      </div>`;
    // A little screen: each cell is the corner or edge the overlay goes to.
    const cells = ["tl", "tc", "tr", "ml", "", "mr", "bl", "bc", "br"].map((id) => id
      ? `<button class="anchor a-${id}" role="radio" aria-checked="${ov.anchor === id}" data-ov="anchor" data-value="${id}" title="${OVERLAY_ANCHOR_NAMES[id]}" aria-label="${OVERLAY_ANCHOR_NAMES[id]}"></button>`
      : `<span></span>`).join("");
    return `
    <div class="section">Im Spiel</div>
    <div class="row">
      <div><b>Overlay anzeigen</b><small>Zeigt über dem Spiel, wer in deinem Channel ist und wer gerade spricht.</small></div>
      <button class="switch" role="switch" aria-checked="${ov.enabled}" data-action="toggle-overlay" aria-label="Overlay anzeigen"></button>
    </div>
    ${ov.enabled ? `
    <div class="row">
      <div><b>Position</b><small>${OVERLAY_ANCHOR_NAMES[ov.anchor]} auf dem Hauptbildschirm. Solange diese Seite offen ist, siehst du das Overlay dort zur Probe.</small></div>
      <div class="anchor-grid" role="radiogroup" aria-label="Position des Overlays">${cells}</div>
    </div>
    <div class="row">
      <div><b>Wann es zu sehen ist</b><small>${{
        games: "Solange ein Programm im Vollbild vorn ist, auch im randlosen Vollbild.",
        away: "Immer, wenn das Nachhall-Fenster nicht vorn ist.",
        always: "Durchgehend, auch über Nachhall selbst.",
      }[ov.when]}</small></div>
      ${pick("when", [["games", "Im Spiel"], ["away", "Im Hintergrund"], ["always", "Immer"]])}
    </div>
    <div class="row">
      <div><b>Wer zu sehen ist</b><small>${ov.show === "all" ? "Alle in deinem Channel; wer spricht, leuchtet auf." : "Nur wer gerade spricht – sonst bleibt der Bildschirm frei."}</small></div>
      ${pick("show", [["all", "Alle im Channel"], ["talking", "Nur wer spricht"]])}
    </div>
    <div class="row">
      <div><b>Hinweise</b><small>Kurze Zeile, wenn jemand kommt, geht, dich anstupst oder schreibt.</small></div>
      <button class="switch" role="switch" aria-checked="${ov.notify}" data-action="toggle-overlay-notify" aria-label="Hinweise im Overlay"></button>
    </div>

    <div class="section">Darstellung</div>
    <div class="row">
      <div><b>Größe</b><small>Akzentfarbe, Schrift und Ecken kommen aus „Aussehen“.</small></div>
      <div class="seg" role="radiogroup">
        ${OVERLAY_SCALES.map((s) => `<button role="radio" aria-checked="${ov.scale === s}" class="${ov.scale === s ? "active" : ""}" data-ov="scale" data-value="${s}">${Math.round(s * 100)} %</button>`).join("")}
      </div>
    </div>
    <div class="slider-row">
      <label><span>Deckkraft des Hintergrunds</span><output>${pct(ov.opacity)}</output></label>
      <input type="range" min="40" max="100" step="2" value="${Math.round(ov.opacity * 100)}" style="--fill:${(ov.opacity - 0.4) / 0.6 * 100}%" data-range="overlayOpacity" aria-label="Deckkraft des Overlays">
    </div>

    <div class="section">Tastenkürzel</div>
    ${keyRow(HOTKEYS.find((hk) => hk.id === "toggleOverlay"))}
    <div class="note">Das Overlay ist ein eigenes Fenster über dem Spiel und greift nicht ins Spiel ein, Anti-Cheat hat damit nichts zu tun. Dafür muss das Spiel im randlosen Vollbild („Borderless“) oder im Fenster laufen. Über exklusivem Vollbild ist es nicht zu sehen.</div>` : ""}`;
  };
  const setOverlay = (change) => {
    change(draft.ui.overlay);
    render();
    commit();
  };

  /** While an identity is being taken over, its buttons wait. */
  let importing = false;
  const identityCard = (f) => {
    const current = f.uid === state.identity?.uid;
    const title = f.nickname ? (f.name && f.name !== f.nickname ? `${f.nickname} (${f.name})` : f.nickname) : f.name || "Ohne Namen";
    return `
      <div class="id-card${current ? " current" : ""}">
        ${avatar(f.nickname || f.name || "?")}
        <div class="id-main">
          <b>${esc(title)}</b>
          <code title="Eindeutige ID (UID)">${esc(f.uid)}</code>
          <span class="id-tags"><i>${esc(f.source)}</i>${f.isDefault ? "<i>Standard in TeamSpeak</i>" : ""}<i>Stufe ${f.level}</i></span>
        </div>
        ${current
          ? `<span class="id-in-use">In Nachhall aktiv</span>`
          : `<button class="btn small primary" data-action="identity-use" data-uid="${esc(f.uid)}" ${importing ? "disabled" : ""}>Übernehmen</button>`}
      </div>`;
  };
  const identityPage = () => {
    const found = state.tsIdentities;
    return `
    <div class="section">In Nachhall</div>
    <p class="page-text">Server erkennen dich an deiner Identität, nicht am Nickname. Nutzt Nachhall dieselbe wie TeamSpeak, behältst du deine Servergruppen und Rechte – für den Server bist du derselbe.</p>
    ${state.identity ? `
      <div class="id-card mine">
        ${icon("id", "id-icon")}
        <div class="id-main"><b>Aktuelle Identität</b><code>${esc(state.identity.uid)}</code><span class="id-tags"><i>Stufe ${state.identity.level}</i></span></div>
      </div>` : `<p class="page-text">Wird geladen …</p>`}
    <div class="section">Aus TeamSpeak übernehmen</div>
    ${found === null ? `<p class="page-text"><span class="spinner inline"></span> Suche nach TeamSpeak …</p>`
      : found.length ? found.map(identityCard).join("")
      : `<p class="page-text">Auf diesem PC wurde kein TeamSpeak mit Identitäten gefunden. Du kannst sie unten aus einem Export einfügen.</p>`}
    <div class="section">Oder aus einem Export</div>
    <p class="page-text">In TeamSpeak unter Identitäten „Exportieren“ wählen und den Inhalt der Datei (oder die Zeile mit „…V…“) hier einfügen.</p>
    <textarea class="input area" data-id-text rows="3" spellcheck="false" autocomplete="off" placeholder='identity="123V…"'></textarea>
    <div class="row-end"><button class="btn small" data-action="identity-paste" ${importing ? "disabled" : ""}>Einfügen und übernehmen</button></div>
    <p class="hint">${icon("lock")} Die bisherige Nachhall-Identität wird vorher als Sicherung abgelegt. Der Schlüssel verlässt deinen PC nicht.</p>`;
  };
  const loadIdentities = async () => {
    const [current, found] = await Promise.all([call("current_identity"), call("teamspeak_identities")]);
    if (current) state.identity = current;
    state.tsIdentities = found ?? [];
    if (page === "identity") render();
  };
  const useIdentity = async (args) => {
    importing = true;
    render();
    const result = await importIdentity(args);
    importing = false;
    if (result) draft.nickname = state.config.nickname;
    render();
  };

  const pages = [
    ["audio", "Audio", "sliders", audioPage], ["hotkeys", "Tastenkürzel", "keyboard", hotkeyPage], ["appearance", "Aussehen", "palette", appearancePage],
    ...(state.platform.overlay ? [["overlay", "Overlay", "layers", overlayPage]] : []),
    ["identity", "Identität", "id", identityPage], ["general", "Allgemein", "settings", generalPage],
  ];
  let shownPage = null;
  const render = () => {
    // The overlay shows itself for as long as its settings are open.
    if (page !== "audio") setLoopback(false);
    const preview = page === "overlay";
    if (state.overlayPreview !== preview) {
      state.overlayPreview = preview;
      syncOverlay();
    }
    const tabs = pages.map(([id, label, ic]) => `<button role="tab" aria-selected="${page === id}" class="${page === id ? "active" : ""}" data-page="${id}">${icon(ic)} ${label}</button>`).join("");
    const [, title, , draw] = pages.find(([id]) => id === page) ?? pages[0];
    const body = draw();
    const modal = $("modal-root").querySelector(".modal.settings");
    if (!modal) {
      $("modal-root").innerHTML = `
        <div class="scrim" data-action="modal-dismiss">
          <div class="modal settings" role="dialog" aria-modal="true" aria-label="Einstellungen">
            <aside class="settings-nav">
              <h3>Einstellungen</h3>
              <nav class="settings-tabs" role="tablist">${tabs}</nav>
            </aside>
            <div class="settings-main">
              <div class="modal-head"><h3 class="settings-title">${title}</h3><button class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>
              <div class="modal-body">${body}</div>
            </div>
          </div>
        </div>`;
    } else {
      // Only the content changes, so the dialog does not replay its entrance.
      const box = modal.querySelector(".modal-body");
      const scroll = shownPage === page ? box.scrollTop : 0;
      modal.querySelector(".settings-tabs").innerHTML = tabs;
      modal.querySelector(".settings-title").textContent = title;
      box.innerHTML = body;
      box.scrollTop = scroll;
    }
    shownPage = page;
  };

  // Settings only change their own parts of the config, so a save from
  // elsewhere (e.g. the last server) is never overwritten.
  const commit = async () => {
    const snapshot = structuredClone(draft);
    await updateConfig((config) => {
      config.audio = snapshot.audio;
      config.hotkeys = snapshot.hotkeys;
      config.ui.sounds = snapshot.ui.sounds;
      config.ui.soundVolume = snapshot.ui.soundVolume;
      config.ui.autoConnect = snapshot.ui.autoConnect;
      config.ui.closeToTray = snapshot.ui.closeToTray;
      config.ui.appearance = snapshot.ui.appearance;
      config.ui.overlay = snapshot.ui.overlay;
    });
    syncOverlay();
    if ($("app").dataset.view === "session") renderSelf();
    else renderMutes();
  };

  /** Stores a recorded key, taking it away from any other action that had it. */
  const finishCapture = (result) => {
    const id = capturing;
    capturing = null;
    loneModifier = null;
    clearTimeout(captureFallback);
    if (!id) return;
    if (result.result === "bound") {
      const other = HOTKEYS.find((hk) => hk.id !== id && getBinding(draft, hk.id) === result.binding);
      if (other) {
        setBinding(draft, other.id, null);
        toast(`${keyLabel(result.binding)} war für „${other.title}“ belegt und gilt jetzt hier.`);
      }
      setBinding(draft, id, result.binding);
    } else if (result.result === "cleared") {
      setBinding(draft, id, null);
    } else if (result.result === "timedOut") {
      toast("Es wurde keine Taste gedrückt. Klick das Feld noch einmal an, um es erneut zu versuchen.");
    }
    render();
    if (result.result === "bound" || result.result === "cleared") commit();
  };

  /**
   * A key seen by the window itself while recording. Without the hook that is
   * the recording. With it, the hook normally reports the same key first; only
   * if it stays silent (Windows can drop a hook without telling) does this count.
   */
  const settleCapture = (result) => {
    if (!hook) return finishCapture(result);
    const id = capturing;
    clearTimeout(captureFallback);
    captureFallback = setTimeout(() => {
      if (capturing !== id) return;
      finishCapture(result);
      backend.invoke("cancel_hotkey_capture").catch(() => {});
    }, 350);
  };

  const startCapture = async (id) => {
    if (capturing) {
      const same = capturing === id;
      if (hook) backend.invoke("cancel_hotkey_capture").catch(() => {});
      capturing = null;
      clearTimeout(captureFallback);
      render();
      if (same) return;
    }
    loneModifier = null;
    capturing = id;
    render();
    if (!hook) return; // The window's key handler records instead.
    let result;
    try {
      result = await backend.invoke("capture_hotkey");
    } catch {
      result = { result: "cancelled" };
    }
    if (capturing === id) finishCapture(result);
  };

  const onKey = (e) => {
    if (!capturing) return;
    // While recording, keys belong to the recorder: Esc must not close the dialog.
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (isModifierCode(e.code)) {
      loneModifier ??= e.code;
      return;
    }
    const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
    if (plain && e.code === "Escape") settleCapture({ result: "cancelled" });
    else if (plain && (e.code === "Backspace" || e.code === "Delete")) settleCapture({ result: "cleared" });
    else settleCapture({ result: "bound", binding: bindingFromEvent(e) });
  };
  const onKeyUp = (e) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (loneModifier === e.code) settleCapture({ result: "bound", binding: e.code });
  };
  const onClick = (e) => {
    const target = e.target;
    const pageId = target.closest("[data-page]")?.dataset.page;
    const mode = target.closest("[data-mode]")?.dataset.mode;
    const sound = target.closest("[data-sound]")?.dataset.sound;
    const action = target.closest("[data-action]")?.dataset.action;
    const look = target.closest("[data-ap]")?.dataset;
    const over = target.closest("[data-ov]")?.dataset;
    if (look) {
      setAppearance((ap) => { ap[look.ap] = look.ap === "scale" ? Number(look.value) : look.value; });
    } else if (over) {
      setOverlay((ov) => { ov[over.ov] = over.ov === "scale" ? Number(over.value) : over.value; });
    } else if (action === "toggle-overlay") {
      setOverlay((ov) => { ov.enabled = !ov.enabled; });
    } else if (action === "toggle-overlay-notify") {
      setOverlay((ov) => { ov.notify = !ov.notify; });
    } else if (action === "toggle-black") {
      setAppearance((ap) => { ap.black = !ap.black; });
    } else if (action === "toggle-motion") {
      setAppearance((ap) => { ap.motion = !ap.motion; });
    } else if (action === "appearance-reset") {
      setAppearance((ap) => { Object.assign(ap, DEFAULT_APPEARANCE); });
    } else if (pageId && pageId !== page) {
      if (capturing) startCapture(capturing);
      page = pageId;
      render();
    } else if (mode) {
      a.mode = mode;
      render();
      commit();
    } else if (sound) {
      play(sound, { force: true });
    } else if (action === "toggle-denoise") {
      a.denoise = !a.denoise;
      render();
      commit();
    } else if (action === "toggle-sounds") {
      draft.ui.sounds = !draft.ui.sounds;
      render();
      commit();
    } else if (action === "toggle-loopback") {
      setLoopback(!loopback);
      render();
    } else if (action === "toggle-tray") {
      draft.ui.closeToTray = draft.ui.closeToTray === false;
      render();
      commit();
    } else if (action === "toggle-autoconnect") {
      draft.ui.autoConnect = !draft.ui.autoConnect;
      render();
      commit();
    } else if (action === "capture") {
      startCapture(target.closest("[data-hk]").dataset.hk);
    } else if (action === "clear-key") {
      setBinding(draft, target.closest("[data-hk]").dataset.hk, null);
      render();
      commit();
    } else if (action === "identity-use" && !importing) {
      useIdentity({ uid: target.closest("[data-uid]").dataset.uid });
    } else if (action === "identity-paste" && !importing) {
      const text = $("modal-root").querySelector("[data-id-text]")?.value ?? "";
      if (text.trim()) useIdentity({ text });
    }
  };
  const readRange = (el) => {
    const key = el.dataset.range;
    const v = Number(el.value) / 100;
    if (key === "soundVolume") draft.ui.soundVolume = v;
    else if (key === "overlayOpacity") draft.ui.overlay.opacity = v;
    // The threshold slider is perceptual (square-root scale), like the meter.
    else a[key] = key === "vadThreshold" ? v * v : v;
    const [min, max] = [Number(el.min), Number(el.max)];
    el.style.setProperty("--fill", `${((Number(el.value) - min) / (max - min)) * 100}%`);
    el.closest(".slider-row").querySelector("output").textContent = pct(v);
  };
  const onInput = (e) => {
    if (e.target.dataset?.hue !== undefined) {
      // Live while dragging; saved when the slider is let go.
      draft.ui.appearance.hue = Number(e.target.value);
      draft.ui.appearance = applyAppearance(draft.ui.appearance);
      const c = customAccent(draft.ui.appearance.hue);
      e.target.style.setProperty("--accent", `oklch(${c.l} ${c.c} ${c.h})`);
      return;
    }
    if (!e.target.dataset?.range) return;
    readRange(e.target);
    // Live while dragging; saved when the slider is let go.
    if (e.target.dataset.range === "overlayOpacity") pushOverlay(draft.ui.overlay);
    else if (e.target.dataset.range !== "soundVolume") backend.invoke("preview_audio", { audio: a }).catch(() => {});
  };
  const onChange = (e) => {
    if (e.target.dataset?.hue !== undefined) draft.ui.appearance.hue = Number(e.target.value);
    else if (e.target.dataset?.set) a[e.target.dataset.set] = e.target.value || null;
    else if (e.target.dataset?.range) {
      readRange(e.target);
      if (e.target.dataset.range === "soundVolume") {
        configureSounds(draft.ui);
        play("join", { force: true });
      }
    } else return;
    commit();
  };

  const root = $("modal-root");
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKeyUp, true);
  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("change", onChange);
  modalCleanup = () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKeyUp, true);
    root.removeEventListener("click", onClick);
    root.removeEventListener("input", onInput);
    root.removeEventListener("change", onChange);
    clearTimeout(captureFallback);
    if (capturing && hook) backend.invoke("cancel_hotkey_capture").catch(() => {});
    if (state.overlayPreview) {
      state.overlayPreview = false;
      syncOverlay();
    }
    setLoopback(false);
    if (micTest) backend.invoke("stop_mic_test").catch(() => {});
    // Drop any slider preview that was never committed.
    backend.invoke("preview_audio", { audio: state.config.audio }).catch(() => {});
  };
  render();
  loadIdentities();
}

/** Takes over a TeamSpeak identity (by UID or pasted) and, with it, its nickname. */
async function importIdentity({ uid = null, text = null }) {
  const result = await call("import_identity", { uid, text });
  if (!result) return null;
  state.identity = { uid: result.uid, level: result.level };
  let note = "";
  const nick = result.nickname?.trim();
  if (nick && nick !== state.config.nickname && nick.length >= 3 && nick.length <= 30) {
    if (await updateConfig((config) => { config.nickname = nick; })) {
      state.form.nickname = nick;
      note = ` Dein Nickname ist jetzt „${nick}“.`;
    }
  }
  const later = state.status === "connected" ? " Gilt ab der nächsten Verbindung." : "";
  toast(`Identität übernommen – deine Server erkennen dich jetzt wie in TeamSpeak.${note}${later}`);
  if ($("app").dataset.view === "connect") {
    readForm();
    renderConnect();
  }
  return result;
}

/** On the connect screen: offers the TeamSpeak identity if Nachhall uses a different one. */
function identityHint() {
  const found = state.tsIdentities;
  if (!found?.length || !state.identity || state.config.ui.identityHintDismissed) return "";
  if (found.some((f) => f.uid === state.identity.uid)) return "";
  const best = found.find((f) => f.isDefault) ?? found[0];
  return `
    <div class="id-hint" role="note">
      ${icon("id", "id-icon")}
      <div class="id-hint-text"><b>Deine TeamSpeak-Identität übernehmen?</b>
        <span>Dann erkennen dich deine Server wieder, mit Gruppen und Rechten${best.nickname ? ` – als ${esc(best.nickname)}` : ""}.</span></div>
      <div class="id-hint-actions">
        <button type="button" class="btn small" data-action="identity-hint-no">Nein danke</button>
        <button type="button" class="btn small primary" data-action="identity-hint-yes" data-uid="${esc(best.uid)}">Übernehmen</button>
      </div>
    </div>`;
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
  "open-link": (el) => openLink(el.dataset.url),
  "copy-invite": () => copyInvite(),
  "menu-invite": (el) => {
    closeMenu();
    copyInvite(Number(el.dataset.id));
  },
  "menu-forget-password": async (el) => {
    closeMenu();
    const id = Number(el.dataset.id);
    if (!state.target || !channelById(id)) return;
    await forgetChannelPassword(channelKey(state.target.address, channelPath(id)));
    toast(`Das Passwort für „${channelById(id).name}“ ist vergessen.`);
  },
  bookmark: (el) => {
    const b = state.config.bookmarks.find((x) => x.id === el.dataset.id);
    if (b && state.status !== "connecting") connectBookmark(b);
  },
  "bookmark-new": () => editBookmark(),
  "bookmark-edit": (el) => editBookmark(el.dataset.id),
  "bookmark-del": (el) => deleteBookmark(el.dataset.id),
  "identity-hint-yes": (el) => importIdentity({ uid: el.dataset.uid }),
  "identity-hint-no": async () => {
    readForm();
    await updateConfig((config) => { config.ui.identityHintDismissed = true; });
    renderConnect();
    toast("Alles klar. Du findest das jederzeit unter Einstellungen → Identität.");
  },
  "menu-profile": () => openProfile(menuClient()),
  perms: () => permEditor.open(),
  "menu-perms-client": () => {
    const c = clientById(menuClient());
    if (c?.dbId) permEditor.open({ kind: "client", id: c.dbId }, "ranks");
  },
  "menu-perms-channel": (el) => permEditor.open({ kind: "channel", id: Number(el.dataset.id) }),
  "profile-perms": (el) => permEditor.open({ kind: "client", id: Number(el.dataset.id) }, "ranks"),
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
    if (!c) return;
    const volume = c.volume === 0 ? 1 : 0;
    if ((await call("set_client_volume", { clientId: c.id, volume })) !== undefined) rememberVolume(c.uid, volume);
  },
};

const menuClient = () => Number($("menu-root").firstElementChild?.dataset.clientMenu);

document.addEventListener("click", (e) => {
  if (!e.target.closest(".menu")) closeMenu();
  // The innermost element with an action wins (e.g. the delete button inside a bookmark).
  const el = e.target.closest("[data-action]");
  if (!el) return;
  if (el.tagName === "A") e.preventDefault();
  const run = actions[el.dataset.action];
  if (run) {
    e.stopPropagation();
    run(el, e);
  }
});

document.addEventListener("contextmenu", (e) => {
  const client = e.target.closest("[data-client]");
  const channel = e.target.closest(".ch[data-id]");
  // Outside of text fields the browser's own menu has nothing useful to offer.
  if (!e.target.closest("input, .messages")) e.preventDefault();
  const at = { x: e.clientX, y: e.clientY };
  if (client) openClientMenu(Number(client.dataset.client), client, at);
  else if (channel && state.snap) openChannelMenu(Number(channel.dataset.id), channel, at);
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

document.addEventListener("change", (e) => {
  // The slider was let go: this is the volume to keep for that person.
  if (e.target.dataset?.input !== "client-volume") return;
  const c = clientById(menuClient());
  if (c) rememberVolume(c.uid, Number(e.target.value) / 100);
});

const isTyping = (target) => target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable]");
let pttDown = false;

function setPtt(down) {
  if (pttDown === down) return;
  pttDown = down;
  backend.invoke("set_ptt", { down }).catch(() => {});
}

/** With the system-wide hook, bound keys are handled there, also while the window has focus. */
function handledByHook(e) {
  if (!state.platform.hookHotkeys || !state.config) return false;
  return HOTKEYS.some(({ id }) => bindingMatches(hotkeyFor(id), e));
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if ($("menu-root").firstElementChild) closeMenu();
    else closeModal();
    return;
  }
  if (e.key === "Enter" && e.target.matches?.('.bm[role="button"]')) return void e.target.click();
  if (handledByHook(e)) return;

  // Earlier messages in the composer, like a shell history.
  if (e.target.id === "composer-input" && (e.key === "ArrowUp" || e.key === "ArrowDown") && sent.length) {
    const input = e.target;
    if (e.key === "ArrowUp" && (input.value === "" || sentIndex >= 0)) {
      e.preventDefault();
      sentIndex = sentIndex < 0 ? sent.length - 1 : Math.max(0, sentIndex - 1);
      input.value = sent[sentIndex];
    } else if (e.key === "ArrowDown" && sentIndex >= 0) {
      e.preventDefault();
      sentIndex += 1;
      input.value = sentIndex < sent.length ? sent[sentIndex] : "";
      if (sentIndex >= sent.length) sentIndex = -1;
    }
    return;
  }

  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && e.code === "KeyM") {
    e.preventDefault();
    return void (e.shiftKey ? toggleSound() : toggleMic());
  }
  if (mod && e.code === "Comma") {
    e.preventDefault();
    return void openSettings();
  }
  if (mod && e.code === "KeyF" && state.status === "connected") {
    e.preventDefault();
    return void $("filter").focus();
  }
  if (mod && e.code === "Enter" && state.status === "connected" && !$("modal-root").firstElementChild) {
    e.preventDefault();
    return void $("composer-input").focus();
  }

  // Push-to-talk while the window has focus (systems without the hook).
  const audio = state.config?.audio;
  if (audio?.mode === "pushToTalk" && bindingMatches(audio.pttKey, e) && !isTyping(e.target) && state.status === "connected") {
    e.preventDefault();
    if (!e.repeat) setPtt(true);
  }
});

document.addEventListener("keyup", (e) => {
  const key = state.config?.audio.pttKey;
  if (!state.platform.hookHotkeys && key && key.split("+").pop() === e.code) setPtt(false);
});

window.addEventListener("blur", () => {
  // Never keep transmitting because the key-up went to another window.
  if (!state.platform.hookHotkeys) setPtt(false);
  state.focused = false;
  placeOverlay();
});

window.addEventListener("focus", () => {
  state.focused = true;
  placeOverlay();
  if (state.unseen) {
    state.unseen = 0;
    updateTitle();
  }
});

// ── Start ──────────────────────────────────────────────────

/** Connects to the last server if the user asked for that. */
async function autoConnect() {
  const last = state.config.ui.lastServer;
  if (!state.config.ui.autoConnect || !last?.address) return;
  const bookmark = state.config.bookmarks.find((b) => b.id === last.bookmarkId);
  const password = bookmark?.hasPassword ? (await call("bookmark_password", { id: bookmark.id })) ?? "" : "";
  await connect({
    address: last.address,
    nickname: bookmark?.nickname || state.config.nickname,
    password,
    channel: last.channel ?? bookmark?.channel ?? null,
    bookmarkId: bookmark?.id ?? null,
  });
}

async function start() {
  state.platform = { ...state.platform, ...((await call("platform")) ?? {}) };
  state.config = await backend.invoke("load_config");
  state.config.ui.appearance = applyAppearance(state.config.ui.appearance);
  state.config.ui.overlay = normalizeOverlay(state.config.ui.overlay);
  configureSounds(state.config.ui);
  state.form.nickname = state.config.nickname;
  state.form.address = state.config.ui.lastServer?.address ?? "";

  const { os, customFrame } = state.platform;
  document.body.classList.toggle("mac", os === "macos" && customFrame);
  $("wincontrols").hidden = !(customFrame && os !== "macos" && backend.window);

  new ResizeObserver(layoutStage).observe($("tiles"));

  // Key labels follow the actual keyboard layout where the browser tells it.
  navigator.keyboard?.getLayoutMap?.().then(setKeyboardLayout).catch(() => {});

  await backend.listen(onEngine);
  await backend.listenLocal?.(onLocalState);
  await backend.listenHotkey?.(onHotkey);
  // A freshly opened overlay asks for what to show.
  await backend.listenOverlayReady?.(() => pushOverlay());
  await backend.listenFullscreen?.((on) => {
    state.fullscreenApp = on;
    placeOverlay();
  });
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
  } else {
    autoConnect();
  }

  // Offer the TeamSpeak identity once it is known which one Nachhall uses.
  Promise.all([backend.invoke("current_identity"), backend.invoke("teamspeak_identities")])
    .then(([current, found]) => {
      state.identity = current;
      state.tsIdentities = found;
      if ($("app").dataset.view === "connect" && state.status !== "connecting") {
        const focused = document.activeElement?.name;
        readForm();
        renderConnect();
        if (focused) $("connect-form")?.[focused]?.focus();
      }
    })
    .catch(() => {});
}

start().catch((error) => {
  document.body.insertAdjacentHTML("beforeend", `<pre style="padding:24px;color:#ff7366;white-space:pre-wrap">Nachhall konnte nicht starten:\n${esc(error?.stack ?? error)}</pre>`);
});
