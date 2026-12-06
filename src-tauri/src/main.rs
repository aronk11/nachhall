// No console window next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod hotkeys;
mod overlay;
mod secrets;
mod tray;
mod updater;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use nachhall_core::audio::capture::{Capture, CaptureMsg};
use nachhall_core::audio::playback::Playback;
use nachhall_core::perms;
use nachhall_core::teamspeak;
use nachhall_core::{
	AssetKind, AudioSettings, ChatTarget, Command, ConnState, ConnectConfig, DeviceList, Session, TransmitMode,
	UiEvent,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

use config::AppConfig;
use hotkeys::{Action, Captured, Hotkeys};

struct AppState {
	settings: Arc<AudioSettings>,
	session: Mutex<Option<Session>>,
	/// Counts connection attempts so the UI can ignore events of an old one.
	generation: AtomicU64,
	config: Mutex<AppConfig>,
	dir: PathBuf,
	/// Avatars and icons fetched from servers.
	cache: PathBuf,
	custom_frame: bool,
	hotkeys: Hotkeys,
	/// Set while the settings show a live microphone level without a connection.
	mic_test: Mutex<Option<Arc<AtomicBool>>>,
	/// The icon next to the clock, where the system offers one.
	tray: Option<tray::Tray>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

impl AppState {
	fn send(&self, command: Command) -> Result<(), String> {
		match &*lock(&self.session) {
			Some(session) if session.send(command) => Ok(()),
			_ => Err("Nicht verbunden.".into()),
		}
	}

	fn connected(&self) -> bool { lock(&self.session).as_ref().is_some_and(Session::is_running) }

	fn set_mic_muted(&self, muted: bool) {
		self.settings.set_mic_muted(muted);
		let _ = self.send(Command::SetMicMuted(muted));
		self.show_mutes();
	}

	fn set_sound_muted(&self, muted: bool) {
		self.settings.set_sound_muted(muted);
		let _ = self.send(Command::SetSoundMuted(muted));
		self.show_mutes();
	}

	fn show_mutes(&self) {
		if let Some(tray) = &self.tray {
			tray.set_muted(self.settings.mic_muted(), self.settings.sound_muted());
		}
	}
}

/// What WebView2 is started with. Interface sounds (someone joins, a poke) must
/// play without a click first; the first part repeats Tauri's own defaults,
/// which this replaces. Every window has to pass the same text.
const BROWSER_ARGS: &str =
	"--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// What the UI receives on the `engine` event.
#[derive(Clone, Serialize)]
struct Envelope {
	session: u64,
	event: UiEvent,
}

/// Mute state after a hotkey changed it, on the `local-state` event.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalState {
	mic_muted: bool,
	sound_muted: bool,
	/// What changed, so the UI can play the matching sound.
	changed: &'static str,
}

/// Hands the current bindings to the hotkey engine. Returns warnings for
/// bindings that could not be set up.
///
/// The Windows hook only watches input, so its bindings stay active all the
/// time (muting works before connecting, too). The fallback reserves keys
/// system-wide and is therefore only armed while connected.
fn sync_hotkeys(app: &AppHandle) -> Option<String> {
	let state = app.state::<AppState>();
	state.settings.set_ptt_down(false);
	let config = lock(&state.config).clone();
	let armed = cfg!(windows) || state.connected();
	let mut list = Vec::new();
	if armed {
		if config.audio.mode == TransmitMode::PushToTalk {
			list.extend(config.audio.ptt_key.clone().map(|k| (Action::PushToTalk, k)));
		}
		let h = &config.hotkeys;
		list.extend(h.toggle_mic.clone().map(|k| (Action::ToggleMic, k)));
		list.extend(h.toggle_sound.clone().map(|k| (Action::ToggleSound, k)));
		list.extend(h.toggle_away.clone().map(|k| (Action::ToggleAway, k)));
		list.extend(h.toggle_overlay.clone().map(|k| (Action::ToggleOverlay, k)));
	}
	list.retain(|(_, k)| !k.is_empty());
	let warnings = state.hotkeys.set_bindings(list);
	(!warnings.is_empty()).then(|| warnings.join(" "))
}

/// A click on the icon next to the clock or in its menu.
fn on_tray_wish(app: &AppHandle, wish: tray::Wish) {
	match wish {
		tray::Wish::Open => tray::show_main(app),
		// The same path as the hotkeys, so the interface hears about it, too.
		tray::Wish::ToggleMic => on_hotkey(app, Action::ToggleMic, true),
		tray::Wish::ToggleSound => on_hotkey(app, Action::ToggleSound, true),
		tray::Wish::Quit => app.exit(0),
	}
}

fn on_hotkey(app: &AppHandle, action: Action, pressed: bool) {
	let state = app.state::<AppState>();
	let changed = match action {
		Action::PushToTalk => {
			state.settings.set_ptt_down(pressed);
			return;
		}
		_ if !pressed => return,
		Action::ToggleMic => {
			state.set_mic_muted(!state.settings.mic_muted());
			"mic"
		}
		Action::ToggleSound => {
			state.set_sound_muted(!state.settings.sound_muted());
			"sound"
		}
		Action::ToggleAway | Action::ToggleOverlay => {
			// Away lives on the server and the overlay in the interface, which
			// knows the current state of both and toggles it.
			let _ = app.emit("hotkey", action);
			return;
		}
	};
	let _ = app.emit(
		"local-state",
		LocalState { mic_muted: state.settings.mic_muted(), sound_muted: state.settings.sound_muted(), changed },
	);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Platform {
	os: &'static str,
	custom_frame: bool,
	version: &'static str,
	/// Hotkeys can be recorded system-wide, mouse buttons included.
	hook_hotkeys: bool,
	/// The in-game overlay is available.
	overlay: bool,
	/// There is an icon next to the clock to keep running behind.
	tray: bool,
}

#[tauri::command]
fn platform(state: State<AppState>) -> Platform {
	Platform {
		os: std::env::consts::OS,
		custom_frame: state.custom_frame,
		version: env!("CARGO_PKG_VERSION"),
		hook_hotkeys: state.hotkeys.supports_capture(),
		overlay: overlay::SUPPORTED,
		tray: state.tray.is_some(),
	}
}

#[tauri::command]
fn load_config(state: State<AppState>) -> AppConfig { lock(&state.config).clone() }

/// Stores the config and applies it to the running engine. Returns a warning
/// if everything was saved but a hotkey could not be set up.
#[tauri::command]
fn save_config(app: AppHandle, state: State<AppState>, config: AppConfig) -> Result<Option<String>, String> {
	config::validate_nickname(&config.nickname)?;
	config.audio.apply(&state.settings);
	config.save(&state.dir.join("config.json")).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
	let devices = Command::SetDevices {
		input: config.audio.input_device.clone(),
		output: config.audio.output_device.clone(),
	};
	let previous = std::mem::replace(&mut *lock(&state.config), config.clone());
	// Passwords of deleted bookmarks go, too.
	for old in previous.bookmarks.iter().filter(|o| !config.bookmarks.iter().any(|b| b.id == o.id)) {
		secrets::delete(secrets::Kind::Bookmark, &old.id);
	}
	// The same goes for channel passwords the interface no longer lists.
	let channels = &config.ui.channel_passwords;
	for old in previous.ui.channel_passwords.iter().filter(|o| !channels.contains(o)) {
		secrets::delete(secrets::Kind::Channel, old);
	}
	// Not being connected is fine here; the devices are used on the next connect.
	let _ = state.send(devices);
	if previous.audio.input_device != config.audio.input_device && lock(&state.mic_test).is_some() {
		stop_mic_test(state.clone());
		start_mic_test(app.clone(), state.clone());
	}
	Ok(sync_hotkeys(&app))
}

#[tauri::command]
fn list_devices() -> DeviceList { nachhall_core::list_devices() }

#[tauri::command]
fn connect(app: AppHandle, state: State<AppState>, mut config: ConnectConfig) -> Result<u64, String> {
	config.address = config.address.trim().to_string();
	config.nickname = config.nickname.trim().to_string();
	if config.address.is_empty() {
		return Err("Bitte eine Serveradresse eingeben.".into());
	}
	config::validate_nickname(&config.nickname)?;
	config.identity_path = state.dir.join("identity.json");
	config.cache_dir = Some(state.cache.clone());
	{
		let app_config = lock(&state.config);
		config.input_device = app_config.audio.input_device.clone();
		config.output_device = app_config.audio.output_device.clone();
	}
	// The session opens the microphone itself.
	stop_mic_test(state.clone());
	state.settings.set_loopback(false);

	let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
	let handle = app.clone();
	let session = Session::connect(config, state.settings.clone(), move |event| {
		let ended = matches!(event, UiEvent::Status { state: ConnState::Disconnected, .. });
		let _ = handle.emit("engine", Envelope { session: generation, event });
		if ended {
			let state = handle.state::<AppState>();
			// Only clean up if no newer connection has replaced this one.
			if state.generation.load(Ordering::SeqCst) == generation {
				lock(&state.session).take();
				let _ = sync_hotkeys(&handle);
			}
		}
	})
	.map_err(|e| format!("Verbindung konnte nicht gestartet werden: {e}"))?;

	// Replacing the previous session drops it, which disconnects it.
	*lock(&state.session) = Some(session);
	if let Some(warning) = sync_hotkeys(&app) {
		let _ = app.emit("engine", Envelope { session: generation, event: UiEvent::Error { message: warning } });
	}
	Ok(generation)
}

#[tauri::command]
fn disconnect(app: AppHandle, state: State<AppState>) {
	// Dropping the session says goodbye to the server in the background.
	lock(&state.session).take();
	let _ = sync_hotkeys(&app);
}

#[tauri::command]
fn join_channel(state: State<AppState>, channel_id: u64, password: Option<String>) -> Result<(), String> {
	state.send(Command::JoinChannel { channel_id, password })
}

#[tauri::command]
fn send_message(state: State<AppState>, target: ChatTarget, text: String) -> Result<(), String> {
	let text = text.trim();
	if text.is_empty() {
		return Ok(());
	}
	// The server rejects longer messages (limit is 1024 bytes after escaping).
	if text.len() > 1000 {
		return Err("Die Nachricht ist zu lang.".into());
	}
	state.send(Command::SendMessage { target, text: text.to_string() })
}

#[tauri::command]
fn poke(state: State<AppState>, client_id: u16, text: String) -> Result<(), String> {
	if text.chars().count() > 100 {
		return Err("Der Anstupser darf höchstens 100 Zeichen haben.".into());
	}
	state.send(Command::Poke { client_id, text })
}

/// Asks the server about permissions or changes them. The answer arrives as
/// an event that carries the same `id`.
#[tauri::command]
fn perm_request(state: State<AppState>, id: u32, request: perms::Request) -> Result<(), String> {
	state.send(Command::Perm { id, request })
}

/// Mute state is local first: it also applies while not connected.
#[tauri::command]
fn set_mic_muted(state: State<AppState>, muted: bool) { state.set_mic_muted(muted); }

#[tauri::command]
fn set_sound_muted(state: State<AppState>, muted: bool) { state.set_sound_muted(muted); }

#[tauri::command]
fn set_away(state: State<AppState>, message: Option<String>) -> Result<(), String> {
	state.send(Command::SetAway(message))
}

#[tauri::command]
fn set_nickname(state: State<AppState>, name: String) -> Result<(), String> {
	config::validate_nickname(&name)?;
	state.send(Command::SetNickname(name.trim().to_string()))
}

#[tauri::command]
fn set_client_volume(state: State<AppState>, client_id: u16, volume: f32) -> Result<(), String> {
	state.send(Command::SetClientVolume { client_id, volume })
}

/// Push-to-talk from inside the window (for systems without the input hook).
#[tauri::command]
fn set_ptt(state: State<AppState>, down: bool) { state.settings.set_ptt_down(down); }

/// Live preview while dragging sliders in the settings; nothing is stored.
#[tauri::command]
fn preview_audio(state: State<AppState>, audio: config::AudioConfig) { audio.apply(&state.settings); }

/// Records the next key or mouse button pressed anywhere. Fails on systems
/// without the input hook; the UI then records inside the window instead.
#[tauri::command]
async fn capture_hotkey(app: AppHandle) -> Result<Captured, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let state = app.state::<AppState>();
		if !state.hotkeys.supports_capture() {
			return Err("unsupported".to_string());
		}
		Ok(state.hotkeys.capture(Duration::from_secs(15)))
	})
	.await
	.map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_hotkey_capture(state: State<AppState>) { state.hotkeys.cancel_capture(); }

