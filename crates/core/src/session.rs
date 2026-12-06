//! One connection to a TeamSpeak server, running on its own thread.
//!
//! The session owns the [`tsclientlib::Connection`] and both audio streams.
//! Neither is `Send` on every platform, so they live together on a dedicated
//! thread with a single-threaded runtime; the outside talks to it through
//! [`Command`]s and hears back through [`UiEvent`]s.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures::StreamExt;
use serde::Deserialize;
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::time::{Instant, MissedTickBehavior};
use tracing::{debug, warn};
use tsclientlib::events::{Event, PropertyId, PropertyValue};
use tsclientlib::messages::c2s;
use tsclientlib::prelude::*;
use tsclientlib::{
	data, AudioEvent, ChannelId, ClientId, ClientType, CommandError, Connection, DisconnectOptions, FiletransferHandle,
	GroupNamingMode, GroupType, MaxClients, MessageTarget, StreamItem,
};

use crate::assets::{self, AssetKind};
use crate::audio::capture::{Capture, CaptureMsg};
use crate::audio::playback::{Playback, PlaybackMsg, LOOPBACK};
use crate::audio::AudioSettings;
use crate::model::*;
use crate::{identity, perms, tree};

/// How often queued UI updates (snapshot, mic level) are flushed.
const TICK: Duration = Duration::from_millis(50);
/// Ticks between network statistics updates (1 s).
const STATS_EVERY: u32 = 20;
/// Delay before a failed audio device is opened again.
const AUDIO_RETRY: Duration = Duration::from_secs(3);
/// A permission request the server has not answered by then is given up.
const PERM_TIMEOUT: Duration = Duration::from_secs(15);
/// How long to wait for the server to acknowledge our disconnect.
const DISCONNECT_TIMEOUT: Duration = Duration::from_secs(2);

/// Everything needed to open a connection.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectConfig {
	/// Host name, `host:port`, IP or TSDNS/SRV name.
	pub address: String,
	pub nickname: String,
	#[serde(default)]
	pub server_password: Option<String>,
	/// Path of the channel to join, e.g. `Lobby/AFK`. Default channel if `None`.
	#[serde(default)]
	pub channel: Option<String>,
	#[serde(default)]
	pub channel_password: Option<String>,
	/// Where the identity is stored. Filled in by the application.
	#[serde(skip)]
	pub identity_path: PathBuf,
	/// Where avatars and icons are kept. Without it none are fetched.
	#[serde(skip)]
	pub cache_dir: Option<PathBuf>,
	#[serde(default)]
	pub input_device: Option<String>,
	#[serde(default)]
	pub output_device: Option<String>,
}

#[derive(Clone, Debug)]
pub enum Command {
	Disconnect,
	JoinChannel { channel_id: u64, password: Option<String> },
	SendMessage { target: ChatTarget, text: String },
	Poke { client_id: u16, text: String },
	SetMicMuted(bool),
	SetSoundMuted(bool),
	/// `Some(message)` marks us away (the message may be empty), `None` returns.
	SetAway(Option<String>),
	SetNickname(String),
	SetClientVolume { client_id: u16, volume: f32 },
	/// Switches audio devices; `None` selects the system default.
	SetDevices { input: Option<String>, output: Option<String> },
	/// Asks about permissions or changes them. The answer is a
	/// [`UiEvent::Perms`] with the same `id`.
	Perm { id: u32, request: perms::Request },
}

/// A permission request the server is working on.
struct OpenPerm {
	/// The number the server puts on the line that ends its answer.
	handle: u16,
	id: u32,
	request: perms::Request,
	answer: perms::Answer,
	since: Instant,
}

type EventSink = Arc<dyn Fn(UiEvent) + Send + Sync>;

/// Handle to a running session. Dropping it disconnects.
pub struct Session {
	tx: UnboundedSender<Command>,
	thread: Option<JoinHandle<()>>,
}

