//! Plain data that crosses the boundary to the UI.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
	pub name: String,
	pub welcome_message: String,
	pub platform: String,
	pub version: String,
	pub max_clients: u16,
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
	pub server_groups: Vec<String>,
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
	Error { message: String },
}