/// Creates, places, shows or hides the overlay window, whatever is needed to
/// get from its current state to the wanted one. Async, because windows cannot
/// be created from a command that blocks the main thread.
#[tauri::command]
async fn sync_overlay(app: AppHandle, wanted: bool, visible: bool, anchor: String, scale: f64) -> Result<(), String> {
	overlay::sync(&app, BROWSER_ARGS, wanted, visible, &anchor, scale)
}

/// Opens the microphone while the settings are open and nobody is connected,
/// so the level meter and the voice-activation threshold can be set up.
#[tauri::command]
fn start_mic_test(app: AppHandle, state: State<AppState>) {
	if state.connected() {
		return;
	}
	let mut slot = lock(&state.mic_test);
	if slot.is_some() {
		return;
	}
	let stop = Arc::new(AtomicBool::new(false));
	*slot = Some(stop.clone());
	let settings = state.settings.clone();
	let (device, output) = {
		let config = lock(&state.config);
		(config.audio.input_device.clone(), config.audio.output_device.clone())
	};
	let handle = app.clone();
	let _ = std::thread::Builder::new().name("mic-test".into()).spawn(move || {
		let state = handle.state::<AppState>();
		let emit = |event: UiEvent| {
			let session = state.generation.load(Ordering::SeqCst);
			let _ = handle.emit("engine", Envelope { session, event });
		};
		let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
		let _capture = match Capture::start(device.as_deref(), settings.clone(), tx) {
			Ok(c) => c,
			Err(e) => {
				emit(UiEvent::Error { message: format!("Microphone: {e}") });
				return;
			}
		};
		// "Hear yourself": what would be sent goes to the speakers instead.
		let (playback_tx, mut playback_rx) = tokio::sync::mpsc::unbounded_channel();
		let mut playback: Option<Playback> = None;
		let mut packets = 0u16;
		let (mut level, mut transmitting) = (0.0f32, false);
		let mut reported = Instant::now();
		while !stop.load(Ordering::SeqCst) {
			// Short steps, so the playback gets its packets evenly.
			std::thread::sleep(Duration::from_millis(10));
			if !settings.loopback() {
				playback = None;
			} else if playback.is_none() {
				match Playback::start(output.as_deref(), settings.clone(), playback_tx.clone()) {
					Ok(p) => playback = Some(p),
					Err(e) => {
						settings.set_loopback(false);
						emit(UiEvent::Error { message: format!("Audioausgabe: {e}") });
					}
				}
			}
			while playback_rx.try_recv().is_ok() {}
			while let Ok(msg) = rx.try_recv() {
				match msg {
					CaptureMsg::Frame { level: l, transmitting: t, packet } => {
						level = level.max(l);
						transmitting = t;
						if let (Some(playback), Some(packet)) = (&playback, &packet) {
							playback.play_loopback(packet, packets);
							packets = packets.wrapping_add(1);
						}
					}
					CaptureMsg::Failed(e) => {
						emit(UiEvent::Error { message: format!("Microphone: {e}") });
						return;
					}
				}
			}
			if reported.elapsed() >= Duration::from_millis(50) {
				emit(UiEvent::Mic { level, transmitting });
				level = 0.0;
				reported = Instant::now();
			}
		}
	});
}

