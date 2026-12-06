// A stand-in for the Rust backend, used when the page is opened in a normal
// browser instead of inside the app. It plays a small, made-up server so the
// interface can be developed and looked at without a TeamSpeak server.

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

const PEOPLE = [
  { id: 11, name: "Mara", channel: 3, groups: ["Admin"] },
  { id: 12, name: "Tobi", channel: 3, groups: ["Stammgast"] },
  { id: 13, name: "Jonas K.", channel: 3, inputMuted: true },
  { id: 14, name: "Lea", channel: 3, groups: ["Stammgast"] },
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

  const snapshot = () => {
    const depth = (c) => (c.parent ? 1 + depth(CHANNELS.find((p) => p.id === c.parent)) : 0);
    const me = clients.find((c) => c.id === OWN);
    return {
      type: "snapshot",
      server: { name: "Feierabend", welcomeMessage: "Willkommen.", platform: "Linux", version: "3.13.7", maxClients: 32 },
      ownClientId: OWN,
      ownChannelId: me.channel,
      channels: CHANNELS.map((c) => ({
        id: c.id, parent: c.parent, depth: depth(c), name: c.name, spacer: c.spacer ?? null,
        topic: c.topic ?? null, hasPassword: !!c.hasPassword, isDefault: !!c.isDefault,
        maxClients: c.maxClients ?? null, neededTalkPower: 0, subscribed: true,
      })),
      clients: clients.map((c) => ({
        id: c.id, uid: `mock${String(c.id).padStart(4, "0")}AAAAAAAAAAAAAAAAAAA=`, channel: c.channel, name: c.name,
        inputMuted: !!c.inputMuted, outputMuted: !!c.outputMuted,
        inputHardware: true, outputHardware: true,
        away: c.away ?? null, isRecording: !!c.isRecording,
        isPrioritySpeaker: false, isChannelCommander: false, isQuery: false,
        talkPower: 0, country: "DE", serverGroups: c.groups ?? [],
        volume: volumes.get(c.id) ?? 1,
      })),
    };
  };

  const start = (nickname) => {
    stop();
    volumes = new Map();
    clients = [{ id: OWN, name: nickname, channel: 3, groups: ["Admin"], inputMuted: micMuted, outputMuted: soundMuted },
      ...PEOPLE.map((p) => ({ ...p }))];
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

  const commands = {
    platform: () => ({ os: "browser", customFrame: true, version: "0.6.0", hookHotkeys: false, overlay: true, tray: true }),
    set_loopback: () => {},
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
      const v = "0.6.0";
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