impl Session {
	/// Starts connecting. Progress and failures arrive as [`UiEvent::Status`].
	pub fn connect(
		config: ConnectConfig, settings: Arc<AudioSettings>,
		on_event: impl Fn(UiEvent) + Send + Sync + 'static,
	) -> std::io::Result<Self> {
		let (tx, rx) = mpsc::unbounded_channel();
		let sink: EventSink = Arc::new(on_event);
		let thread = std::thread::Builder::new().name("nachhall-session".into()).spawn(move || {
			let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build();
			let detail = match runtime {
				Ok(rt) => rt.block_on(run(config, settings, rx, sink.clone())).err(),
				Err(e) => Some(format!("could not start runtime: {e}")),
			};
			sink(UiEvent::Status { state: ConnState::Disconnected, detail });
		})?;
		Ok(Self { tx, thread: Some(thread) })
	}

	/// Queues a command. Returns `false` if the session has already ended.
	pub fn send(&self, command: Command) -> bool { self.tx.send(command).is_ok() }

	pub fn is_running(&self) -> bool { self.thread.as_ref().is_some_and(|t| !t.is_finished()) }
}

impl Drop for Session {
	fn drop(&mut self) {
		let _ = self.tx.send(Command::Disconnect);
		// Detach: the thread says goodbye to the server and exits on its own.
		// Joining here would freeze the caller (the UI) for up to two seconds.
		self.thread.take();
	}
}

struct Runner {
	con: Connection,
	config: ConnectConfig,
	settings: Arc<AudioSettings>,
	sink: EventSink,

	playback: Playback,
	capture: Option<Capture>,
	capture_tx: UnboundedSender<CaptureMsg>,
	playback_tx: UnboundedSender<PlaybackMsg>,
	capture_retry: Option<Instant>,
	playback_retry: Option<Instant>,
	/// Whether the current device failure was already reported, so the
	/// silent retries do not repeat the same error every few seconds.
	capture_failed: bool,
	playback_failed: bool,

	connected: bool,
	/// Set once the first snapshot went out; before that, joins are the
	/// initial client list and not news.
	announce: bool,
	dirty: bool,
	mic_level: f32,
	transmitting: bool,
	ticks: u32,
	/// Counts the packets played back to ourselves while testing the microphone.
	loopback_packets: u16,

	/// Avatars and icons on their way from the server.
	assets: assets::Queue,
	/// Reports a finished download: what it was and whether it is usable.
	assets_tx: UnboundedSender<(assets::Wanted, bool)>,
	/// Requests for a picture the server has not answered yet, by the number
	/// of the command, and the transfer each one is for.
	asset_requests: HashMap<u16, FiletransferHandle>,
	next_transfer: u16,

	/// Permission requests that wait their turn, and the one that is open.
	perm_queue: VecDeque<(u32, perms::Request)>,
	perm_open: Option<OpenPerm>,
}

async fn run(
	config: ConnectConfig, settings: Arc<AudioSettings>, mut commands: UnboundedReceiver<Command>,
	sink: EventSink,
) -> Result<(), String> {
	sink(UiEvent::Status { state: ConnState::Connecting, detail: None });

	let id = identity::load_or_create(&config.identity_path).map_err(|e| e.to_string())?;
	let mut options = Connection::build(config.address.clone())
		.name(config.nickname.clone())
		.identity(id)
		.input_muted(settings.mic_muted())
		.output_muted(settings.sound_muted());
	if let Some(p) = config.server_password.clone().filter(|p| !p.is_empty()) {
		options = options.password(p);
	}
	if let Some(c) = config.channel.clone().filter(|c| !c.is_empty()) {
		options = options.channel(c);
	}
	if let Some(p) = config.channel_password.clone().filter(|p| !p.is_empty()) {
		options = options.channel_password(p);
	}
	let con = options.connect().map_err(|e| e.to_string())?;

	let (capture_tx, mut capture_rx) = mpsc::unbounded_channel();
	let (playback_tx, mut playback_rx) = mpsc::unbounded_channel();
	let (assets_tx, mut assets_rx) = mpsc::unbounded_channel();
	let assets = assets::Queue::new(config.cache_dir.clone());
	let mut runner = Runner {
		con,
		config,
		settings,
		sink,
		playback: Playback::disabled(),
		capture: None,
		capture_tx,
		playback_tx,
		capture_retry: None,
		playback_retry: None,
		capture_failed: false,
		playback_failed: false,
		connected: false,
		announce: false,
		dirty: false,
		mic_level: 0.0,
		transmitting: false,
		ticks: 0,
		loopback_packets: 0,
		assets,
		assets_tx,
		asset_requests: HashMap::new(),
		next_transfer: 0,
		perm_queue: VecDeque::new(),
		perm_open: None,
	};
	runner.open_playback();
	runner.open_capture();

	let mut tick = tokio::time::interval(TICK);
	tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

	loop {
		tokio::select! {
			item = async { runner.con.events().next().await } => match item {
				Some(Ok(item)) => runner.on_stream_item(item),
				Some(Err(e)) => return Err(e.to_string()),
				None => return Ok(()),
			},
			command = commands.recv() => match command {
				// The handle was dropped or asked us to leave.
				None | Some(Command::Disconnect) => break,
				Some(command) => runner.on_command(command),
			},
			Some(msg) = capture_rx.recv() => runner.on_capture(msg),
			Some(msg) = playback_rx.recv() => runner.on_playback(msg),
			Some((wanted, usable)) = assets_rx.recv() => runner.on_asset(wanted, usable),
			_ = tick.tick() => runner.on_tick(),
		}
	}

	// Leave politely so others see "left" instead of a timeout.
	if runner.con.disconnect(DisconnectOptions::new()).is_ok() {
		let drain = async { while runner.con.events().next().await.is_some() {} };
		let _ = tokio::time::timeout(DISCONNECT_TIMEOUT, drain).await;
	}
	Ok(())
}