#[tauri::command]
fn stop_mic_test(state: State<AppState>) {
	if let Some(stop) = lock(&state.mic_test).take() {
		stop.store(true, Ordering::SeqCst);
	}
}

/// "Hear yourself" in the settings: plays the microphone back the way others
/// hear it. Works with and without a connection.
#[tauri::command]
fn set_loopback(state: State<AppState>, on: bool) { state.settings.set_loopback(on); }

/// The text on the icon next to the clock: where we are connected to.
#[tauri::command]
fn set_tray_status(state: State<AppState>, text: String) {
	if let Some(tray) = &state.tray {
		tray.set_status(&text);
	}
}

/// An avatar or icon that was fetched from a server, as a `data:` URL the
/// interface can show right away. `None` while it is not there (yet).
#[tauri::command]
async fn asset(app: AppHandle, kind: AssetKind, key: String) -> Option<String> {
	tauri::async_runtime::spawn_blocking(move || {
		use base64::Engine as _;
		let (mime, data) = nachhall_core::assets::read(&app.state::<AppState>().cache, kind, &key)?;
		Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)))
	})
	.await
	.ok()
	.flatten()
}

/// Opens a web link from the chat in the default browser.
#[tauri::command]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
	let url = url.trim();
	if !(url.starts_with("https://") || url.starts_with("http://")) {
		return Err("Nur Web-Links können geöffnet werden.".into());
	}
	app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn bookmark_password(id: String) -> Option<String> { secrets::get(secrets::Kind::Bookmark, &id) }

