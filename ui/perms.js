// The permission editor: who may do what on the server, and changing it.
//
// Everything goes through one backend command, `perm_request`; its answer
// arrives as a `perms` event with the same id. The server stays the judge of
// what is allowed: what is hidden or locked here is only what the user's own
// permissions say cannot work anyway.

/** Added to a permission's id, this names its grant: how much of it may be handed on. */
const GRANT = 0x8000;

/**
 * The simple view: the permissions people actually reach for, in plain words.
 * An entry with several permissions is one switch for all of them. Names the
 * server does not know are left out.
 */
const SIMPLE = [
  ["Channels betreten", [
    ["Channels betreten", ["b_channel_join_permanent", "b_channel_join_semi_permanent", "b_channel_join_temporary"]],
    ["Beitrittsmacht", ["i_channel_join_power"], "Reicht für alle Channels, die höchstens so viel verlangen."],
    ["Ohne Passwort hinein", ["b_channel_join_ignore_password"]],
    ["Auch in volle Channels", ["b_channel_join_ignore_maxclients"]],
    ["Sehen, wer in einem Channel ist", ["i_channel_subscribe_power"], "Abonnieren: reicht für Channels, die höchstens so viel verlangen."],
    ["Beschreibungen lesen", ["i_channel_description_view_power"]],
  ]],
  ["Sprechen und Schreiben", [
    ["Sprechmacht", ["i_client_talk_power"], "Wer in moderierten Channels reden darf."],
    ["Im Channel schreiben", ["b_client_channel_textmessage_send"]],
    ["An den ganzen Server schreiben", ["b_client_server_textmessage_send"]],
    ["Privat schreiben", ["i_client_private_textmessage_power"]],
    ["Anstupsen", ["i_client_poke_power"]],
    ["Flüstern", ["i_client_whisper_power"]],
    ["Channel Commander", ["b_client_use_channel_commander"]],
    ["Vorrang beim Sprechen", ["b_client_is_priority_speaker"], "Alle anderen werden leiser, solange diese Person spricht."],
  ]],
  ["Channels anlegen und ändern", [
    ["Temporäre Channels anlegen", ["b_channel_create_temporary"]],
    ["Dauerhafte Channels anlegen", ["b_channel_create_semi_permanent", "b_channel_create_permanent"]],
    ["Unterchannels anlegen", ["b_channel_create_child"]],
    ["Channels mit Passwort anlegen", ["b_channel_create_with_password"]],
    ["Name, Thema und Beschreibung ändern", ["b_channel_modify_name", "b_channel_modify_topic", "b_channel_modify_description"]],
    ["Passwort ändern", ["b_channel_modify_password"]],
    ["Änderungsmacht", ["i_channel_modify_power"], "Reicht für Channels, die höchstens so viel verlangen."],
    ["Channels löschen", ["b_channel_delete_temporary", "b_channel_delete_semi_permanent", "b_channel_delete_permanent"]],
    ["Löschmacht", ["i_channel_delete_power"]],
  ]],
  ["Moderation", [
    ["Aus dem Channel werfen", ["i_client_kick_from_channel_power"]],
    ["Vom Server werfen", ["i_client_kick_from_server_power"]],
    ["Bannen", ["i_client_ban_power"]],
    ["Banns anlegen und aufheben", ["b_client_ban_create", "b_client_ban_delete"]],
    ["Bannliste sehen", ["b_client_ban_list"]],
    ["Längste Banndauer in Sekunden", ["i_client_ban_max_bantime"], "−1 heißt: ohne Grenze."],
    ["Leute verschieben", ["i_client_move_power"]],
    ["Sprecherlaubnis erteilen", ["b_client_set_flag_talker"]],
    ["Beschwerden einreichen", ["i_client_complain_power"]],
  ]],
  ["Profil", [
    ["Größter Avatar in Bytes", ["i_client_max_avatar_filesize"]],
    ["Eigene Beschreibung ändern", ["b_client_modify_own_description"]],
    ["Beschreibung anderer ändern", ["b_client_modify_description"]],
    ["IP-Adressen sehen", ["b_client_remoteaddress_view"]],
    ["Trennen nach Sekunden Untätigkeit", ["i_client_max_idletime"]],
  ]],
  ["Dateien", [
    ["Dateien ansehen", ["i_ft_file_browse_power"]],
    ["Herunterladen", ["i_ft_file_download_power"]],
    ["Hochladen", ["i_ft_file_upload_power"]],
    ["Löschen", ["i_ft_file_delete_power"]],
    ["Ordner anlegen", ["i_ft_directory_create_power"]],
  ]],
  ["Gruppen und Rechte verwalten", [
    // Servers name these differently depending on their version; what a server
    // does not know is left out, so each of them shows its own set.
    ["Gruppen ändern", ["i_group_modify_power"], "Reicht für Gruppen, die höchstens so viel verlangen."],
    ["Mitglieder aufnehmen", ["i_group_member_add_power"]],
    ["Mitglieder entfernen", ["i_group_member_remove_power"]],
    ["Servergruppen ändern", ["i_server_group_modify_power"], "Reicht für Gruppen, die höchstens so viel verlangen."],
    ["In Servergruppen aufnehmen", ["i_server_group_member_add_power"]],
    ["Aus Servergruppen entfernen", ["i_server_group_member_remove_power"]],
    ["Channelgruppen ändern", ["i_channel_group_modify_power"]],
    ["In Channelgruppen aufnehmen", ["i_channel_group_member_add_power"]],
    ["Aus Channelgruppen entfernen", ["i_channel_group_member_remove_power"]],
    ["Rechte einzelner Personen ändern", ["i_client_permission_modify_power"]],
    ["Rechte von Channels ändern", ["i_channel_permission_modify_power"]],
    ["Gruppen anlegen und löschen", ["b_virtualserver_servergroup_create", "b_virtualserver_servergroup_delete", "b_virtualserver_channelgroup_create", "b_virtualserver_channelgroup_delete"]],
    ["Berechtigungsschlüssel erstellen", ["b_virtualserver_token_add"]],
  ]],
  ["Server", [
    ["Name und Begrüßung ändern", ["b_virtualserver_modify_name", "b_virtualserver_modify_welcomemessage"]],
    ["Serverpasswort ändern", ["b_virtualserver_modify_password"]],
    ["Icons verwalten", ["b_icon_manage"]],
    ["Protokoll ansehen", ["b_virtualserver_log_view"]],
  ]],
];

