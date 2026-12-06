//! Plain data that crosses the boundary to the UI.

use serde::{Deserialize, Serialize};

use crate::assets::AssetKind;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
	pub name: String,
	pub welcome_message: String,
	pub platform: String,
	pub version: String,
	pub max_clients: u16,
	/// The server's own icon, 0 for none.
	pub icon: u32,
	/// The groups everybody is in without being told so.
	pub default_server_group: u64,
	pub default_channel_group: u64,
}

/// Where a group shows its name next to its members' names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NameMode {
	None,
	Before,
	After,
}

/// A server group ("rank") or channel group.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInfo {
	pub id: u64,
	pub name: String,
	/// 0 for none; below 1000 one of TeamSpeak's built-in icons.
	pub icon: u32,
	pub sort_id: i32,
	pub name_mode: NameMode,
	/// `false` for templates and query groups, which nobody here is a member of.
	pub regular: bool,
	pub needed_modify_power: i32,
	pub needed_member_add_power: i32,
	pub needed_member_remove_power: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SpacerAlign {
	Left,
	Center,
	Right,
	Repeat,
}

/// A top-level channel that is only used as a visual separator.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spacer {
	pub align: SpacerAlign,
	/// The text after the `[spacer]` tag. Empty for a blank gap.
	pub text: String,
	/// `true` when the text is one of TeamSpeak's line patterns (`---`, `...`, …).
	pub line: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
	pub id: u64,
	pub parent: u64,
	/// Nesting depth, 0 for top-level channels.
	pub depth: u32,
	pub name: String,
	pub spacer: Option<Spacer>,
	pub topic: Option<String>,
	pub has_password: bool,
	pub is_default: bool,
	/// `None` means unlimited.
	pub max_clients: Option<u16>,
	pub needed_talk_power: i32,
	pub subscribed: bool,
	pub icon: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
	pub id: u16,
	/// The unique id of the identity, the same on every server. Empty if unknown.
	pub uid: String,
	pub channel: u64,
	pub name: String,
	pub input_muted: bool,
	pub output_muted: bool,
	pub input_hardware: bool,
	pub output_hardware: bool,
	pub away: Option<String>,
	pub is_recording: bool,
	pub is_priority_speaker: bool,
	pub is_channel_commander: bool,
	pub is_query: bool,
	pub talk_power: i32,
	pub country: String,
	/// Id in the server's database; permissions and group memberships hang on it.
	pub db_id: u64,
	/// The names of the server groups, without the one everybody is in.
	pub server_groups: Vec<String>,
	/// All server groups by id, in display order.
	pub server_group_ids: Vec<u64>,
	pub channel_group: u64,
	/// Hash of the avatar picture, if the client has one.
	pub avatar: Option<String>,
	pub icon: u32,
	/// Ids of the TeamSpeak badges the client wears.
	pub badges: Vec<String>,
	pub description: String,
	/// Local playback volume for this client, 1.0 = unchanged, 0.0 = locally muted.
	pub volume: f32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
	pub server: ServerInfo,
	pub own_client_id: u16,
	pub own_channel_id: u64,
	/// Channels in display order (depth-first, siblings in server order).
	pub channels: Vec<ChannelInfo>,
	pub clients: Vec<ClientInfo>,
	/// In display order.
	pub server_groups: Vec<GroupInfo>,
	pub channel_groups: Vec<GroupInfo>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnState {
	Connecting,
	Connected,
	Reconnecting,
	Disconnected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", tag = "kind", content = "clientId")]
pub enum ChatTarget {
	Server,
	Channel,
	Client(u16),
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
	pub target: ChatTarget,
	pub from_id: u16,
	pub from_name: String,
	pub own: bool,
	pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
	/// Someone connected to the server.
	Connected,
	/// Someone left the server.
	Disconnected,
	/// Someone entered our channel.
	JoinedChannel,
	/// Someone left our channel.
	LeftChannel,
	Poke,
}

/// Everything the engine reports. Serialised as `{ "type": "...", ... }`.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum UiEvent {
	Status { state: ConnState, detail: Option<String> },
	Snapshot(Box<Snapshot>),
	Talking { client_id: u16, talking: bool },
	/// Microphone level (0..1, peak of the last frame) and whether we are sending.
	Mic { level: f32, transmitting: bool },
	Chat(ChatMessage),
	Activity { kind: ActivityKind, client_id: u16, name: String, detail: Option<String> },
	Stats { ping_ms: f32, packet_loss: f32 },
	/// An avatar or icon arrived and can be shown now.
	Asset { kind: AssetKind, key: String },
	/// The answer to the permission request with this `id`: what was asked
	/// for, or why the server refused and the permission that was missing.
	Perms { id: u32, error: Option<String>, missing: Option<u32>, answer: crate::perms::Answer },
	Error { message: String },
}