#[tauri::command]
fn set_bookmark_password(id: String, password: Option<String>) -> Result<(), String> {
	match password.filter(|p| !p.is_empty()) {
		Some(p) => secrets::set(secrets::Kind::Bookmark, &id, &p),
		None => {
			secrets::delete(secrets::Kind::Bookmark, &id);
			Ok(())
		}
	}
}

/// The stored password of a channel. `key` is `address|channel path`; the
/// interface keeps the list of keys in the config and removes entries there.
#[tauri::command]
fn channel_password(key: String) -> Option<String> { secrets::get(secrets::Kind::Channel, &key) }

#[tauri::command]
fn set_channel_password(key: String, password: String) -> Result<(), String> {
	if password.is_empty() {
		return Err("Ein leeres Passwort lässt sich nicht speichern.".into());
	}
	secrets::set(secrets::Kind::Channel, &key, &password)
}

/// The identity Nachhall connects with, as far as others can see it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IdentityInfo {
	uid: String,
	level: u8,
	/// The nickname that came with an imported identity, if any.
	nickname: Option<String>,
}

#[tauri::command]
async fn current_identity(app: AppHandle) -> Result<IdentityInfo, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let path = app.state::<AppState>().dir.join("identity.json");
		let id = nachhall_core::identity::load_or_create(&path).map_err(|e| e.to_string())?;
		Ok(IdentityInfo { uid: teamspeak::uid(&id), level: id.level(), nickname: None })
	})
	.await
	.map_err(|e| e.to_string())?
}

