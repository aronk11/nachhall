// A stand-in for the Rust backend, used when the page is opened in a normal
// browser instead of inside the app. It plays a small, made-up server so the
// interface can be developed and looked at without a TeamSpeak server.

import { createPermMock } from "./mock-perms.js";

const CHANNELS = [
  { id: 1, parent: 0, name: "[cspacer0]Feierabend", spacer: { align: "center", text: "Feierabend", line: false } },
  { id: 2, parent: 0, name: "Lobby", isDefault: true, topic: "Erst mal ankommen." },
  { id: 3, parent: 0, name: "Minecraft", topic: "Survival-Welt, Season 3. Koordinaten der Basen stehen im Discord." },
  { id: 4, parent: 3, name: "Basis Nord" },
  { id: 5, parent: 3, name: "Farm & Redstone" },
  { id: 6, parent: 0, name: "Satisfactory" },
  { id: 7, parent: 0, name: "[*spacer1]---", spacer: { align: "repeat", text: "---", line: true } },
  { id: 8, parent: 0, name: "Arbeitszimmer", hasPassword: true, topic: "Nur mit Passwort (im Mock: „geheim“)." },
  { id: 9, parent: 0, name: "Musik", maxClients: 8 },
  { id: 10, parent: 0, name: "AFK" },
];

// Server groups ("ranks") and channel groups of the made-up server. Icons
// below 1000 are TeamSpeak's built-in ones, the others come as pictures.
const SERVER_GROUPS = [
  { id: 6, name: "Admin", icon: 300, sortId: 10 },
  { id: 7, name: "Stammgast", icon: 4001, sortId: 20 },
  // Asks for more than the user of the preview has: this one cannot be edited.
  { id: 9, name: "Bot", icon: 4002, sortId: 30, nameMode: "before", needed: 100 },
  { id: 8, name: "Gast", icon: 0, sortId: 90 },
];
const CHANNEL_GROUPS = [
  { id: 5, name: "Channel-Admin", icon: 100, sortId: 10 },
  { id: 8, name: "Gast", icon: 0, sortId: 90 },
];
const group = (g) => ({
  id: g.id, name: g.name, icon: g.icon, sortId: g.sortId, nameMode: g.nameMode ?? "none", regular: true,
  neededModifyPower: g.needed ?? 75, neededMemberAddPower: g.needed ?? 50, neededMemberRemovePower: g.needed ?? 50,
});

/** A small made-up picture, the way the backend hands over avatars and icons. */
function fakePicture(kind, key) {
  const n = [...String(key)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const hue = (n * 47) % 360;
  const svg = kind === "avatar"
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue} 45% 32%)"/><circle cx="32" cy="25" r="12" fill="hsl(${hue} 60% 78%)"/><path d="M8 64a24 24 0 0 1 48 0z" fill="hsl(${hue} 60% 78%)"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 1l2 4.6 5 .5-3.8 3.3 1.2 4.9L8 11.7l-4.4 2.6 1.2-4.9L1 6.1l5-.5z" fill="hsl(${hue} 80% 60%)"/></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const PEOPLE = [
  { id: 11, name: "Mara", channel: 3, groups: ["Admin"], avatar: "0a1b2c3d4e5f60718293a4b5c6d7e8f9", channelGroup: 5 },
  { id: 12, name: "Tobi", channel: 3, groups: ["Stammgast"], avatar: "ffeeddccbbaa99887766554433221100" },
  { id: 13, name: "Jonas K.", channel: 3, inputMuted: true },
  { id: 14, name: "Lea", channel: 3, groups: ["Stammgast"], badges: ["4b27be5a-b92a-4b30-8b2d-14b59653f427", "2bf80270-8efe-46dc-a472-3280a0479145"], description: "Baut die Farmen. Fragen zu Redstone gern an mich." },
  { id: 15, name: "Henrik", channel: 4 },
  { id: 16, name: "Paula", channel: 4, isRecording: true },
  { id: 17, name: "Kiki", channel: 6, outputMuted: true, inputMuted: true },
  { id: 18, name: "Onkel Bernd", channel: 10, away: "Essen" },
  { id: 19, name: "DJ Plattenteller", channel: 9, groups: ["Bot"] },
  { id: 20, name: "Selin", channel: 2 },
];

