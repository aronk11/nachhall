//! The server's permissions: asking who may do what, and changing it.
//!
//! Every request is one command to the server. Its answer comes as a
//! notification followed by the line that ends the command, so requests are
//! sent one at a time and whatever fits and arrives in between belongs to the
//! one that is open.

use std::collections::BTreeMap;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tsclientlib::{InMessage, PermissionType, TsError};
use tsproto_packets::packets::{Direction, Flags, OutCommand, PacketType};

/// Added to the id of a permission, this names its grant: how much of that
/// permission somebody may hand out to others.
pub const GRANT: u32 = 0x8000;
/// Group names longer than this are refused by every server.
const MAX_NAME: usize = 30;

/// What a permission is set on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Target {
	ServerGroup { id: u64 },
	ChannelGroup { id: u64 },
	Channel { id: u64 },
	Client { db_id: u64 },
	/// One person in one channel only.
	ChannelClient { channel_id: u64, db_id: u64 },
}

impl Target {
	/// The word TeamSpeak's commands for this kind of target start with.
	fn word(self) -> &'static str {
		match self {
			Self::ServerGroup { .. } => "servergroup",
			Self::ChannelGroup { .. } => "channelgroup",
			Self::Channel { .. } => "channel",
			Self::Client { .. } => "client",
			Self::ChannelClient { .. } => "channelclient",
		}
	}

	fn write(self, command: &mut OutCommand) {
		match self {
			Self::ServerGroup { id } => command.write_arg("sgid", &id),
			Self::ChannelGroup { id } => command.write_arg("cgid", &id),
			Self::Channel { id } => command.write_arg("cid", &id),
			Self::Client { db_id } => command.write_arg("cldbid", &db_id),
			Self::ChannelClient { channel_id, db_id } => {
				command.write_arg("cid", &channel_id);
				command.write_arg("cldbid", &db_id);
			}
		}
	}
}

/// What the UI may ask of the server. Nothing else is ever sent for it.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
	/// Every permission the server knows: id, name and description.
	Catalog,
	/// The permissions set on a target.
	List { target: Target },
	Set { target: Target, perm: u32, value: i32, negated: bool, skip: bool },
	Remove { target: Target, perm: u32 },
	/// Everything that applies to one person in one channel, with its origin.
	Overview { channel_id: u64, db_id: u64 },
	/// The people in a server group.
	Members { group: u64 },
	AddMember { group: u64, db_id: u64 },
	RemoveMember { group: u64, db_id: u64 },
	SetChannelGroup { group: u64, channel_id: u64, db_id: u64 },
	CreateGroup { channel: bool, name: String },
	RenameGroup { channel: bool, id: u64, name: String },
	/// Only empty groups go: the server refuses while a group has members.
	DeleteGroup { channel: bool, id: u64 },
}

fn command(name: &str) -> OutCommand { OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, name) }

fn group_word(channel: bool) -> &'static str { if channel { "channelgroup" } else { "servergroup" } }

fn group_id(channel: bool) -> &'static str { if channel { "cgid" } else { "sgid" } }

