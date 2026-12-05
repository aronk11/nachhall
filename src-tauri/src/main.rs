// No console window next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod updater;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use nachhall_core::{
	AudioSettings, ChatTarget, Command, ConnState, ConnectConfig, DeviceList, Session, TransmitMode,
	UiEvent,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use config::AppConfig;

struct AppState {
	settings: Arc<AudioSettings>,
	session: Mutex<Option<Session>>,
	/// Counts connection attempts so the UI can ignore events of an old one.
	generation: AtomicU64,
	config: Mutex<AppConfig>,
	dir: PathBuf,
	custom_frame: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

impl AppState {
	fn send(&self, command: Command) -> Result<(), String> {
		match &*lock(&self.session) {
			Some(session) if session.send(command) => Ok(()),
			_ => Err("Nicht verbunden.".into()),
		}
	}
}

/// What the UI receives on the `engine` event.
#[derive(Clone, Serialize)]
struct Envelope {
	session: u64,
	event: UiEvent,
}

/// Registers the global push-to-talk key while it is needed and releases it
/// otherwise. A global shortcut swallows the key for every other program, so
/// it is only held while connected in push-to-talk mode.
fn sync_ptt(app: &AppHandle) -> Result<(), String> {
	let state = app.state::<AppState>();
	let shortcuts = app.global_shortcut();
	shortcuts.unregister_all().map_err(|e| e.to_string())?;
	state.settings.set_ptt_down(false);

	let connected = lock(&state.session).as_ref().is_some_and(Session::is_running);
	let audio = lock(&state.config).audio.clone();
	if !connected || audio.mode != TransmitMode::PushToTalk {
		return Ok(());
	}
	let Some(key) = audio.ptt_key.filter(|k| !k.is_empty()) else { return Ok(()) };
	let shortcut: Shortcut =
		key.parse().map_err(|_| format!("Die Taste „{key}“ kann nicht global belegt werden."))?;
	shortcuts.register(shortcut).map_err(|e| {
		format!("Die Taste „{key}“ konnte nicht global registriert werden ({e}). Push-to-Talk funktioniert, solange das Fenster im Vordergrund ist.")
	})
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Platform {
	os: &'static str,
	custom_frame: bool,
	version: &'static str,
}

#[tauri::command]
fn platform(state: State<AppState>) -> Platform {
	Platform {
		os: std::env::consts::OS,
		custom_frame: state.custom_frame,
		version: env!("CARGO_PKG_VERSION"),
	}
}

#[tauri::command]
fn load_config(state: State<AppState>) -> AppConfig { lock(&state.config).clone() }

/// Stores the config and applies it to the running engine. Returns a warning
/// if everything was saved but the push-to-talk key could not be registered.
#[tauri::command]
fn save_config(app: AppHandle, state: State<AppState>, config: AppConfig) -> Result<Option<String>, String> {
	config::validate_nickname(&config.nickname)?;
	config.audio.apply(&state.settings);
	config.save(&state.dir.join("config.json")).map_err(|e| format!("Speichern fehlgeschlagen: {e}"))?;
	let devices = Command::SetDevices {
		input: config.audio.input_device.clone(),
		output: config.audio.output_device.clone(),
	};
	*lock(&state.config) = config;
	// Not being connected is fine here; the devices are used on the next connect.
	let _ = state.send(devices);
	Ok(sync_ptt(&app).err())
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
	{
		let app_config = lock(&state.config);
		config.input_device = app_config.audio.input_device.clone();
		config.output_device = app_config.audio.output_device.clone();
	}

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
				let _ = sync_ptt(&handle);
			}
		}
	})
	.map_err(|e| format!("Verbindung konnte nicht gestartet werden: {e}"))?;

	// Replacing the previous session drops it, which disconnects it.
	*lock(&state.session) = Some(session);
	if let Err(warning) = sync_ptt(&app) {
		let _ = app.emit("engine", Envelope { session: generation, event: UiEvent::Error { message: warning } });
	}
	Ok(generation)
}

#[tauri::command]
fn disconnect(app: AppHandle, state: State<AppState>) {
	// Dropping the session says goodbye to the server in the background.
	lock(&state.session).take();
	let _ = sync_ptt(&app);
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

/// Mute state is local first: it also applies while not connected.
#[tauri::command]
fn set_mic_muted(state: State<AppState>, muted: bool) {
	state.settings.set_mic_muted(muted);
	let _ = state.send(Command::SetMicMuted(muted));
}

#[tauri::command]
fn set_sound_muted(state: State<AppState>, muted: bool) {
	state.settings.set_sound_muted(muted);
	let _ = state.send(Command::SetSoundMuted(muted));
}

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

/// Push-to-talk from inside the window (the global shortcut covers the rest).
#[tauri::command]
fn set_ptt(state: State<AppState>, down: bool) { state.settings.set_ptt_down(down); }

/// Live preview while dragging sliders in the settings; nothing is stored.
#[tauri::command]
fn preview_audio(state: State<AppState>, audio: config::AudioConfig) { audio.apply(&state.settings); }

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
	let _ = sync_ptt(&app);
	if updater::install(&app, true)? {
		app.restart();
	}
	Err("Es liegt kein heruntergeladenes Update bereit.".into())
}

fn main() {
	tracing_subscriber::fmt::init();

	tauri::Builder::default()
		.plugin(tauri_plugin_updater::Builder::new().build())
		.manage(updater::UpdateState::default())
		.plugin(
			tauri_plugin_global_shortcut::Builder::new()
				.with_handler(|app, _shortcut, event| {
					let down = event.state() == ShortcutState::Pressed;
					app.state::<AppState>().settings.set_ptt_down(down);
				})
				.build(),
		)
		.setup(|app| {
			let dir = app.path().app_config_dir()?;
			let config = AppConfig::load(&dir.join("config.json"));
			let settings = Arc::new(AudioSettings::default());
			config.audio.apply(&settings);

			// macOS keeps its traffic lights and gets the content drawn underneath;
			// elsewhere the window is frameless and the UI draws its own controls.
			// NACHHALL_NATIVE_FRAME=1 falls back to the system frame.
			let native = std::env::var_os("NACHHALL_NATIVE_FRAME").is_some_and(|v| v != "0");
			let custom_frame = !native;

			app.manage(AppState {
				settings,
				session: Mutex::new(None),
				generation: AtomicU64::new(0),
				config: Mutex::new(config),
				dir,
				custom_frame,
			});

			let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
				.title("Nachhall")
				.inner_size(1240.0, 800.0)
				.min_inner_size(940.0, 600.0);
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
			set_mic_muted,
			set_sound_muted,
			set_away,
			set_nickname,
			set_client_volume,
			set_ptt,
			preview_audio,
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