const LINES = [
  [11, "Hat jemand noch Eisen übrig? Mir fehlen 12 Blöcke für den Beacon."],
  [12, "Kiste links neben dem Portal, nimm dir."],
  [14, "Ich bin in 5 Minuten wieder da, Hund muss raus."],
  [11, "Karte ist aktualisiert: https://karte.example.org/welt"],
  [12, "[b]Creeper[/b] an der Farm. Schon wieder."],
];

const DEFAULT_CONFIG = {
  nickname: "Aron",
  bookmarks: [
    { id: "a", name: "Feierabend", address: "ts.feierabend.example", nickname: null, channel: null, hasPassword: true },
    { id: "b", name: "Minecraft-Runde", address: "mc.example.org:9988", nickname: "Aron", channel: "Minecraft", hasPassword: false },
    { id: "c", name: "Arbeit", address: "voice.firma.example", nickname: "Aron K.", channel: null, hasPassword: false },
  ],
  audio: {
    mode: "voiceActivity", vadThreshold: 0.12, inputGain: 1, masterVolume: 1,
    denoise: true, inputDevice: null, outputDevice: null, pttKey: "F13",
  },
  hotkeys: { toggleMic: "Mouse4", toggleSound: "Ctrl+Shift+KeyH", toggleAway: null, toggleOverlay: null },
  ui: { sounds: true, soundVolume: 0.5, autoConnect: false, lastServer: null, channelPasswords: [], volumes: {}, closeToTray: true },
};