/** The simple view of a channel: what the channel asks of the people in it. */
const SIMPLE_CHANNEL = [
  ["Was dieser Channel verlangt", [
    ["Zum Betreten", ["i_channel_needed_join_power"], "Wer weniger Beitrittsmacht hat, bleibt draußen."],
    ["Zum Sehen, wer drin ist", ["i_channel_needed_subscribe_power"]],
    ["Zum Lesen der Beschreibung", ["i_channel_needed_description_view_power"]],
    ["Zum Sprechen", ["i_client_needed_talk_power"], "Über 0 ist der Channel moderiert."],
    ["Zum Ändern", ["i_channel_needed_modify_power"]],
    ["Zum Löschen", ["i_channel_needed_delete_power"]],
    ["Zum Ändern dieser Rechte", ["i_channel_needed_permission_modify_power"]],
  ]],
  ["Dateien im Channel", [
    ["Zum Ansehen", ["i_ft_needed_file_browse_power"]],
    ["Zum Herunterladen", ["i_ft_needed_file_download_power"]],
    ["Zum Hochladen", ["i_ft_needed_file_upload_power"]],
    ["Zum Löschen", ["i_ft_needed_file_delete_power"]],
    ["Zum Anlegen von Ordnern", ["i_ft_needed_directory_create_power"]],
  ]],
];

/** The headings of the complete list, told by a permission's name. First match wins. */
const CATEGORIES = [
  ["Gruppen und Rechte", /^b_virtualserver_(servergroup|channelgroup|client_permission|channel_permission|channelclient_permission)|^[bi]_(group|permission|icon)_|^i_(icon_id|max_icon_filesize)$/],
  ["Server-Instanz", /^[bi]_serverinstance_|^b_virtualserver_(create|delete|start_any|stop_any|change_)|^b_serverquery_/],
  ["Server", /^[bi]_virtualserver_/],
  ["Channel", /^[bi]_channel_/],
  ["Personen", /^[bi]_client_/],
  ["Dateien", /^[bi]_ft_/],
];
const categoryOf = (name) => (CATEGORIES.find(([, test]) => test.test(name)) ?? ["Sonstiges"])[0];

const LAYER_LABEL = { serverGroup: "Servergruppe", client: "direkt", channel: "Channel", channelGroup: "Channelgruppe", channelClient: "direkt, nur hier" };

const TIPS = {
  negated: "Negiert: Bei mehreren Servergruppen zählt sonst der höchste Wert. Mit „Negiert“ zählt der niedrigste.",
  skip: "Skip: Channel und Channelgruppe können diesen Wert nicht überstimmen.",
  grant: "Vergabe: Bis zu diesem Wert darf, wer das hier hat, das Recht an andere weitergeben.",
};