impl Runner {
	fn emit(&self, event: UiEvent) { (self.sink)(event) }

	fn error(&self, message: impl Into<String>) { self.emit(UiEvent::Error { message: message.into() }) }

	fn own_id(&self) -> Option<ClientId> { self.con.get_state().ok().map(|s| s.own_client) }

	fn open_playback(&mut self) {
		self.playback_retry = None;
		let device = self.config.output_device.as_deref();
		match Playback::start(device, self.settings.clone(), self.playback_tx.clone()) {
			Ok(p) => {
				self.playback = p;
				self.playback_failed = false;
			}
			Err(e) => self.playback_lost(e.to_string()),
		}
	}

	fn open_capture(&mut self) {
		self.capture_retry = None;
		let device = self.config.input_device.as_deref();
		match Capture::start(device, self.settings.clone(), self.capture_tx.clone()) {
			Ok(c) => {
				self.capture = Some(c);
				self.capture_failed = false;
			}
			Err(e) => self.capture_lost(e.to_string()),
		}
	}

	fn capture_lost(&mut self, reason: String) {
		self.capture = None;
		self.set_transmitting(false);
		self.capture_retry = Some(Instant::now() + AUDIO_RETRY);
		if !std::mem::replace(&mut self.capture_failed, true) {
			self.error(format!("Mikrofon: {reason}"));
		}
	}

	fn playback_lost(&mut self, reason: String) {
		self.playback = Playback::disabled();
		self.playback_retry = Some(Instant::now() + AUDIO_RETRY);
		if !std::mem::replace(&mut self.playback_failed, true) {
			self.error(format!("Audioausgabe: {reason}"));
		}
	}