/// The identities of an installed TeamSpeak client. Keys stay in the backend.
#[tauri::command]
async fn teamspeak_identities() -> Vec<teamspeak::FoundIdentity> {
	tauri::async_runtime::spawn_blocking(teamspeak::find_installed).await.unwrap_or_default()
}

/// Makes a TeamSpeak identity Nachhall's own: one found by its UID, or one
/// the user pasted. The previous identity is kept as a backup file.
#[tauri::command]
async fn import_identity(app: AppHandle, uid: Option<String>, text: Option<String>) -> Result<IdentityInfo, String> {
	tauri::async_runtime::spawn_blocking(move || {
		let found = match (uid, text) {
			(_, Some(text)) if !text.trim().is_empty() => teamspeak::from_text(&text)?,
			(Some(uid), _) => teamspeak::find_installed()
				.into_iter()
				.find(|f| f.uid == uid)
				.ok_or("Diese Identität wurde in TeamSpeak nicht mehr gefunden.")?,
			_ => return Err("Keine Identität angegeben.".into()),
		};
		let id = found.identity()?;
		let state = app.state::<AppState>();
		let path = state.dir.join("identity.json");
		let previous = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<tsclientlib::Identity>(&s).ok());
		if let Some(previous) = previous.filter(|p| teamspeak::uid(p) != found.uid) {
			let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
			nachhall_core::identity::save(&state.dir.join(format!("identity.backup-{stamp}.json")), &previous)
				.map_err(|e| format!("Die bisherige Identität konnte nicht gesichert werden: {e}"))?;
		}
		nachhall_core::identity::save(&path, &id).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
		Ok(IdentityInfo {
			uid: found.uid.clone(),
			level: id.level(),
			nickname: Some(found.nickname.clone()).filter(|n| !n.is_empty()),
		})
	})
	.await
	.map_err(|e| e.to_string())?
}

#[tauri::command]
fn update_status(app: AppHandle) -> updater::UpdateStatus { updater::status(&app) }

/// Looks for an update right now; the result arrives on the `update` event.
#[tauri::command]
fn check_update(app: AppHandle) {
	std::thread::spawn(move || {
		updater::check(&app);
	});
}

/// Leaves the server, installs the downloaded update and starts the new version.
#[tauri::command]
fn install_update(app: AppHandle, state: State<AppState>) -> Result<(), String> {
	lock(&state.session).take();
	if updater::install(&app, true)? {
		app.restart();
	}
	Err("Es liegt kein heruntergeladenes Update bereit.".into())
}