impl Request {
	/// Why this request is not sent, if it is not worth asking the server.
	pub fn refuse(&self) -> Option<&'static str> {
		match self {
			Self::CreateGroup { name, .. } | Self::RenameGroup { name, .. } => {
				let length = name.trim().chars().count();
				(length == 0 || length > MAX_NAME).then_some("Der Name braucht 1 bis 30 Zeichen.")
			}
			Self::Set { perm, .. } | Self::Remove { perm, .. } => {
				(*perm == 0 || *perm > u32::from(u16::MAX)).then_some("Dieses Recht gibt es nicht.")
			}
			_ => None,
		}
	}

	/// Whether an empty answer is a fine answer: servers report "nothing
	/// found" as an error when a list has no entries.
	pub fn may_be_empty(&self) -> bool {
		matches!(self, Self::List { .. } | Self::Overview { .. } | Self::Members { .. })
	}

	/// The command that asks the server for this.
	pub fn command(&self) -> OutCommand {
		match self {
			Self::Catalog => command("permissionlist"),
			Self::List { target } => {
				let mut c = command(&format!("{}permlist", target.word()));
				target.write(&mut c);
				c
			}
			Self::Set { target, perm, value, negated, skip } => {
				let mut c = command(&format!("{}addperm", target.word()));
				target.write(&mut c);
				c.write_arg("permid", perm);
				c.write_arg("permvalue", value);
				// Only these kinds of target know the two switches.
				if matches!(target, Target::ServerGroup { .. }) {
					c.write_arg("permnegated", &u8::from(*negated));
				}
				if matches!(target, Target::ServerGroup { .. } | Target::Client { .. }) {
					c.write_arg("permskip", &u8::from(*skip));
				}
				c
			}
			Self::Remove { target, perm } => {
				let mut c = command(&format!("{}delperm", target.word()));
				target.write(&mut c);
				c.write_arg("permid", perm);
				c
			}
			Self::Overview { channel_id, db_id } => {
				let mut c = command("permoverview");
				c.write_arg("cid", channel_id);
				c.write_arg("cldbid", db_id);
				c.write_arg("permid", &0);
				c
			}
			Self::Members { group } => {
				let mut c = command("servergroupclientlist");
				c.write_arg("sgid", group);
				// A switch: written without a value.
				c.write_arg("-names", &"");
				c
			}
			Self::AddMember { group, db_id } | Self::RemoveMember { group, db_id } => {
				let add = matches!(self, Self::AddMember { .. });
				let mut c = command(if add { "servergroupaddclient" } else { "servergroupdelclient" });
				c.write_arg("sgid", group);
				c.write_arg("cldbid", db_id);
				c
			}
			Self::SetChannelGroup { group, channel_id, db_id } => {
				let mut c = command("setclientchannelgroup");
				c.write_arg("cgid", group);
				c.write_arg("cid", channel_id);
				c.write_arg("cldbid", db_id);
				c
			}
			Self::CreateGroup { channel, name } => {
				let mut c = command(&format!("{}add", group_word(*channel)));
				c.write_arg("name", &name.trim());
				// 1 is an ordinary group, not a template and not one for queries.
				c.write_arg("type", &1);
				c
			}
			Self::RenameGroup { channel, id, name } => {
				let mut c = command(&format!("{}rename", group_word(*channel)));
				c.write_arg(group_id(*channel), id);
				c.write_arg("name", &name.trim());
				c
			}
			Self::DeleteGroup { channel, id } => {
				let mut c = command(&format!("{}del", group_word(*channel)));
				c.write_arg(group_id(*channel), id);
				c.write_arg("force", &0);
				c
			}
		}
	}
}

/// A permission as the server describes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermInfo {
	pub id: u32,
	pub name: String,
	pub description: String,
}

/// A permission as it is set somewhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
	pub perm: u32,
	pub value: i32,
	pub negated: bool,
	pub skip: bool,
}

/// Where a permission of a person comes from. Later layers win over earlier ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Layer {
	ServerGroup,
	Client,
	Channel,
	ChannelGroup,
	ChannelClient,
}

/// One line of a person's overview: a permission and the place it is set at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
	pub layer: Layer,
	/// The server group, or the channel for everything set in a channel.
	pub id1: u64,
	/// The channel group, for [`Layer::ChannelGroup`].
	pub id2: u64,
	#[serde(flatten)]
	pub entry: Entry,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
	pub db_id: u64,
	pub name: String,
	pub uid: String,
}

/// What came back for a request. Only the part that was asked for is filled.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
	pub perms: Vec<PermInfo>,
	pub entries: Vec<Entry>,
	pub sources: Vec<Source>,
	/// What the sources add up to: the value that counts for each permission.
	pub effective: Vec<Entry>,
	pub members: Vec<Member>,
}