	fn on_stream_item(&mut self, item: StreamItem) {
		match item {
			StreamItem::BookEvents(events) => {
				if !self.connected && self.con.get_state().is_ok() {
					self.on_connected();
				}
				for event in events {
					self.on_book_event(event);
				}
				self.dirty = true;
			}
			StreamItem::Audio(packet) => {
				if let Some(id) = self.playback.handle_packet(packet) {
					self.emit(UiEvent::Talking { client_id: id.0, talking: true });
				}
			}
			StreamItem::FileDownload(handle, download) => {
				let (Some(wanted), Some(dir)) = (self.assets.answered(handle, true), self.assets.dir()) else { return };
				let (dir, tx) = (dir.to_path_buf(), self.assets_tx.clone());
				tokio::spawn(async move {
					let usable = assets::store(dir, wanted.clone(), download.size, download.stream).await;
					let _ = tx.send((wanted, usable));
				});
			}
			StreamItem::FiletransferFailed(handle, error) => {
				if let Some(wanted) = self.assets.answered(handle, false) {
					debug!(%error, file = %wanted.remote, "The server did not hand out a picture");
					self.fetch_assets();
				}
			}
			StreamItem::DisconnectedTemporarily(reason) => {
				self.connected = false;
				self.announce = false;
				self.assets.reset();
				self.asset_requests.clear();
				self.drop_perms();
				self.set_transmitting(false);
				self.playback.reset();
				self.emit(UiEvent::Status {
					state: ConnState::Reconnecting,
					detail: Some(format!("{reason:?}")),
				});
			}
			StreamItem::MessageEvent(msg) => {
				if let Some(open) = &mut self.perm_open {
					open.answer.take(&open.request, &msg);
				}
			}
			StreamItem::MessageResult(handle, result) => {
				if self.perm_open.as_ref().is_some_and(|open| open.handle == handle.0) {
					self.perm_done(result);
				} else if let Some(transfer) = self.asset_requests.remove(&handle.0) {
					// A picture the server does not hand out is not worth a message.
					if let (Err(error), Some(wanted)) = (&result, self.assets.answered(transfer, false)) {
						debug!(%error, file = %wanted.remote, "The server refused a picture");
						self.fetch_assets();
					}
				} else if let Err(e) = result {
					self.error(e.to_string());
				}
			}
			StreamItem::IdentityLevelIncreasing(level) => {
				self.emit(UiEvent::Status {
					state: ConnState::Connecting,
					detail: Some(format!("identity level {level}")),
				});
			}
			StreamItem::IdentityLevelIncreased => {
				// Keep the improved identity, otherwise the work is redone on every connect.
				if let Some(id) = self.con.get_options().get_identity() {
					if let Err(e) = identity::save(&self.config.identity_path, id) {
						warn!(error = %e, "Failed to save identity");
					}
				}
			}
			StreamItem::AudioChange(AudioEvent::CanSendAudio(false)) => self.set_transmitting(false),
			_ => {}
		}
	}

	fn on_connected(&mut self) {
		self.connected = true;
		self.emit(UiEvent::Status { state: ConnState::Connected, detail: None });
		// Without subscribing we would only see the clients in our own channel.
		let subscribe = self.con.get_state().map(|s| s.server.set_subscribed(true));
		if let Ok(cmd) = subscribe {
			if let Err(e) = cmd.send(&mut self.con) {
				debug!(error = %e, "Failed to subscribe to channels");
			}
		}
	}

	fn on_book_event(&mut self, event: Event) {
		let Ok(state) = self.con.get_state() else { return };
		let own = state.own_client;
		let own_channel = state.clients.get(&own).map(|c| c.channel);
		match event {
			Event::Message { target, invoker, message } => {
				let target = match target {
					MessageTarget::Server => ChatTarget::Server,
					MessageTarget::Channel => ChatTarget::Channel,
					// The conversation is keyed by the other side, also for our own echo.
					MessageTarget::Client(other) => {
						ChatTarget::Client(if invoker.id == own { other.0 } else { invoker.id.0 })
					}
					MessageTarget::Poke(_) => {
						self.emit(UiEvent::Activity {
							kind: ActivityKind::Poke,
							client_id: invoker.id.0,
							name: invoker.name,
							detail: Some(message),
						});
						return;
					}
				};
				self.emit(UiEvent::Chat(ChatMessage {
					target,
					from_id: invoker.id.0,
					own: invoker.id == own,
					from_name: invoker.name,
					text: message,
				}));
			}
			Event::PropertyAdded { id: PropertyId::Client(id), .. } if self.announce && id != own => {
				if let Some(client) = state.clients.get(&id) {
					let kind = if Some(client.channel) == own_channel {
						ActivityKind::JoinedChannel
					} else {
						ActivityKind::Connected
					};
					let detail = state.channels.get(&client.channel).map(|c| c.name.clone());
					self.emit(UiEvent::Activity { kind, client_id: id.0, name: client.name.clone(), detail });
				}
			}
			Event::PropertyRemoved { id: PropertyId::Client(id), old: PropertyValue::Client(client), .. } => {
				self.playback.forget_client(id);
				self.emit(UiEvent::Talking { client_id: id.0, talking: false });
				if self.announce && id != own {
					let kind = if Some(client.channel) == own_channel {
						ActivityKind::LeftChannel
					} else {
						ActivityKind::Disconnected
					};
					self.emit(UiEvent::Activity { kind, client_id: id.0, name: client.name, detail: None });
				}
			}
			Event::PropertyChanged {
				id: PropertyId::ClientChannel(id),
				old: PropertyValue::ChannelId(old),
				..
			} if self.announce && id != own => {
				let Some(client) = state.clients.get(&id) else { return };
				let kind = if Some(client.channel) == own_channel {
					ActivityKind::JoinedChannel
				} else if Some(old) == own_channel {
					ActivityKind::LeftChannel
				} else {
					return;
				};
				let detail = state.channels.get(&client.channel).map(|c| c.name.clone());
				self.emit(UiEvent::Activity { kind, client_id: id.0, name: client.name.clone(), detail });
			}
			_ => {}
		}
	}