fn main() {
	tracing_subscriber::fmt::init();

	tauri::Builder::default()
		// Starting Nachhall again brings the open window forward. Two copies would
		// connect with the same identity, and servers refuse that as a clone.
		.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
			tray::show_main(app);
		}))
		.plugin(tauri_plugin_updater::Builder::new().build())
		.manage(updater::UpdateState::default())
		.plugin(tauri_plugin_opener::init())
		// Size, position and maximized state survive a restart. The frame is left
		// alone: that follows NACHHALL_NATIVE_FRAME, not the last session.
		.plugin(
			tauri_plugin_window_state::Builder::new()
				// The overlay is placed anew every time it is shown.
				.with_denylist(&["overlay"])
				.with_state_flags(
					tauri_plugin_window_state::StateFlags::SIZE
						| tauri_plugin_window_state::StateFlags::POSITION
						| tauri_plugin_window_state::StateFlags::MAXIMIZED,
				)
				.build(),
		)
		.setup(|app| {
			let dir = app.path().app_config_dir()?;
			let cache = app.path().app_cache_dir().unwrap_or_else(|_| dir.join("cache")).join("assets");
			let config = AppConfig::load(&dir.join("config.json"));
			let settings = Arc::new(AudioSettings::default());
			config.audio.apply(&settings);

			// macOS keeps its traffic lights and gets the content drawn underneath;
			// elsewhere the window is frameless and the UI draws its own controls.
			// NACHHALL_NATIVE_FRAME=1 falls back to the system frame.
			let native = std::env::var_os("NACHHALL_NATIVE_FRAME").is_some_and(|v| v != "0");
			let custom_frame = !native;

			// The window is painted in the theme's colour until the interface is up,
			// so a light or dark start does not flash the opposite first.
			let light = config.ui.appearance.get("mode").and_then(|m| m.as_str()) == Some("light");
			let backdrop = if light { tauri::window::Color(246, 247, 249, 255) } else { tauri::window::Color(28, 30, 34, 255) };

			let handle = app.handle().clone();
			let hotkeys = Hotkeys::start(app.handle(), move |action, pressed| on_hotkey(&handle, action, pressed));

			// No icon next to the clock is no reason not to start.
			let tray = tray::Tray::create(app.handle(), on_tray_wish)
				.map_err(|e| tracing::warn!("no tray icon: {e}"))
				.ok();

			app.manage(AppState {
				settings,
				session: Mutex::new(None),
				generation: AtomicU64::new(0),
				config: Mutex::new(config),
				dir,
				cache,
				custom_frame,
				hotkeys,
				mic_test: Mutex::new(None),
				tray,
			});
			let _ = sync_hotkeys(app.handle());

			let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
				.title("Nachhall")
				.inner_size(1240.0, 800.0)
				.min_inner_size(940.0, 600.0)
				.background_color(backdrop)
				.additional_browser_args(BROWSER_ARGS);
			if custom_frame {
				#[cfg(target_os = "macos")]
				{
					window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
				}
				#[cfg(not(target_os = "macos"))]
				{
					window = window.decorations(false);
				}
			}
			window.build()?;
			updater::start(app.handle().clone());
			Ok(())
		})
		// The overlay must not keep the app alive once its real window is gone.
		.on_window_event(|window, event| {
			if window.label() != "main" {
				return;
			}
			match event {
				// Closing the window in the middle of a conversation only puts it
				// away; the icon next to the clock brings it back or quits.
				tauri::WindowEvent::CloseRequested { api, .. } => {
					let state = window.state::<AppState>();
					if state.tray.is_some() && state.connected() && lock(&state.config).ui.close_to_tray {
						api.prevent_close();
						let _ = window.hide();
					}
				}
				tauri::WindowEvent::Destroyed => window.app_handle().exit(0),
				_ => {}
			}
		})
		.invoke_handler(tauri::generate_handler![
			platform,
			load_config,
			save_config,
			list_devices,
			connect,
			disconnect,
			join_channel,
			send_message,
			poke,
			perm_request,
			set_mic_muted,
			set_sound_muted,
			set_away,
			set_nickname,
			set_client_volume,
			set_ptt,
			preview_audio,
			capture_hotkey,
			cancel_hotkey_capture,
			sync_overlay,
			start_mic_test,
			stop_mic_test,
			set_loopback,
			set_tray_status,
			asset,
			open_link,
			bookmark_password,
			set_bookmark_password,
			channel_password,
			set_channel_password,
			current_identity,
			teamspeak_identities,
			import_identity,
			update_status,
			check_update,
			install_update,
		])
		.build(tauri::generate_context!())
		.expect("error while building Nachhall")
		.run(|app, event| {
			// An update that was downloaded but not installed yet goes in on the way out,
			// so the next start is already the new version.
			if let RunEvent::Exit = event {
				lock(&app.state::<AppState>().session).take();
				// Without a restart: the user just closed the app on purpose.
				if let Err(e) = updater::install(app, false) {
					tracing::warn!("{e}");
				}
			}
		});
}