impl Answer {
	/// Takes in a message from the server if it answers `request`.
	pub fn take(&mut self, request: &Request, msg: &InMessage) {
		let entry = |perm: Option<tsclientlib::Permission>, value, negated, skip| {
			perm.map(|p| Entry { perm: p.0, value, negated, skip })
		};
		match (request, msg) {
			(Request::Catalog, InMessage::PermList(list)) => {
				// The same message also carries where the server's own groups of
				// permissions end; those lines have no permission in them.
				self.perms.extend(list.iter().filter_map(|p| {
					Some(PermInfo {
						id: p.permission_id?.0,
						name: p.permission_name.clone()?,
						description: p.permission_description.clone().unwrap_or_default(),
					})
				}));
			}
			(Request::List { target: Target::ServerGroup { .. } }, InMessage::ServerGroupPermList(list)) => {
				self.entries.extend(list.iter().filter_map(|p| {
					entry(p.permission_id, p.permission_value, p.permission_negated, p.permission_skip)
				}));
			}
			(Request::List { target: Target::ChannelGroup { .. } }, InMessage::ChannelGroupPermList(list)) => {
				self.entries.extend(list.iter().filter_map(|p| {
					entry(p.permission_id, p.permission_value, p.permission_negated, p.permission_skip)
				}));
			}
			(Request::List { target: Target::Channel { .. } }, InMessage::ChannelPermList(list)) => {
				self.entries.extend(list.iter().filter_map(|p| {
					entry(Some(p.permission_id), p.permission_value, p.permission_negated, p.permission_skip)
				}));
			}
			(Request::List { target: Target::Client { .. } }, InMessage::ClientPermList(list)) => {
				self.entries.extend(list.iter().filter_map(|p| {
					entry(p.permission_id, p.permission_value, p.permission_negated, p.permission_skip)
				}));
			}
			(Request::List { target: Target::ChannelClient { .. } }, InMessage::ChannelClientPermList(list)) => {
				self.entries.extend(list.iter().filter_map(|p| {
					entry(p.permission_id, p.permission_value, p.permission_negated, p.permission_skip)
				}));
			}
			(Request::Overview { .. }, InMessage::PermOverview(list)) => {
				self.sources.extend(list.iter().map(|p| Source {
					layer: match p.permission_type {
						PermissionType::ServerGroup => Layer::ServerGroup,
						PermissionType::GlobalClient => Layer::Client,
						PermissionType::Channel => Layer::Channel,
						PermissionType::ChannelGroup => Layer::ChannelGroup,
						PermissionType::ChannelClient => Layer::ChannelClient,
					},
					id1: p.id1,
					id2: p.id2,
					entry: Entry {
						perm: p.permission_id.0,
						value: p.permission_value,
						negated: p.permission_negated,
						skip: p.permission_skip,
					},
				}));
				self.effective = effective(&self.sources);
			}
			(Request::Members { .. }, InMessage::ServerGroupClientList(list)) => {
				self.members.extend(list.iter().map(|m| Member {
					db_id: m.client_db_id.0,
					name: m.name.clone().unwrap_or_default(),
					uid: m.uid.as_ref().map(|u| BASE64.encode(&u.0)).unwrap_or_default(),
				}));
			}
			_ => {}
		}
	}
}