export function createMock() {
  const OWN = 1;
  let listener = () => {};
  let updateListener = () => {};
  let session = 0;
  let timers = [];
  let config = structuredClone(DEFAULT_CONFIG);
  let clients = [];
  let volumes = new Map();
  let micMuted = false;
  let soundMuted = false;
  let micTest = null;
  const passwords = new Map();
  let identity = { uid: "nAchHaLL0wn1dEnt1ty00000000=", level: 8 };

  const emit = (event) => listener({ session, event });
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  const every = (ms, fn) => timers.push(setInterval(fn, ms));
  const stop = () => { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = []; };

  const groupIds = (c) => [...(c.groups ?? []).map((name) => SERVER_GROUPS.find((g) => g.name === name)?.id).filter(Boolean), 8];

  const snapshot = () => {
    const depth = (c) => (c.parent ? 1 + depth(CHANNELS.find((p) => p.id === c.parent)) : 0);
    const me = clients.find((c) => c.id === OWN);
    return {
      type: "snapshot",
      server: {
        name: "Feierabend", welcomeMessage: "Willkommen.", platform: "Linux", version: "3.13.7", maxClients: 32,
        icon: 4003, defaultServerGroup: 8, defaultChannelGroup: 8,
      },
      serverGroups: SERVER_GROUPS.map(group),
      channelGroups: CHANNEL_GROUPS.map(group),
      ownClientId: OWN,
      ownChannelId: me.channel,
      channels: CHANNELS.map((c) => ({
        id: c.id, parent: c.parent, depth: depth(c), name: c.name, spacer: c.spacer ?? null,
        topic: c.topic ?? null, hasPassword: !!c.hasPassword, isDefault: !!c.isDefault,
        maxClients: c.maxClients ?? null, neededTalkPower: 0, subscribed: true, icon: c.id === 9 ? 4004 : 0,
      })),
      clients: clients.map((c) => ({
        id: c.id, uid: `mock${String(c.id).padStart(4, "0")}AAAAAAAAAAAAAAAAAAA=`, channel: c.channel, name: c.name,
        inputMuted: !!c.inputMuted, outputMuted: !!c.outputMuted,
        inputHardware: true, outputHardware: true,
        away: c.away ?? null, isRecording: !!c.isRecording,
        isPrioritySpeaker: false, isChannelCommander: false, isQuery: false,
        talkPower: 0, country: "DE", serverGroups: c.groups ?? [],
        dbId: c.dbId,
        serverGroupIds: groupIds(c),
        channelGroup: c.channelGroup ?? 8,
        avatar: c.avatar ?? null, icon: 0, badges: c.badges ?? [], description: c.description ?? "",
        volume: volumes.get(c.id) ?? 1,
      })),
    };
  };

  const start = (nickname) => {
    stop();
    volumes = new Map();
    clients = [{ id: OWN, name: nickname, channel: 3, groups: ["Admin"], inputMuted: micMuted, outputMuted: soundMuted },
      ...PEOPLE.map((p) => ({ ...p }))].map((c) => ({ ...c, dbId: c.id + 100 }));
    emit({ type: "status", state: "connecting", detail: null });
    later(650, () => {
      emit({ type: "status", state: "connected", detail: null });
      emit(snapshot());
      emit({ type: "stats", pingMs: 18.4, packetLoss: 0 });

      // People talk in turns, sometimes two at once.
      const talkers = [11, 12, 14, 15, 19];
      const talk = (id, ms) => {
        emit({ type: "talking", clientId: id, talking: true });
        later(ms, () => emit({ type: "talking", clientId: id, talking: false }));
      };
      talk(11, 2600);
      every(2300, () => {
        talk(talkers[Math.floor(Math.random() * talkers.length)], 900 + Math.random() * 2200);
      });

      // A slowly breathing microphone level.
      let t = 0;
      every(50, () => {
        t += 0.05;
        const level = micMuted ? 0 : Math.max(0, 0.16 + 0.2 * Math.sin(t * 1.7) + 0.12 * Math.sin(t * 7.3));
        const transmitting = !micMuted && config.audio.mode !== "pushToTalk" && level >= config.audio.vadThreshold;
        emit({ type: "mic", level, transmitting });
      });
      every(1000, () => emit({ type: "stats", pingMs: 16 + Math.random() * 6, packetLoss: 0 }));

      LINES.forEach(([from, text], i) => later(400 + i * 350, () => {
        const c = clients.find((x) => x.id === from);
        emit({ type: "chat", target: { kind: "channel" }, fromId: from, fromName: c.name, own: false, text });
      }));
      later(2400, () => {
        const selin = clients.find((c) => c.id === 20);
        selin.channel = 3;
        emit(snapshot());
        emit({ type: "activity", kind: "joinedChannel", clientId: 20, name: "Selin", detail: "Minecraft" });
      });
    });
  };

  const permRequest = createPermMock({
    serverGroups: SERVER_GROUPS,
    channelGroups: CHANNEL_GROUPS,
    clients: () => clients,
    groupIds,
    ownDbId: () => OWN + 100,
    emit,
    refresh: () => emit(snapshot()),
  });

  const commands = {
    platform: () => ({ os: "browser", customFrame: true, version: "0.8.0", hookHotkeys: false, overlay: true, tray: true }),
    set_loopback: () => {},
    perm_request: (args) => permRequest(args),
    // Pictures take a moment, like a download would.
    asset: ({ kind, key }) => new Promise((resolve) => setTimeout(() => resolve(fakePicture(kind, key)), 300)),
    set_tray_status: () => {},
    // There is no second window in a browser; `overlay.html` has its own demo.
    sync_overlay: () => {},
    load_config: () => structuredClone(config),
    save_config: ({ config: next }) => { config = structuredClone(next); return null; },
    preview_audio: ({ audio }) => { config.audio = { ...config.audio, ...audio }; },
    list_devices: () => ({
      inputs: [{ id: "in:1", name: "MacBook Pro Mikrofon", isDefault: true }, { id: "in:2", name: "Rode NT-USB", isDefault: false }],
      outputs: [{ id: "out:1", name: "MacBook Pro Lautsprecher", isDefault: true }, { id: "out:2", name: "Kopfhörer (AirPods)", isDefault: false }],
    }),
    connect: ({ config: c }) => {
      if (!c.address.trim()) throw "Bitte eine Serveradresse eingeben.";
      session += 1;
      if (/fehler|error/i.test(c.address)) {
        emit({ type: "status", state: "connecting", detail: null });
        later(900, () => emit({ type: "status", state: "disconnected", detail: 'Failed to connect: Timeout("Packet was not acked")' }));
      } else {
        start(c.nickname.trim());
      }
      return session;
    },
    disconnect: () => { stop(); emit({ type: "status", state: "disconnected", detail: null }); },
    join_channel: ({ channelId, password }) => {
      const ch = CHANNELS.find((c) => c.id === channelId);
      if (ch.hasPassword && password !== "geheim") {
        emit({ type: "error", message: "invalid channel password" });
        return;
      }
      clients.find((c) => c.id === OWN).channel = channelId;
      emit(snapshot());
    },
    send_message: ({ target, text }) => {
      const me = clients.find((c) => c.id === OWN);
      emit({ type: "chat", target, fromId: OWN, fromName: me.name, own: true, text });
      if (target.kind === "client") {
        const other = clients.find((c) => c.id === target.clientId);
        later(1100, () => emit({ type: "chat", target, fromId: other.id, fromName: other.name, own: false, text: "Moment, bin gleich da." }));
      }
    },
    poke: () => {},
    set_mic_muted: ({ muted }) => { micMuted = muted; const me = clients.find((c) => c.id === OWN); if (me && session && clients.length) { me.inputMuted = muted; emit(snapshot()); } },
    set_sound_muted: ({ muted }) => { soundMuted = muted; const me = clients.find((c) => c.id === OWN); if (me) { me.outputMuted = muted; emit(snapshot()); } },
    set_away: ({ message }) => { clients.find((c) => c.id === OWN).away = message; emit(snapshot()); },
    set_nickname: ({ name }) => { clients.find((c) => c.id === OWN).name = name; emit(snapshot()); },
    set_client_volume: ({ clientId, volume }) => { volumes.set(clientId, volume); emit(snapshot()); },
    set_ptt: () => {},
    update_status: () => ({ state: "idle" }),
    // Plays through a fake update so the update card can be worked on in the browser.
    check_update: () => {
      const v = "0.8.0";
      updateListener({ state: "checking" });
      later(700, () => updateListener({ state: "downloading", version: v, percent: 40 }));
      later(1400, () => updateListener({ state: "ready", version: v, notes: "- Avatare im Channel-Baum\n- Push-to-Talk mit Maustasten" }));
    },
    install_update: () => { throw "Im Browser gibt es nichts zu installieren."; },
    // The browser cannot watch keys outside the page; the UI records them itself.
    capture_hotkey: () => { throw "unsupported"; },
    cancel_hotkey_capture: () => {},
    start_mic_test: () => {
      let t = 0;
      micTest = setInterval(() => {
        t += 0.05;
        const level = micMuted ? 0 : Math.max(0, 0.14 + 0.18 * Math.sin(t * 1.9) + 0.1 * Math.sin(t * 6.1));
        listener({ session, event: { type: "mic", level, transmitting: level >= config.audio.vadThreshold } });
      }, 50);
    },
    stop_mic_test: () => clearInterval(micTest),
    open_link: ({ url }) => { window.open(url, "_blank", "noopener"); },
    current_identity: () => ({ ...identity }),
    teamspeak_identities: () => new Promise((resolve) => later(600, () => resolve([
      { source: "TeamSpeak 6", name: "Default", nickname: "Aron", uid: "i1vpjAAQx+41H87w/7V9uguyJzM=", level: 8, isDefault: true },
      { source: "TeamSpeak 6", name: "Zweitkonto", nickname: "Aron2", uid: "99Fow7/LefQmcOM0G2ts8U/4T/Y=", level: 12, isDefault: false },
    ]))),
    import_identity: ({ uid, text }) => {
      if (text && !/\d+V/.test(text)) throw "Das sieht nicht nach einer TeamSpeak-Identität aus.";
      identity = { uid: uid ?? "Eingefuegt0000000000000000000=", level: 8 };
      return { ...identity, nickname: uid ? "Aron" : null };
    },
    bookmark_password: ({ id }) => passwords.get(id) ?? (id === "a" ? "geheim" : null),
    set_bookmark_password: ({ id, password }) => { if (password) passwords.set(id, password); else passwords.delete(id); },
    channel_password: ({ key }) => passwords.get(`channel:${key}`) ?? null,
    set_channel_password: ({ key, password }) => { passwords.set(`channel:${key}`, password); },
  };

  return {
    isMock: true,
    invoke: async (name, args = {}) => {
      const fn = commands[name];
      if (!fn) throw `Unbekannter Befehl: ${name}`;
      // Like the real backend: a command without a result answers `null`.
      return (await fn(args)) ?? null;
    },
    listen: async (cb) => { listener = cb; },
    listenUpdate: async (cb) => { updateListener = cb; },
    window: null,
  };
}
