// The permissions of the made-up server: enough of a TeamSpeak server's rules
// to try the permission editor in a browser, refusals included.

import { PERMISSION_LIST } from "./mock-permlist.js";

const GRANT = 0x8000;
/** Layers in the order they override each other. */
const LAYERS = ["serverGroup", "client", "channel", "channelGroup", "channelClient"];

/**
 * `world` is the mock's state: `serverGroups` and `channelGroups` (arrays that
 * may be changed), `clients()` with `{ id, dbId, name, channel, groups, channelGroup }`,
 * `groupIds(client)`, `ownDbId()`, `emit(event)` and `refresh()`.
 */
export function createPermMock(world) {
  const catalog = PERMISSION_LIST.map(([name, description], i) => ({ id: i + 1, name, description }));
  const idOf = (name) => catalog.find((p) => p.name === name).id;
  const store = new Map();
  const bag = (key) => store.get(key) ?? store.set(key, new Map()).get(key);
  const put = (key, name, value, grant = 0, flags = {}) => {
    const id = idOf(name);
    bag(key).set(id, { perm: id, value, negated: false, skip: false, ...flags });
    if (grant) bag(key).set(id | GRANT, { perm: id | GRANT, value: grant, negated: false, skip: false });
  };

  // The admins may do nearly everything and hand most of it on; what belongs
  // to whoever runs the machine is not theirs to give.
  const special = { i_client_max_avatar_filesize: 200000, i_client_ban_max_bantime: -1, i_group_sort_id: 10, i_icon_id: 300, i_client_max_idletime: 0, i_group_show_name_in_tree: 0 };
  for (const p of catalog) {
    if (/^[bi]_serverinstance_|^b_virtualserver_(create|delete|start_any|stop_any|change_)|^b_serverquery_|modify_power_ignore/.test(p.name)) continue;
    const grant = /^b_virtualserver_modify_|^i_ft_quota|^i_icon_id|^i_group_sort_id/.test(p.name) ? 0 : 75;
    // What a channel or a group asks of others is not something a person has,
    // but the admins may set it.
    if (/needed|_depth$|auto_update|codec_|^b_client_(force|is_sticky|ignore_sticky)|skip_channelgroup|group_inheritance/.test(p.name)) {
      bag("serverGroup:6").set(p.id | GRANT, { perm: p.id | GRANT, value: 75, negated: false, skip: false });
      continue;
    }
    put("serverGroup:6", p.name, special[p.name] ?? (p.name.startsWith("b_") ? 1 : 75), grant);
  }
  for (const name of ["b_channel_join_permanent", "b_channel_join_semi_permanent", "b_channel_join_temporary", "b_client_channel_textmessage_send", "b_channel_create_temporary", "b_client_modify_own_description"]) put("serverGroup:7", name, 1);
  for (const [name, value] of [["i_channel_join_power", 25], ["i_channel_subscribe_power", 25], ["i_client_talk_power", 25], ["i_client_poke_power", 25], ["i_client_private_textmessage_power", 25], ["i_client_max_avatar_filesize", 100000], ["i_group_sort_id", 20]]) put("serverGroup:7", name, value);
  for (const name of ["b_channel_join_permanent", "b_channel_join_semi_permanent", "b_channel_join_temporary", "b_client_channel_textmessage_send", "b_client_permissionoverview_own"]) put("serverGroup:8", name, 1);
  put("serverGroup:8", "i_channel_subscribe_power", 10);
  put("serverGroup:8", "i_client_talk_power", 0, 0, { negated: true });
  put("serverGroup:9", "i_client_talk_power", 50);
  put("serverGroup:9", "b_client_is_priority_speaker", 1);
  for (const [name, value] of [["i_client_kick_from_channel_power", 50], ["i_channel_modify_power", 50], ["i_client_talk_power", 50], ["b_channel_modify_name", 1], ["b_channel_modify_topic", 1], ["b_channel_modify_description", 1]]) put("channelGroup:5", name, value);
  put("channel:8", "i_channel_needed_join_power", 20);
  put("channel:9", "i_client_needed_talk_power", 40);
  put("client:111", "i_client_talk_power", 60, 0, { skip: true });

  const key = (t) => (t.kind === "channelClient" ? `channelClient:${t.channelId}:${t.dbId}` : `${t.kind}:${t.id ?? t.dbId}`);
  const client = (dbId) => world.clients().find((c) => c.dbId === dbId);

  function overview(dbId, channelId) {
    const c = client(dbId);
    const sources = [];
    const add = (layer, id1, id2, k) => { for (const e of bag(k).values()) sources.push({ layer, id1, id2, ...e }); };
    for (const sg of c ? world.groupIds(c) : [8]) add("serverGroup", sg, 0, `serverGroup:${sg}`);
    add("client", dbId, 0, `client:${dbId}`);
    add("channel", channelId, 0, `channel:${channelId}`);
    const cg = c?.channelGroup ?? 8;
    add("channelGroup", channelId, cg, `channelGroup:${cg}`);
    add("channelClient", channelId, dbId, `channelClient:${channelId}:${dbId}`);

    const perms = [...new Set(sources.map((s) => s.perm))].sort((a, b) => a - b);
    const effective = perms.map((perm) => {
      const of = (layer) => sources.filter((s) => s.perm === perm && s.layer === layer);
      const groups = of("serverGroup");
      const negated = groups.some((s) => s.negated);
      let value = groups.length ? Math[negated ? "min" : "max"](...groups.map((s) => s.value)) : undefined;
      let skip = groups.some((s) => s.skip);
      for (const layer of LAYERS.slice(1)) {
        const last = of(layer).at(-1);
        if (!last || (skip && (layer === "channel" || layer === "channelGroup"))) continue;
        value = last.value;
        if (layer === "client") skip ||= last.skip;
      }
      return { perm, value, negated, skip };
    });
    return { sources, effective };
  }

  /** What the user of the preview may do, where they are. */
  function mine() {
    const me = client(world.ownDbId());
    const values = new Map(overview(me.dbId, me.channel).effective.map((e) => [e.perm, e.value]));
    return (name) => values.get(typeof name === "number" ? name : idOf(name)) ?? 0;
  }
  const groupOf = (t) => (t.kind === "serverGroup" ? world.serverGroups : world.channelGroups).find((g) => g.id === t.id);

  const REFUSED = { error: "Dafür fehlt dir ein Recht." };
  const NO_GROUP = { error: "Du darfst diese Gruppe nicht ändern." };

  function answer(request) {
    const own = mine();
    const filled = (extra) => ({ answer: { perms: [], entries: [], sources: [], effective: [], members: [], ...extra } });
    const target = request.target;
    switch (request.op) {
      case "catalog": return filled({ perms: catalog });
      case "list": return filled({ entries: [...bag(key(target)).values()] });
      case "overview": return filled(overview(request.dbId, request.channelId));
      case "set":
      case "remove": {
        if (target.kind === "serverGroup" || target.kind === "channelGroup") {
          if (own("i_group_modify_power") < (groupOf(target)?.needed ?? 75)) return NO_GROUP;
        }
        const limit = own((request.perm & ~GRANT) | GRANT);
        if (!limit || (request.op === "set" && Math.abs(request.value) > limit && request.value !== -1)) {
          return { error: "Du darfst dieses Recht nicht vergeben, oder nicht mit einem so hohen Wert." };
        }
        if (request.op === "remove") bag(key(target)).delete(request.perm);
        else bag(key(target)).set(request.perm, { perm: request.perm, value: request.value, negated: request.negated, skip: request.skip });
        return filled({});
      }
      case "members": {
        const g = world.serverGroups.find((x) => x.id === request.group);
        const members = world.clients().filter((c) => world.groupIds(c).includes(request.group) && request.group !== 8)
          .map((c) => ({ dbId: c.dbId, name: c.name, uid: `mock${String(c.id).padStart(4, "0")}AAAAAAAAAAAAAAAAAAA=` }));
        if (g?.name === "Admin") members.push({ dbId: 900, name: "Opa Heinz", uid: "mock0900AAAAAAAAAAAAAAAAAAA=" });
        return filled({ members });
      }
      case "addMember":
      case "removeMember": {
        const g = world.serverGroups.find((x) => x.id === request.group);
        const c = client(request.dbId);
        if (!g || (g.needed ?? 75) > own("i_group_modify_power")) return NO_GROUP;
        if (!c) return filled({});
        c.groups = (c.groups ?? []).filter((name) => name !== g.name);
        if (request.op === "addMember") c.groups.push(g.name);
        world.refresh();
        return filled({});
      }
      case "setChannelGroup": {
        const c = client(request.dbId);
        if (c) c.channelGroup = request.group;
        world.refresh();
        return filled({});
      }
      case "createGroup": {
        const list = request.channel ? world.channelGroups : world.serverGroups;
        if (list.some((g) => g.name === request.name.trim())) return { error: "Der Server lehnt ab: database duplicate entry" };
        list.push({ id: Math.max(...list.map((g) => g.id)) + 1, name: request.name.trim(), icon: 0, sortId: 50 });
        world.refresh();
        return filled({});
      }
      case "renameGroup": {
        const list = request.channel ? world.channelGroups : world.serverGroups;
        const g = list.find((x) => x.id === request.id);
        if (!g) return REFUSED;
        if (!request.channel) for (const c of world.clients()) c.groups = (c.groups ?? []).map((name) => (name === g.name ? request.name.trim() : name));
        g.name = request.name.trim();
        world.refresh();
        return filled({});
      }
      case "deleteGroup": {
        const list = request.channel ? world.channelGroups : world.serverGroups;
        const g = list.find((x) => x.id === request.id);
        if (!g) return REFUSED;
        const used = request.channel
          ? world.clients().some((c) => (c.channelGroup ?? 8) === g.id)
          : world.clients().some((c) => world.groupIds(c).includes(g.id));
        if (used) return { error: "Die Gruppe hat noch Mitglieder." };
        list.splice(list.indexOf(g), 1);
        world.refresh();
        return filled({});
      }
      default: return REFUSED;
    }
  }

  /** Answers like the server would, a moment later. */
  return function request({ id, request: asked }) {
    setTimeout(() => {
      let reply;
      try { reply = answer(asked); } catch (error) { reply = { error: `Der Server lehnt ab: ${error}` }; }
      world.emit({ type: "perms", id, error: reply.error ?? null, missing: reply.missing ?? null, answer: reply.answer ?? { perms: [], entries: [], sources: [], effective: [], members: [] } });
    }, 120);
  };
}