export function createPermEditor(app) {
  const { $, esc, icon, toast, state, backend } = app;

  // ── Talking to the server ────────────────────────────────

  let nextId = 1;
  const waiting = new Map();

  /** Resolves to `{ error, missing, answer }`; it never rejects. */
  function ask(request) {
    return new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      backend.invoke("perm_request", { id, request }).catch((error) => {
        waiting.delete(id);
        resolve({ error: String(error?.message ?? error), missing: null, answer: null });
      });
    });
  }

  function onReply({ id, error, missing, answer }) {
    const resolve = waiting.get(id);
    if (!resolve) return;
    waiting.delete(id);
    resolve({ error, missing, answer });
  }

  /** What the server knows: `{ list, byId, byName }`, asked for once per connection. */
  let catalog = null;
  /** What the user may do: `{ known, values, sources, key }`. */
  let own = null;
  let ownStale = false;
  /** The open editor, or `null`. */
  let ed = null;
  /** The view chosen last, kept for the next time the editor opens. */
  let lastView = "simple";

  /** The connection is gone: nothing that was asked will be answered. */
  function reset() {
    for (const resolve of waiting.values()) resolve({ error: "Die Verbindung ist getrennt.", missing: null, answer: null });
    waiting.clear();
    catalog = null;
    own = null;
    if (ed) app.closeModal();
  }

  async function ensureCatalog() {
    if (catalog) return null;
    const reply = await ask({ op: "catalog" });
    if (reply.error) return reply.error;
    const list = reply.answer.perms.slice().sort((a, b) => a.id - b.id);
    if (!list.length) return "Der Server hat keine Liste seiner Rechte geschickt.";
    catalog = { list, byId: new Map(list.map((p) => [p.id, p])), byName: new Map(list.map((p) => [p.name, p])) };
    return null;
  }

  const ownKey = () => {
    const c = app.me();
    return c ? `${state.snap.ownChannelId}|${c.serverGroupIds.join(",")}|${c.channelGroup}` : "";
  };

  /** Finds out what the user may do here, unless that is known and still true. */
  async function ensureOwn() {
    const c = app.me();
    if (!c) return;
    const key = ownKey();
    if (own && own.key === key && !ownStale) return;
    ownStale = false;
    const reply = await ask({ op: "overview", channelId: state.snap.ownChannelId, dbId: c.dbId });
    // Everybody has at least what their groups give them. An empty answer
    // means the server said nothing useful, not that nothing is allowed.
    own = reply.error || !reply.answer.sources.length
      ? { known: false, values: new Map(), sources: [], key, error: reply.error ?? "Der Server hat nicht verraten, was für dich gilt." }
      : { known: true, values: new Map(reply.answer.effective.map((e) => [e.perm, e.value])), sources: reply.answer.sources, key };
  }

  const perm = (name) => catalog?.byName.get(name);
  const permName = (id) => {
    const p = catalog?.byId.get(id & ~GRANT);
    return p ? (id & GRANT ? `Vergabe von ${p.name}` : p.name) : `Nr. ${id}`;
  };
  /** The user's own value of the first of these permissions the server knows. */
  function ownValue(...names) {
    for (const name of names) {
      const p = perm(name);
      if (p && own.values.has(p.id)) return own.values.get(p.id);
    }
    return 0;
  }
  const ignoresGrant = () => ownValue("b_permission_modify_power_ignore") > 0;
  /** Up to which value the user may hand out this permission; `null` if unknown or unlimited. */
  const grantLimit = (id) => (!own?.known || ignoresGrant() ? null : own.values.get((id & ~GRANT) | GRANT) ?? 0);
  const mayGrant = (id) => { const limit = grantLimit(id); return limit === null || limit > 0; };

  const power = (mine, needed) => !own?.known || (mine > 0 && mine >= (needed ?? 0));

  /** Whether the user's own permissions allow changing anything on this target. */
  function mayEdit(target) {
    if (!own?.known) return true;
    switch (target.kind) {
      case "serverGroup": return power(ownValue("i_server_group_modify_power", "i_group_modify_power"), app.serverGroup(target.id)?.neededModifyPower);
      case "channelGroup": return power(ownValue("i_channel_group_modify_power", "i_group_modify_power"), app.channelGroup(target.id)?.neededModifyPower);
      case "channel": return ownValue("i_channel_permission_modify_power") > 0;
      case "client": return ownValue("i_client_permission_modify_power") > 0;
      default: return false;
    }
  }
  const mayAddTo = (g) => power(ownValue("i_server_group_member_add_power", "i_group_member_add_power"), g.neededMemberAddPower);
  const mayRemoveFrom = (g) => power(ownValue("i_server_group_member_remove_power", "i_group_member_remove_power"), g.neededMemberRemovePower);
  const mayCreate = (channel) => !own?.known || ownValue(channel ? "b_virtualserver_channelgroup_create" : "b_virtualserver_servergroup_create") > 0;
  const mayDelete = (channel) => !own?.known || ownValue(channel ? "b_virtualserver_channelgroup_delete" : "b_virtualserver_servergroup_delete") > 0;

  const failure = (reply) => `${reply.error}${reply.missing ? ` Es fehlt: ${permName(reply.missing)}.` : ""}`;

  // ── Targets ──────────────────────────────────────────────

  const sameTarget = (a, b) => a.kind === b.kind && a.id === b.id;
  const byOrder = (a, b) => a.sortId - b.sortId || a.name.localeCompare(b.name);
  const groupsOf = (channel) => (channel ? state.snap.channelGroups : state.snap.serverGroups).filter((g) => g.regular).sort(byOrder);
  const person = (dbId) => state.snap.clients.find((c) => c.dbId === dbId);

  function targetName(t) {
    switch (t.kind) {
      case "own": return "Meine Rechte";
      case "serverGroup": return app.serverGroup(t.id)?.name ?? "Gelöschte Gruppe";
      case "channelGroup": return app.channelGroup(t.id)?.name ?? "Gelöschte Gruppe";
      case "channel": return app.channelById(t.id)?.name ?? "Gelöschter Channel";
      default: return person(t.id)?.name ?? t.name ?? "Unbekannt";
    }
  }
  const KIND = { own: "Was für dich gilt", serverGroup: "Servergruppe", channelGroup: "Channelgruppe", channel: "Channel", client: "Person" };

  /** The target as the backend wants it. */
  function wire(t = ed.target) {
    switch (t.kind) {
      case "serverGroup": return { kind: "serverGroup", id: t.id };
      case "channelGroup": return { kind: "channelGroup", id: t.id };
      case "channel": return { kind: "channel", id: t.id };
      default: return ed.scope ? { kind: "channelClient", channelId: ed.scope, dbId: t.id } : { kind: "client", dbId: t.id };
    }
  }

  const tabsOf = (t) => ({
    own: [],
    serverGroup: [["perms", "Rechte"], ["members", "Mitglieder"]],
    channelGroup: [],
    channel: [],
    client: [["perms", "Rechte"], ["ranks", "Ränge"], ["overview", "Was gilt"]],
  })[t.kind];

  // ── Loading ──────────────────────────────────────────────

  async function load() {
    const ticket = ++ed.ticket;
    const fresh = () => ed && ed.ticket === ticket;
    ed.loading = true;
    ed.error = null;
    draw();
    const t = ed.target;
    if (ownStale) await ensureOwn();
    if (!fresh()) return;
    if (t.kind === "own") {
      ownStale = true;
      await ensureOwn();
      if (!fresh()) return;
      ed.error = own.known ? null : own.error;
      ed.sources = own.sources;
      ed.effective = own.values;
    } else if (ed.tab === "perms") {
      const reply = await ask({ op: "list", target: wire() });
      if (!fresh()) return;
      ed.error = reply.error ? failure(reply) : null;
      ed.entries = new Map((reply.answer?.entries ?? []).map((e) => [e.perm, e]));
    } else if (ed.tab === "members") {
      const reply = await ask({ op: "members", group: t.id });
      if (!fresh()) return;
      ed.error = reply.error ? failure(reply) : null;
      ed.members = (reply.answer?.members ?? []).sort((a, b) => a.name.localeCompare(b.name));
    } else if (ed.tab === "overview") {
      const channelId = ed.scope ?? person(t.id)?.channel ?? state.snap.ownChannelId;
      const reply = await ask({ op: "overview", channelId, dbId: t.id });
      if (!fresh()) return;
      ed.error = reply.error ? failure(reply) : null;
      ed.sources = reply.answer?.sources ?? [];
      ed.effective = new Map((reply.answer?.effective ?? []).map((e) => [e.perm, e.value]));
      ed.overviewChannel = channelId;
    }
    ed.loading = false;
    draw();
  }

  function select(target, tab = null) {
    ed.target = target;
    ed.scope = null;
    ed.tab = tab ?? tabsOf(target)[0]?.[0] ?? "perms";
    ed.search = "";
    ed.entries = new Map();
    load();
  }

  // ── Changing ─────────────────────────────────────────────

  /** Sets a permission to `next` (`{ value, negated, skip }`) or removes it (`null`). */
  async function change(id, next) {
    const target = wire();
    const before = ed.entries.get(id);
    const entries = ed.entries;
    if (next) entries.set(id, { perm: id, negated: false, skip: false, ...next });
    else entries.delete(id);
    redraw(id);
    const reply = await ask(next
      ? { op: "set", target, perm: id, value: next.value, negated: !!next.negated, skip: !!next.skip }
      : { op: "remove", target, perm: id });
    if (reply.error) {
      if (before) entries.set(id, before);
      else entries.delete(id);
      if (ed?.entries === entries) redraw(id);
      toast(failure(reply), "error");
      return false;
    }
    // Changing a group the user is in changes what the user may do.
    ownStale = true;
    return true;
  }

  /** Reads a number field: empty means "not set", anything else must be a whole number. */
  function readNumber(input) {
    const text = input.value.trim();
    if (text === "") return null;
    const value = Number(text);
    return Number.isInteger(value) && Math.abs(value) <= 2147483647 ? value : undefined;
  }

  function setValue(id, value) {
    if (value === undefined) return redraw(id);
    const current = ed.entries.get(id);
    if (value === null) return current ? change(id, null) : undefined;
    if (current?.value === value) return undefined;
    return change(id, { value, negated: current?.negated ?? false, skip: current?.skip ?? false });
  }

  // ── Drawing: the list of targets ─────────────────────────

  function navHtml() {
    const { snap } = state;
    const needle = ed.navFilter.trim().toLowerCase();
    const hit = (name) => !needle || name.toLowerCase().includes(needle);
    const shown = (t) => !ed.onlyMine || mayEdit(t);
    const item = (t, label, lead = "", cls = "") =>
      `<button role="tab" class="${sameTarget(ed.target, t) ? "active" : ""} ${cls}" data-perm="target" data-kind="${t.kind}" data-id="${t.id ?? ""}">${lead}<span>${esc(label)}</span></button>`;
    const section = (title, items, add = "") =>
      items.length || add ? `<div class="perm-nav-title"><span>${title}</span>${add}</div>${items.join("")}` : "";
    const addButton = (channel) => (mayCreate(channel)
      ? `<button class="icon-btn ghost" data-perm="group-new" data-channel="${channel}" title="Neue Gruppe" aria-label="Neue ${channel ? "Channelgruppe" : "Servergruppe"}">${icon("plus")}</button>` : "");

    const groups = (channel) => groupsOf(channel)
      .map((g) => ({ kind: channel ? "channelGroup" : "serverGroup", id: g.id, g }))
      .filter((t) => hit(t.g.name) && shown(t))
      .map((t) => item(t, t.g.name, app.rankIcon(t.g.icon, "") || `<i class="perm-dot"></i>`));
    const channels = shown({ kind: "channel" })
      ? snap.channels.filter((c) => !c.spacer && hit(c.name)).map((c) => item({ kind: "channel", id: c.id }, c.name, icon(c.hasPassword ? "lock" : "channel"), `depth-${Math.min(c.depth, 3)}`))
      : [];
    const people = shown({ kind: "client" })
      ? snap.clients.filter((c) => !c.isQuery && c.dbId && hit(c.name)).sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => item({ kind: "client", id: c.dbId }, c.name, icon("user")))
      : [];
    const all = [
      section("Du", hit("Meine Rechte") ? [item({ kind: "own" }, "Meine Rechte", icon("shield"))] : []),
      section("Servergruppen", groups(false), addButton(false)),
      section("Channelgruppen", groups(true), addButton(true)),
      section("Channels", channels),
      section("Personen", people),
    ].join("");
    const nothing = ed.onlyMine && own?.known && !groups(false).length && !groups(true).length && !channels.length && !people.length && !needle;
    return all + (nothing ? `<p class="perm-nav-note">Du darfst auf diesem Server keine Rechte ändern. Schalte unten um, wenn du trotzdem alles ansehen willst.</p>` : "");
  }

  // ── Drawing: one target ──────────────────────────────────

  const matches = (p, extra = "") => {
    const needle = ed.search.trim().toLowerCase();
    return !needle || p.name.includes(needle) || p.description.toLowerCase().includes(needle) || extra.toLowerCase().includes(needle);
  };
  const numberField = (kind, value, label, disabled, max = null) =>
    `<input class="input num" type="number" inputmode="numeric" step="1" data-perm="${kind}" value="${value ?? ""}" placeholder="–" aria-label="${esc(label)}"${max !== null && !disabled ? ` title="Du kannst bis ${max} vergeben."` : ""}${disabled ? " disabled" : ""}>`;

  /** One line of the complete list. */
  function advancedRow(p) {
    const e = ed.entries.get(p.id);
    const g = ed.entries.get(p.id | GRANT);
    const locked = !ed.editable || !mayGrant(p.id);
    const kind = ed.target.kind;
    const off = locked ? " disabled" : "";
    const value = p.name.startsWith("b_")
      ? `<div class="seg tri" role="radiogroup" aria-label="${esc(p.name)}">${[["", "–", "Nicht gesetzt"], ["1", "Ja", "Erlaubt"], ["0", "Nein", "Ausdrücklich nicht"]].map(([v, label, title]) => {
        const active = (e ? String(e.value === 0 ? 0 : 1) : "") === v;
        return `<button role="radio" aria-checked="${active}" class="${active ? "active" : ""}" data-perm="tri" data-v="${v}" title="${title}"${off}>${label}</button>`;
      }).join("")}</div>`
      : numberField("value", e?.value, p.name, locked, grantLimit(p.id));
    const flag = (name, label, allowed) => (allowed
      ? `<button class="flag${e?.[name] ? " on" : ""}" data-perm="flag" data-flag="${name}" aria-pressed="${!!e?.[name]}" title="${TIPS[name]}"${e && !locked ? "" : " disabled"}>${label}</button>` : "");
    return `
      <div class="perm-row${e || g ? " set" : ""}${locked ? " locked" : ""}" data-row="${p.id}">
        <div class="perm-name"><b>${esc(p.name)}</b><small>${esc(p.description)}</small></div>
        <div class="perm-value">${value}</div>
        <div class="perm-flags">${flag("negated", "Negiert", kind === "serverGroup")}${flag("skip", "Skip", kind === "serverGroup" || (kind === "client" && !ed.scope))}</div>
        <div class="perm-grant" title="${TIPS.grant}">${numberField("grant", g?.value, `Vergabe von ${p.name}`, locked, grantLimit(p.id))}</div>
      </div>`;
  }

  function advancedHtml() {
    const rows = catalog.list.filter((p) => matches(p)
      && (!ed.onlySet || ed.entries.has(p.id) || ed.entries.has(p.id | GRANT))
      && (!ed.onlyMine || mayGrant(p.id)));
    if (!rows.length) return emptyHtml();
    const sections = new Map();
    for (const p of rows) {
      const title = categoryOf(p.name);
      if (!sections.has(title)) sections.set(title, []);
      sections.get(title).push(p);
    }
    const order = [...CATEGORIES.map(([title]) => title), "Sonstiges"].filter((title) => sections.has(title));
    return `
      <div class="perm-cols"><span>Recht</span><span>Wert</span><span></span><span title="${TIPS.grant}">Vergabe</span></div>
      ${order.map((title) => `<div class="section">${title}</div>${sections.get(title).map(advancedRow).join("")}`).join("")}`;
  }

  /** The simple view's entries for this target, with the permissions the server knows. */
  function simpleItems() {
    const out = [];
    (ed.target.kind === "channel" ? SIMPLE_CHANNEL : SIMPLE).forEach(([title, items], t) => {
      items.forEach(([label, names, hint = ""], i) => {
        const perms = names.map(perm).filter(Boolean);
        if (perms.length) out.push({ key: `${t}-${i}`, title, label, hint, perms });
      });
    });
    return out;
  }

  function simpleRow(item) {
    const locked = !ed.editable || !item.perms.some((p) => mayGrant(p.id));
    const first = item.perms[0];
    let control;
    if (first.name.startsWith("b_")) {
      const on = item.perms.filter((p) => (ed.entries.get(p.id)?.value ?? 0) !== 0).length;
      const checked = on === 0 ? "false" : on === item.perms.length ? "true" : "mixed";
      control = `<button class="switch" role="switch" aria-checked="${checked}" data-perm="simple-switch" aria-label="${esc(item.label)}"${locked ? " disabled" : ""}></button>`;
    } else {
      control = numberField("simple-value", ed.entries.get(first.id)?.value, item.label, locked, grantLimit(first.id));
    }
    return `
      <div class="row perm-simple${locked ? " locked" : ""}" data-item="${item.key}">
        <div><b>${esc(item.label)}</b>${item.hint ? `<small>${esc(item.hint)}</small>` : ""}</div>
        ${control}
      </div>`;
  }

  function simpleHtml() {
    const items = simpleItems().filter((item) => item.perms.some((p) => matches(p, `${item.label} ${item.hint}`))
      && (!ed.onlyMine || item.perms.some((p) => mayGrant(p.id))));
    if (!items.length) return emptyHtml();
    let last = null;
    return items.map((item) => {
      const head = item.title !== last ? `<div class="section">${item.title}</div>` : "";
      last = item.title;
      return head + simpleRow(item);
    }).join("") + `<p class="perm-foot-note">Das sind die gängigen Rechte. Alle ${catalog.list.length} stehen unter „Erweitert“.</p>`;
  }

  function emptyHtml() {
    if (ed.search.trim()) return `<p class="perm-empty">Nichts gefunden für „${esc(ed.search.trim())}“.</p>`;
    if (ed.onlyMine && own?.known) return `<p class="perm-empty">Hier gibt es nichts, was du ändern darfst.<br><button class="btn small" data-perm="show-all">Trotzdem alles zeigen</button></p>`;
    return `<p class="perm-empty">Hier ist nichts gesetzt.</p>`;
  }

  function sourceLabel(s) {
    switch (s.layer) {
      case "serverGroup": return app.serverGroup(s.id1)?.name ?? `Servergruppe ${s.id1}`;
      case "channelGroup": return `${app.channelGroup(s.id2)?.name ?? `Channelgruppe ${s.id2}`} (Channelgruppe)`;
      case "channel": return `Channel ${app.channelById(s.id1)?.name ?? s.id1}`;
      default: return LAYER_LABEL[s.layer];
    }
  }

  /** What applies to somebody, and where each value comes from. */
  function overviewHtml() {
    const channel = app.channelById(ed.target.kind === "own" ? state.snap.ownChannelId : ed.overviewChannel)?.name;
    const bySource = new Map();
    for (const s of ed.sources) {
      if (!bySource.has(s.perm)) bySource.set(s.perm, []);
      bySource.get(s.perm).push(s);
    }
    const rows = catalog.list.filter((p) => (ed.effective.has(p.id) || ed.effective.has(p.id | GRANT)) && matches(p));
    const intro = `<p class="perm-intro">${ed.target.kind === "own" ? "Das gilt für dich" : `Das gilt für ${esc(targetName(ed.target))}`}${channel ? ` in „${esc(channel)}“` : ""}: alle Gruppen und Einzelrechte zusammengerechnet. Ändern lässt sich das dort, wo es herkommt.</p>`;
    if (!rows.length) return intro + emptyHtml();
    const value = (p, v) => (v === undefined ? "–" : p.name.startsWith("b_") ? (v ? "Ja" : "Nein") : String(v));
    let last = null;
    return intro + rows.map((p) => {
      const title = categoryOf(p.name);
      const head = title !== last ? `<div class="section">${title}</div>` : "";
      last = title;
      const grant = ed.effective.get(p.id | GRANT);
      const from = (bySource.get(p.id) ?? []).map((s) => `<span class="chip">${esc(sourceLabel(s))}: ${esc(value(p, s.value))}</span>`).join("");
      return `${head}
        <div class="perm-row view">
          <div class="perm-name"><b>${esc(p.name)}</b><small>${esc(p.description)}</small><div class="chips">${from}</div></div>
          <div class="perm-eff"><b>${esc(value(p, ed.effective.get(p.id)))}</b>${grant ? `<small>vergeben bis ${grant}</small>` : ""}</div>
        </div>`;
    }).join("");
  }

  function membersHtml() {
    const g = app.serverGroup(ed.target.id);
    if (!g) return emptyHtml();
    const inGroup = new Set(ed.members.map((m) => m.dbId));
    const candidates = state.snap.clients.filter((c) => !c.isQuery && c.dbId && !inGroup.has(c.dbId)).sort((a, b) => a.name.localeCompare(b.name));
    const add = mayAddTo(g) && candidates.length ? `
      <div class="perm-add">
        <select class="select" data-perm="member-pick" aria-label="Person aufnehmen"><option value="">Jemanden aufnehmen …</option>${candidates.map((c) => `<option value="${c.dbId}">${esc(c.name)}</option>`).join("")}</select>
      </div>` : "";
    const removable = mayRemoveFrom(g);
    const rows = ed.members.map((m) => `
      <div class="row perm-member">
        <div><b>${esc(m.name || "Unbekannt")}${person(m.dbId) ? ` <i class="online">online</i>` : ""}</b><small class="mono">${esc(m.uid)}</small></div>
        ${removable ? `<button class="btn small" data-perm="member-remove" data-id="${m.dbId}">Entfernen</button>` : ""}
      </div>`).join("");
    return add + (rows || `<p class="perm-empty">${g.id === state.snap.server.defaultServerGroup ? "Das ist die Standardgruppe: Wer in keiner anderen ist, gehört hierher." : "Diese Gruppe hat keine Mitglieder."}</p>`);
  }

  /** The ranks of one person: a switch per server group, and the channel group. */
  function ranksHtml() {
    const c = person(ed.target.id);
    if (!c) return `<p class="perm-empty">${esc(targetName(ed.target))} ist nicht mehr auf dem Server.</p>`;
    const standard = state.snap.server.defaultServerGroup;
    const rows = groupsOf(false).filter((g) => g.id !== standard).map((g) => {
      const member = c.serverGroupIds.includes(g.id);
      const allowed = member ? mayRemoveFrom(g) : mayAddTo(g);
      if (ed.onlyMine && !allowed && !member) return "";
      return `
        <div class="row perm-rank${allowed ? "" : " locked"}">
          <div class="perm-rank-name">${app.rankIcon(g.icon, "") || `<i class="perm-dot"></i>`}<b>${esc(g.name)}</b></div>
          <button class="switch" role="switch" aria-checked="${member}" data-perm="rank" data-id="${g.id}" aria-label="${esc(g.name)}"${allowed ? "" : " disabled"}></button>
        </div>`;
    }).join("");
    const channel = app.channelById(c.channel);
    const options = groupsOf(true).map((g) => `<option value="${g.id}" ${g.id === c.channelGroup ? "selected" : ""}>${esc(g.name)}</option>`).join("");
    return `
      <div class="section">Servergruppen</div>
      ${rows || `<p class="perm-empty">Es gibt keine Gruppe, die du vergeben darfst.</p>`}
      <div class="section">In „${esc(channel?.name ?? "")}“</div>
      <div class="row"><div><b>Channelgruppe</b><small>Gilt nur in diesem Channel.</small></div>
        <select class="select perm-pick" data-perm="channel-group" aria-label="Channelgruppe">${options}</select></div>`;
  }

  function bodyHtml() {
    if (ed.loading) return `<p class="perm-empty">Lädt …</p>`;
    if (ed.error) return `<p class="perm-empty error">${esc(ed.error)}</p>`;
    if (ed.target.kind === "own" || ed.tab === "overview") return overviewHtml();
    if (ed.tab === "members") return membersHtml();
    if (ed.tab === "ranks") return ranksHtml();
    const note = ed.editable ? "" : `<p class="perm-banner">${icon("lock")} Du darfst hier nichts ändern. Du siehst nur, was gesetzt ist.</p>`;
    return note + (ed.view === "simple" ? simpleHtml() : advancedHtml());
  }

  function barHtml() {
    const t = ed.target;
    const tabs = tabsOf(t);
    const listing = t.kind === "own" || ed.tab === "perms" || ed.tab === "overview";
    const seg = (name, options, current) => `<div class="seg" role="radiogroup">${options.map(([id, label]) =>
      `<button role="radio" aria-checked="${current === id}" class="${current === id ? "active" : ""}" data-perm="${name}" data-v="${id}">${label}</button>`).join("")}</div>`;
    const scope = t.kind === "client" && ed.tab !== "ranks" ? `
      <select class="select perm-pick" data-perm="scope" aria-label="Wo die Rechte gelten">
        <option value="">${ed.tab === "overview" ? "Im aktuellen Channel" : "Überall auf dem Server"}</option>
        ${state.snap.channels.filter((c) => !c.spacer).map((c) => `<option value="${c.id}" ${ed.scope === c.id ? "selected" : ""}>Nur in ${esc(c.name)}</option>`).join("")}
      </select>` : "";
    return `
      ${tabs.length ? seg("tab", tabs, ed.tab) : ""}
      ${t.kind !== "own" && ed.tab === "perms" ? seg("view", [["simple", "Einfach"], ["advanced", "Erweitert"]], ed.view) : ""}
      ${scope}
      ${listing ? `<label class="filter perm-search">${icon("search")}<input type="search" data-perm="search" placeholder="Recht suchen" value="${esc(ed.search)}" autocomplete="off" spellcheck="false"></label>` : ""}
      ${t.kind !== "own" && ed.tab === "perms" && ed.view === "advanced" ? `<label class="check perm-check"><input type="checkbox" data-perm="only-set" ${ed.onlySet ? "checked" : ""}> Nur gesetzte</label>` : ""}`;
  }

  function headHtml() {
    const t = ed.target;
    const group = t.kind === "serverGroup" || t.kind === "channelGroup";
    const channel = t.kind === "channelGroup";
    const tools = group && ed.editable ? `
      <button class="icon-btn" data-perm="group-rename" title="Umbenennen" aria-label="Gruppe umbenennen">${icon("edit")}</button>
      ${mayDelete(channel) ? `<button class="icon-btn leave" data-perm="group-delete" title="Löschen" aria-label="Gruppe löschen">${icon("trash")}</button>` : ""}` : "";
    return `<div class="perm-title"><h3>${esc(targetName(t))}</h3><span>${KIND[t.kind]}</span></div><div class="perm-tools">${tools}<button class="icon-btn" data-action="modal-close" aria-label="Schließen">${icon("x")}</button></div>`;
  }

  function footHtml() {
    const known = own?.known;
    return `
      <div class="row">
        <div><b>Nur was ich ändern darf</b><small>${known ? "Blendet aus, was dir der Server ohnehin verweigert." : "Der Server verrät nicht, was du darfst. Es wird alles gezeigt; was nicht geht, lehnt er ab."}</small></div>
        <button class="switch" role="switch" aria-checked="${known && ed.onlyMine}" data-perm="only-mine" aria-label="Nur was ich ändern darf"${known ? "" : " disabled"}></button>
      </div>`;
  }

  /**
   * Draws the editor. `part` limits it to what changed: "body" is the list
   * alone, "nav" everything around it, "list" both; only "all" also redraws the
   * bar with the search field and starts the list from the top.
   */
  function draw(part = "all") {
    if (!ed) return;
    ed.editable = ed.target.kind !== "own" && mayEdit(ed.target);
    const modal = $("modal-root").querySelector(".modal.perms");
    if (!modal) {
      $("modal-root").innerHTML = `
        <div class="scrim" data-action="modal-dismiss">
          <div class="modal settings perms" role="dialog" aria-modal="true" aria-label="Rechte">
            <aside class="settings-nav perm-nav">
              <h3>Rechte</h3>
              <label class="filter">${icon("search")}<input type="search" data-perm="nav-filter" placeholder="Gruppe, Channel, Person" autocomplete="off" spellcheck="false"></label>
              <nav class="settings-tabs perm-targets" role="tablist">${navHtml()}</nav>
              <div class="perm-nav-foot">${footHtml()}</div>
            </aside>
            <div class="settings-main">
              <div class="modal-head perm-head">${headHtml()}</div>
              <div class="perm-bar">${barHtml()}</div>
              <div class="modal-body perm-body">${bodyHtml()}</div>
            </div>
          </div>
        </div>`;
      return;
    }
    const box = modal.querySelector(".perm-body");
    const scroll = part === "all" ? 0 : box.scrollTop;
    if (part !== "body") {
      modal.querySelector(".perm-targets").innerHTML = navHtml();
      modal.querySelector(".perm-nav-foot").innerHTML = footHtml();
      modal.querySelector(".perm-head").innerHTML = headHtml();
    }
    if (part === "all") modal.querySelector(".perm-bar").innerHTML = barHtml();
    if (part === "nav") return;
    box.innerHTML = bodyHtml();
    box.scrollTop = scroll;
  }

  /** Redraws the one line that shows permission `id` (or its grant). */
  function redraw(id) {
    if (!ed || ed.tab !== "perms") return;
    const base = id & ~GRANT;
    const box = $("modal-root").querySelector(".perm-body");
    if (!box) return;
    if (ed.view === "advanced") {
      const row = box.querySelector(`[data-row="${base}"]`);
      const p = catalog.byId.get(base);
      if (row && p) row.outerHTML = advancedRow(p);
    } else {
      const item = simpleItems().find((x) => x.perms.some((p) => p.id === base));
      const row = item && box.querySelector(`[data-item="${item.key}"]`);
      if (row) row.outerHTML = simpleRow(item);
    }
  }

  // ── Input ────────────────────────────────────────────────

  const rowId = (el) => Number(el.closest("[data-row]")?.dataset.row);
  const itemOf = (el) => simpleItems().find((x) => x.key === el.closest("[data-item]")?.dataset.item);

  async function onClick(e) {
    const el = e.target.closest("[data-perm]");
    if (!el || !ed || el.disabled) return;
    const t = ed.target;
    switch (el.dataset.perm) {
      case "target": {
        const kind = el.dataset.kind;
        return select(kind === "own" ? { kind } : { kind, id: Number(el.dataset.id) });
      }
      case "tab": ed.tab = el.dataset.v; ed.search = ""; return load();
      case "view": ed.view = lastView = el.dataset.v; return draw();
      case "only-mine": ed.onlyMine = !ed.onlyMine; return draw("list");
      case "show-all": ed.onlyMine = false; return draw("list");
      case "tri": {
        const id = rowId(el);
        return setValue(id, el.dataset.v === "" ? null : Number(el.dataset.v));
      }
      case "flag": {
        const id = rowId(el);
        const current = ed.entries.get(id);
        if (current) change(id, { ...current, [el.dataset.flag]: !current[el.dataset.flag] });
        return;
      }
      case "simple-switch": {
        const item = itemOf(el);
        if (!item) return;
        const on = el.getAttribute("aria-checked") !== "true";
        for (const p of item.perms) {
          if (!mayGrant(p.id)) continue;
          const current = ed.entries.get(p.id);
          if (on && (current?.value ?? 0) === 0) change(p.id, { value: 1, negated: current?.negated ?? false, skip: current?.skip ?? false });
          else if (!on && current) change(p.id, null);
        }
        return;
      }
      case "rank": {
        const c = person(t.id);
        if (!c) return;
        const group = Number(el.dataset.id);
        const member = c.serverGroupIds.includes(group);
        el.setAttribute("aria-checked", String(!member));
        const reply = await ask({ op: member ? "removeMember" : "addMember", group, dbId: c.dbId });
        if (reply.error) toast(failure(reply), "error");
        else ownStale = true;
        // The new ranks come with the server's next update; until then show what is true.
        if (reply.error && ed) draw("body");
        return;
      }
      case "member-remove": {
        const reply = await ask({ op: "removeMember", group: t.id, dbId: Number(el.dataset.id) });
        if (reply.error) return toast(failure(reply), "error");
        ownStale = true;
        return ed && load();
      }
      case "group-new": return newGroup(el.dataset.channel === "true");
      case "group-rename": return renameGroup();
      case "group-delete": return deleteGroup();
    }
  }

  function onInput(e) {
    if (!ed) return;
    if (e.target.dataset.perm === "search") {
      ed.search = e.target.value;
      draw("body");
    } else if (e.target.dataset.perm === "nav-filter") {
      ed.navFilter = e.target.value;
      $("modal-root").querySelector(".perm-targets").innerHTML = navHtml();
    }
  }

  async function onChange(e) {
    const el = e.target;
    if (!ed || !el.dataset?.perm) return;
    const t = ed.target;
    switch (el.dataset.perm) {
      case "value": return setValue(rowId(el), readNumber(el));
      case "grant": return setValue(rowId(el) | GRANT, readNumber(el));
      case "simple-value": {
        const item = itemOf(el);
        return item && setValue(item.perms[0].id, readNumber(el));
      }
      case "only-set": ed.onlySet = el.checked; return draw("body");
      case "scope": ed.scope = Number(el.value) || null; return load();
      case "member-pick": {
        if (!el.value) return;
        const reply = await ask({ op: "addMember", group: t.id, dbId: Number(el.value) });
        if (reply.error) toast(failure(reply), "error");
        else ownStale = true;
        return ed && load();
      }
      case "channel-group": {
        const c = person(t.id);
        if (!c) return;
        const reply = await ask({ op: "setChannelGroup", group: Number(el.value), channelId: c.channel, dbId: c.dbId });
        if (reply.error) { toast(failure(reply), "error"); if (ed) draw("body"); } else ownStale = true;
      }
    }
  }

  // ── Groups themselves ────────────────────────────────────
  //
  // Asking for a name replaces the editor with a small dialog; afterwards the
  // editor comes back where it was.

  async function newGroup(channel) {
    const keep = ed;
    const name = await app.prompt({ title: channel ? "Neue Channelgruppe" : "Neue Servergruppe", label: "Name", confirm: "Anlegen", maxLength: 30 });
    if (name !== null) {
      const reply = await ask({ op: "createGroup", channel, name });
      if (reply.error) toast(failure(reply), "error");
      else toast(`„${name.trim()}“ ist angelegt.`);
    }
    reopen(keep);
  }

  async function renameGroup() {
    const keep = ed;
    const channel = keep.target.kind === "channelGroup";
    const name = await app.prompt({ title: "Gruppe umbenennen", label: "Name", value: targetName(keep.target), confirm: "Umbenennen", maxLength: 30 });
    if (name !== null && name.trim() !== targetName(keep.target)) {
      const reply = await ask({ op: "renameGroup", channel, id: keep.target.id, name });
      if (reply.error) toast(failure(reply), "error");
    }
    reopen(keep);
  }

  async function deleteGroup() {
    const keep = ed;
    const channel = keep.target.kind === "channelGroup";
    const name = targetName(keep.target);
    const yes = await app.confirmDialog({ title: `„${name}“ löschen?`, text: "Die Gruppe und alle ihre Rechte sind danach weg. Das geht nur, solange sie keine Mitglieder hat.", confirm: "Löschen", danger: true });
    if (yes) {
      const reply = await ask({ op: "deleteGroup", channel, id: keep.target.id });
      if (reply.error) toast(failure(reply), "error");
      else {
        toast(`„${name}“ ist gelöscht.`);
        keep.target = { kind: "own" };
      }
    }
    reopen(keep);
  }

  // ── Opening and closing ──────────────────────────────────

  function attach() {
    const root = $("modal-root");
    root.addEventListener("click", onClick);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
    app.setModalCleanup(() => {
      root.removeEventListener("click", onClick);
      root.removeEventListener("input", onInput);
      root.removeEventListener("change", onChange);
      ed = null;
    });
  }

  function reopen(keep) {
    if (state.status !== "connected" || !state.snap) return;
    app.closeModal();
    ed = keep;
    attach();
    select(keep.target, keep.tab);
  }

  /** Opens the editor, at `target` if one is given. */
  async function open(target = null, tab = null) {
    app.closeMenu();
    app.closeModal();
    if (state.status !== "connected" || !state.snap) return;
    ed = {
      target: target ?? { kind: "own" }, tab: tab ?? "perms", scope: null, view: lastView,
      onlyMine: true, onlySet: false, search: "", navFilter: "", ticket: 0,
      entries: new Map(), members: [], sources: [], effective: new Map(), overviewChannel: null,
      loading: true, error: null, editable: false,
    };
    const mine = ed;
    attach();
    catalog ? draw() : ($("modal-root").innerHTML = `<div class="scrim" data-action="modal-dismiss"><div class="modal narrow"><div class="modal-body"><p class="perm-empty">Rechte werden geladen …</p></div></div></div>`);
    const error = await ensureCatalog();
    if (ed !== mine) return;
    if (error) {
      app.closeModal();
      toast(`Die Rechte lassen sich nicht laden. ${error}`, "error");
      return;
    }
    await ensureOwn();
    if (ed !== mine) return;
    if (!$("modal-root").querySelector(".modal.perms")) $("modal-root").innerHTML = "";
    select(ed.target, tab);
  }

  /** The server sent news: groups, channels or people may have changed. */
  function onSnapshot() {
    if (!ed || ed.loading || !$("modal-root").querySelector(".modal.perms")) return;
    if (own && own.key !== ownKey()) ownStale = true;
    // Typing must not be interrupted: only what cannot hold a cursor is redrawn.
    const typing = document.activeElement?.closest?.(".perm-body");
    draw(typing ? "nav" : ed.tab === "ranks" || ed.tab === "members" ? "list" : "nav");
  }

  return { open, onReply, onSnapshot, reset };
}