	fn on_command(&mut self, command: Command) {
		// Local settings apply even while (re)connecting.
		match &command {
			Command::SetMicMuted(m) => self.settings.set_mic_muted(*m),
			Command::SetSoundMuted(m) => self.settings.set_sound_muted(*m),
			Command::SetClientVolume { client_id, volume } => {
				self.playback.set_client_volume(ClientId(*client_id), *volume);
				self.dirty = true;
				return;
			}
			Command::Perm { id, request } => {
				self.perm_queue.push_back((*id, request.clone()));
				self.next_perm();
				return;
			}
			Command::SetDevices { input, output } => {
				if self.config.input_device != *input || self.capture.is_none() {
					self.config.input_device = input.clone();
					self.capture = None;
					self.capture_failed = false;
					self.open_capture();
				}
				if self.config.output_device != *output || self.playback.is_disabled() {
					self.config.output_device = output.clone();
					self.playback_failed = false;
					self.open_playback();
				}
				return;
			}
			_ => {}
		}

		let Ok(state) = self.con.get_state() else {
			if !matches!(command, Command::SetMicMuted(_) | Command::SetSoundMuted(_)) {
				self.error("Not connected");
			}
			return;
		};
		let own = state.own_client;
		let result = match command {
			Command::JoinChannel { channel_id, password } => match state.clients.get(&own) {
				Some(me) => {
					let cmd = me.client_move(ChannelId(channel_id));
					match password.as_deref().filter(|p| !p.is_empty()) {
						Some(p) => cmd.set_password(p).send_with_result(&mut self.con),
						None => cmd.send_with_result(&mut self.con),
					}
				}
				None => return,
			},
			Command::SendMessage { target, text } => {
				let target = match target {
					ChatTarget::Server => MessageTarget::Server,
					ChatTarget::Channel => MessageTarget::Channel,
					ChatTarget::Client(id) => MessageTarget::Client(ClientId(id)),
				};
				state.send_message(target, &text).send_with_result(&mut self.con)
			}
			Command::Poke { client_id, text } => state
				.send_message(MessageTarget::Poke(ClientId(client_id)), &text)
				.send_with_result(&mut self.con),
			Command::SetMicMuted(muted) => {
				state.client_update().set_input_muted(muted).send_with_result(&mut self.con)
			}
			Command::SetSoundMuted(muted) => {
				state.client_update().set_output_muted(muted).send_with_result(&mut self.con)
			}
			Command::SetAway(message) => {
				state.client_update().set_away(message.as_deref()).send_with_result(&mut self.con)
			}
			Command::SetNickname(name) => {
				state.client_update().set_name(&name).send_with_result(&mut self.con)
			}
			Command::Disconnect
			| Command::SetClientVolume { .. }
			| Command::SetDevices { .. }
			| Command::Perm { .. } => return,
		};
		if let Err(e) = result {
			self.error(e.to_string());
		}
	}