/// What a person's permissions add up to. TeamSpeak's order: the server groups
/// together (the highest value, or the lowest once one of them negates), then
/// what is set on the person, the channel, the channel group and at last on the
/// person in that channel. A "skip" on the first two keeps the channel and its
/// group from changing the value.
pub fn effective(sources: &[Source]) -> Vec<Entry> {
	let mut by_perm: BTreeMap<u32, Vec<&Source>> = BTreeMap::new();
	for source in sources {
		by_perm.entry(source.entry.perm).or_default().push(source);
	}
	by_perm
		.into_iter()
		.filter_map(|(perm, list)| {
			let of = |layer: Layer| list.iter().filter(move |s| s.layer == layer).map(|s| s.entry);
			let mut value = None;
			let mut skip = false;
			let negated = of(Layer::ServerGroup).any(|e| e.negated);
			let groups = of(Layer::ServerGroup).map(|e| e.value);
			if let Some(v) = if negated { groups.min() } else { groups.max() } {
				value = Some(v);
				skip = of(Layer::ServerGroup).any(|e| e.skip);
			}
			if let Some(e) = of(Layer::Client).last() {
				value = Some(e.value);
				skip |= e.skip;
			}
			if !skip {
				for layer in [Layer::Channel, Layer::ChannelGroup] {
					if let Some(e) = of(layer).last() {
						value = Some(e.value);
					}
				}
			}
			if let Some(e) = of(Layer::ChannelClient).last() {
				value = Some(e.value);
			}
			value.map(|value| Entry { perm, value, negated, skip })
		})
		.collect()
}

/// Says in plain words why the server refused.
pub fn explain(error: &TsError) -> String {
	match error {
		TsError::PermissionsClientInsufficient => "Dafür fehlt dir ein Recht.".into(),
		TsError::PermissionsInsufficientGroupPower => "Du darfst diese Gruppe nicht ändern.".into(),
		TsError::PermissionsInsufficientPermissionPower => {
			"Du darfst dieses Recht nicht vergeben, oder nicht mit einem so hohen Wert.".into()
		}
		TsError::PermissionsGroupNotEmpty => "Die Gruppe hat noch Mitglieder.".into(),
		other => format!("Der Server lehnt ab: {other}"),
	}
}