	/// Sends the next permission request that waits, once the server is
	/// through with the one before.
	fn next_perm(&mut self) {
		while self.perm_open.is_none() {
			let Some((id, request)) = self.perm_queue.pop_front() else { return };
			if let Some(reason) = request.refuse() {
				self.perm_failed(id, reason.into(), None);
			} else if !self.connected {
				self.perm_failed(id, "Nicht verbunden.".into(), None);
			} else {
				match request.command().send_with_result(&mut self.con) {
					Ok(handle) => {
						self.perm_open = Some(OpenPerm {
							handle: handle.0,
							id,
							request,
							answer: perms::Answer::default(),
							since: Instant::now(),
						});
					}
					Err(e) => self.perm_failed(id, e.to_string(), None),
				}
			}
		}
	}

	fn perm_failed(&self, id: u32, error: String, missing: Option<u32>) {
		self.emit(UiEvent::Perms { id, error: Some(error), missing, answer: perms::Answer::default() });
	}

	/// The server reached the end of its answer to the open request.
	fn perm_done(&mut self, result: Result<(), CommandError>) {
		let Some(open) = self.perm_open.take() else { return };
		match result {
			Err(e) if !(open.request.may_be_empty() && perms::is_empty_result(&e.error)) => {
				self.perm_failed(open.id, perms::explain(&e.error), e.missing_permission.map(|p| p.0));
			}
			_ => self.emit(UiEvent::Perms { id: open.id, error: None, missing: None, answer: open.answer }),
		}
		self.next_perm();
	}

	/// Nothing that was asked over the old connection will be answered.
	fn drop_perms(&mut self) {
		let open = self.perm_open.take().map(|open| open.id);
		let ids: Vec<u32> = open.into_iter().chain(self.perm_queue.drain(..).map(|(id, _)| id)).collect();
		for id in ids {
			self.perm_failed(id, "Die Verbindung ist unterbrochen.".into(), None);
		}
	}

	fn on_capture(&mut self, msg: CaptureMsg) {
		match msg {
			CaptureMsg::Frame { level, transmitting, packet } => {
				self.mic_level = self.mic_level.max(level);
				// The server drops audio while we are muted, away or lack talk
				// power, so do not claim to be talking then.
				let can_send = self.connected && self.con.can_send_audio();
				if let Some(packet) = packet.as_ref().filter(|_| self.settings.loopback()) {
					self.playback.play_loopback(packet, self.loopback_packets);
					self.loopback_packets = self.loopback_packets.wrapping_add(1);
				}
				if let Some(packet) = packet {
					if can_send {
						if let Err(e) = self.con.send_audio(packet) {
							debug!(error = %e, "Failed to send audio");
						}
					}
				}
				self.set_transmitting(transmitting && can_send);
			}
			CaptureMsg::Failed(e) => self.capture_lost(e),
		}
	}

	/// A picture finished downloading (or failed on the way).
	fn on_asset(&mut self, wanted: assets::Wanted, usable: bool) {
		self.assets.read_done();
		if usable {
			self.emit(UiEvent::Asset { kind: wanted.kind, key: wanted.key });
		}
		self.fetch_assets();
	}

	/// Queues every avatar and icon in sight that is not on disk yet.
	fn want_assets(&mut self) {
		let Ok(state) = self.con.get_state() else { return };
		let assets = &mut self.assets;
		let mut icon = |id: u32| {
			if id >= assets::FIRST_CUSTOM_ICON {
				assets.want(AssetKind::Icon, &id.to_string(), || format!("/icon_{id}"));
			}
		};
		icon(state.server.icon.0);
		state.server_groups.values().for_each(|g| icon(g.icon.0));
		state.channel_groups.values().for_each(|g| icon(g.icon.0));
		state.channels.values().for_each(|c| icon(c.icon.map_or(0, |i| i.0)));
		state.clients.values().for_each(|c| icon(c.icon.0));
		for c in state.clients.values() {
			if let (false, Some(uid)) = (c.avatar_hash.is_empty(), &c.uid) {
				assets.want(AssetKind::Avatar, &c.avatar_hash, || format!("/avatar_{}", uid.as_avatar()));
			}
		}
	}

	/// Starts as many of the queued downloads as may run at once.
	fn fetch_assets(&mut self) {
		while let Some(wanted) = self.assets.next() {
			// Asked for by hand: the library's own function keeps the answer to the
			// request to itself, and a refusal has to free the place in the queue
			// without being shown as an error.
			let transfer = FiletransferHandle(self.next_transfer);
			self.next_transfer = self.next_transfer.wrapping_add(1);
			let request = c2s::OutInitDownloadMessage::new(&mut std::iter::once(c2s::OutInitDownloadPart {
				client_filetransfer_id: transfer.0,
				name: wanted.remote.as_str().into(),
				channel_id: ChannelId(0),
				channel_password: "".into(),
				seek_position: 0,
				protocol: 1,
			}));
			match request.send_with_result(&mut self.con) {
				Ok(handle) => {
					self.asset_requests.insert(handle.0, transfer);
					self.assets.started(transfer, wanted);
				}
				Err(error) => debug!(%error, file = %wanted.remote, "Could not ask for a picture"),
			}
		}
	}

	fn on_playback(&mut self, msg: PlaybackMsg) {
		match msg {
			// Our own voice from the microphone test is nobody on the server.
			PlaybackMsg::Stopped(LOOPBACK) => {}
			PlaybackMsg::Stopped(id) => self.emit(UiEvent::Talking { client_id: id.0, talking: false }),
			PlaybackMsg::Failed(e) => self.playback_lost(e),
		}
	}

	fn set_transmitting(&mut self, transmitting: bool) {
		if self.transmitting != transmitting {
			self.transmitting = transmitting;
			if let Some(own) = self.own_id() {
				self.emit(UiEvent::Talking { client_id: own.0, talking: transmitting });
			}
		}
	}

	fn on_tick(&mut self) {
		let now = Instant::now();
		if self.capture_retry.is_some_and(|t| t <= now) {
			self.open_capture();
		}
		if self.playback_retry.is_some_and(|t| t <= now) {
			self.open_playback();
		}
		if self.perm_open.as_ref().is_some_and(|open| open.since + PERM_TIMEOUT <= now) {
			if let Some(open) = self.perm_open.take() {
				self.perm_failed(open.id, "Der Server antwortet nicht.".into(), None);
			}
			self.next_perm();
		}

		self.emit(UiEvent::Mic { level: self.mic_level, transmitting: self.transmitting });
		self.mic_level = 0.0;

		if self.dirty && self.connected {
			self.want_assets();
			self.fetch_assets();
			if let Ok(state) = self.con.get_state() {
				let snapshot = snapshot(state, &self.playback);
				self.emit(UiEvent::Snapshot(Box::new(snapshot)));
				self.dirty = false;
				self.announce = true;
			}
		}

		self.ticks = self.ticks.wrapping_add(1);
		if self.connected && self.ticks % STATS_EVERY == 0 {
			if let Ok(stats) = self.con.get_network_stats() {
				self.emit(UiEvent::Stats {
					ping_ms: stats.rtt.as_secs_f32() * 1000.0,
					packet_loss: stats.get_packetloss_s2c_total(),
				});
			}
		}
	}
}