/// Whether the server only means "there is nothing in this list".
pub fn is_empty_result(error: &TsError) -> bool {
	matches!(error, TsError::DatabaseEmptyResult | TsError::PermissionEmptyResult)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn text(request: &Request) -> String {
		String::from_utf8(request.command().into_packet().content().to_vec()).unwrap()
	}

	fn source(layer: Layer, perm: u32, value: i32) -> Source {
		Source { layer, id1: 1, id2: 0, entry: Entry { perm, value, negated: false, skip: false } }
	}

	#[test]
	fn requests_become_the_servers_commands() {
		let group = Target::ServerGroup { id: 6 };
		assert_eq!(text(&Request::Catalog), "permissionlist");
		assert_eq!(text(&Request::List { target: group }), "servergrouppermlist sgid=6");
		assert_eq!(
			text(&Request::List { target: Target::ChannelClient { channel_id: 4, db_id: 9 } }),
			"channelclientpermlist cid=4 cldbid=9"
		);
		assert_eq!(
			text(&Request::Set { target: group, perm: 146, value: 75, negated: false, skip: true }),
			"servergroupaddperm sgid=6 permid=146 permvalue=75 permnegated=0 permskip=1"
		);
		assert_eq!(
			text(&Request::Set { target: Target::Channel { id: 3 }, perm: 7, value: -1, negated: true, skip: true }),
			"channeladdperm cid=3 permid=7 permvalue=-1"
		);
		assert_eq!(
			text(&Request::Set { target: Target::Client { db_id: 2 }, perm: 7, value: 1, negated: true, skip: true }),
			"clientaddperm cldbid=2 permid=7 permvalue=1 permskip=1"
		);
		assert_eq!(
			text(&Request::Remove { target: Target::ChannelGroup { id: 5 }, perm: GRANT + 7 }),
			"channelgroupdelperm cgid=5 permid=32775"
		);
		assert_eq!(text(&Request::Overview { channel_id: 1, db_id: 2 }), "permoverview cid=1 cldbid=2 permid=0");
		assert_eq!(text(&Request::Members { group: 6 }), "servergroupclientlist sgid=6 -names");
		assert_eq!(text(&Request::RemoveMember { group: 6, db_id: 2 }), "servergroupdelclient sgid=6 cldbid=2");
		assert_eq!(
			text(&Request::SetChannelGroup { group: 5, channel_id: 1, db_id: 2 }),
			"setclientchannelgroup cgid=5 cid=1 cldbid=2"
		);
		assert_eq!(
			text(&Request::CreateGroup { channel: false, name: " Neue Gruppe ".into() }),
			"servergroupadd name=Neue\\sGruppe type=1"
		);
		assert_eq!(
			text(&Request::RenameGroup { channel: true, id: 5, name: "a|b".into() }),
			"channelgrouprename cgid=5 name=a\\pb"
		);
		assert_eq!(text(&Request::DeleteGroup { channel: true, id: 5 }), "channelgroupdel cgid=5 force=0");
	}

	#[test]
	fn pointless_requests_are_not_sent() {
		let group = Target::ServerGroup { id: 6 };
		assert!(Request::CreateGroup { channel: false, name: "  ".into() }.refuse().is_some());
		assert!(Request::RenameGroup { channel: false, id: 1, name: "x".repeat(31) }.refuse().is_some());
		assert!(Request::RenameGroup { channel: false, id: 1, name: "Stammgast".into() }.refuse().is_none());
		assert!(Request::Remove { target: group, perm: 0 }.refuse().is_some());
		assert!(Request::Remove { target: group, perm: 70_000 }.refuse().is_some());
		assert!(Request::Remove { target: group, perm: GRANT + 7 }.refuse().is_none());
		assert!(Request::Catalog.refuse().is_none());
		assert!(Request::List { target: group }.may_be_empty());
		assert!(!Request::Remove { target: group, perm: 1 }.may_be_empty());
	}

	#[test]
	fn requests_are_read_from_the_ui() {
		let request: Request = serde_json::from_str(
			r#"{"op":"set","target":{"kind":"channelClient","channelId":4,"dbId":9},"perm":12,"value":1,"negated":false,"skip":false}"#,
		)
		.unwrap();
		assert_eq!(
			request,
			Request::Set {
				target: Target::ChannelClient { channel_id: 4, db_id: 9 },
				perm: 12,
				value: 1,
				negated: false,
				skip: false
			}
		);
		assert_eq!(serde_json::from_str::<Request>(r#"{"op":"catalog"}"#).unwrap(), Request::Catalog);
		assert!(serde_json::from_str::<Request>(r#"{"op":"permreset"}"#).is_err());
	}

	#[test]
	fn the_highest_group_counts_until_one_negates() {
		let mut sources = vec![source(Layer::ServerGroup, 7, 30), source(Layer::ServerGroup, 7, 75)];
		assert_eq!(effective(&sources)[0].value, 75);
		sources[0].entry.negated = true;
		assert_eq!(effective(&sources)[0].value, 30);
	}

	#[test]
	fn closer_layers_win_unless_skipped() {
		let mut sources = vec![
			source(Layer::ServerGroup, 7, 75),
			source(Layer::Client, 7, 10),
			source(Layer::ChannelGroup, 7, 50),
			source(Layer::ServerGroup, 9, 1),
		];
		let value = |sources: &[Source], perm| effective(sources).iter().find(|e| e.perm == perm).map(|e| e.value);
		assert_eq!(value(&sources, 7), Some(50));
		assert_eq!(value(&sources, 9), Some(1));
		assert_eq!(value(&sources, 8), None);

		// With "skip" the channel group no longer has a say ...
		sources[1].entry.skip = true;
		assert_eq!(value(&sources, 7), Some(10));
		// ... but what is set on the person in this very channel still has.
		sources.push(source(Layer::ChannelClient, 7, 3));
		assert_eq!(value(&sources, 7), Some(3));

		// A permission that is only set in the channel counts as well.
		assert_eq!(value(&[source(Layer::Channel, 4, 20)], 4), Some(20));
	}

	#[test]
	fn an_empty_list_is_not_a_failure() {
		assert!(is_empty_result(&TsError::DatabaseEmptyResult));
		assert!(!is_empty_result(&TsError::PermissionsClientInsufficient));
		assert!(explain(&TsError::PermissionsClientInsufficient).contains("Recht"));
	}
}