fn snapshot(state: &data::Connection, playback: &Playback) -> Snapshot {
	let nodes: Vec<tree::Node> = state
		.channels
		.values()
		.map(|c| tree::Node { id: c.id.0, parent: c.parent.0, order: c.order.0 })
		.collect();
	let channels = tree::order_channels(&nodes)
		.into_iter()
		.filter_map(|(id, depth)| {
			let c = state.channels.get(&ChannelId(id))?;
			Some(ChannelInfo {
				id,
				parent: c.parent.0,
				depth,
				spacer: tree::parse_spacer(&c.name, c.parent.0),
				name: c.name.clone(),
				topic: c.topic.clone().filter(|t| !t.is_empty()),
				has_password: c.has_password.unwrap_or(false),
				is_default: c.is_default.unwrap_or(false),
				max_clients: match c.max_clients {
					Some(MaxClients::Limited(n)) => Some(n),
					_ => None,
				},
				needed_talk_power: c.needed_talk_power.unwrap_or(0),
				subscribed: c.subscribed,
				icon: c.icon.map_or(0, |i| i.0),
			})
		})
		.collect();

	let mut clients: Vec<ClientInfo> = state
		.clients
		.values()
		.map(|c| {
			let mut groups: Vec<_> = c
				.server_groups
				.iter()
				.filter(|g| **g != state.server.default_server_group)
				.filter_map(|g| state.server_groups.get(g))
				.collect();
			groups.sort_by_key(|g| (g.sort_id, g.id.0));
			ClientInfo {
				id: c.id.0,
				uid: c.uid.as_ref().map(|u| BASE64.encode(&u.0)).unwrap_or_default(),
				channel: c.channel.0,
				name: c.name.clone(),
				input_muted: c.input_muted,
				output_muted: c.output_muted,
				input_hardware: c.input_hardware_enabled,
				output_hardware: c.output_hardware_enabled,
				away: c.away_message.clone(),
				is_recording: c.is_recording,
				is_priority_speaker: c.is_priority_speaker,
				is_channel_commander: c.is_channel_commander,
				is_query: matches!(c.client_type, ClientType::Query { .. }),
				talk_power: c.talk_power,
				country: c.country_code.clone(),
				db_id: c.database_id.0,
				server_groups: groups.iter().map(|g| g.name.clone()).collect(),
				server_group_ids: {
					let mut ids: Vec<_> = c.server_groups.iter().collect();
					ids.sort_by_key(|id| (state.server_groups.get(id).map_or(0, |g| g.sort_id), id.0));
					ids.into_iter().map(|id| id.0).collect()
				},
				channel_group: c.channel_group.0,
				avatar: Some(c.avatar_hash.to_ascii_lowercase()).filter(|h| !h.is_empty()),
				icon: c.icon.0,
				badges: assets::parse_badges(&c.badges),
				description: c.description.clone(),
				volume: playback.client_volume(c.id),
			}
		})
		.collect();
	// TeamSpeak's order inside a channel: talk power first, then name.
	clients.sort_by(|a, b| {
		b.talk_power
			.cmp(&a.talk_power)
			.then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
			.then_with(|| a.id.cmp(&b.id))
	});

	let own_channel_id = state.clients.get(&state.own_client).map_or(0, |c| c.channel.0);
	Snapshot {
		server: ServerInfo {
			name: state.server.name.clone(),
			welcome_message: state.server.welcome_message.clone(),
			platform: state.server.platform.clone(),
			version: state.server.version.clone(),
			max_clients: state.server.max_clients,
			icon: state.server.icon.0,
			default_server_group: state.server.default_server_group.0,
			default_channel_group: state.server.default_channel_group.0,
		},
		own_client_id: state.own_client.0,
		own_channel_id,
		channels,
		clients,
		server_groups: {
			let mut groups: Vec<_> = state.server_groups.values().collect();
			groups.sort_by_key(|g| (g.sort_id, g.id.0));
			groups
				.into_iter()
				.map(|g| GroupInfo {
					id: g.id.0,
					name: g.name.clone(),
					icon: g.icon.0,
					sort_id: g.sort_id,
					name_mode: name_mode(&g.naming_mode),
					regular: matches!(g.group_type, GroupType::Regular),
					needed_modify_power: g.needed_modify_power,
					needed_member_add_power: g.needed_member_add_power,
					needed_member_remove_power: g.needed_member_remove_power.unwrap_or(0),
				})
				.collect()
		},
		channel_groups: {
			let mut groups: Vec<_> = state.channel_groups.values().collect();
			groups.sort_by_key(|g| (g.sort_id, g.id.0));
			groups
				.into_iter()
				.map(|g| GroupInfo {
					id: g.id.0,
					name: g.name.clone(),
					icon: g.icon.0,
					sort_id: g.sort_id,
					name_mode: name_mode(&g.naming_mode),
					regular: matches!(g.group_type, GroupType::Regular),
					needed_modify_power: g.needed_modify_power,
					needed_member_add_power: g.needed_member_add_power,
					needed_member_remove_power: g.needed_member_remove_power.unwrap_or(0),
				})
				.collect()
		},
	}
}

fn name_mode(mode: &GroupNamingMode) -> NameMode {
	match mode {
		GroupNamingMode::Before => NameMode::Before,
		GroupNamingMode::After => NameMode::After,
		GroupNamingMode::None => NameMode::None,
	}
}
