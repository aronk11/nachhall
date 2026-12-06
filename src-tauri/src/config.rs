//! Settings and bookmarks, stored as JSON in the app's config directory.

use std::fs;
use std::io;
use std::path::Path;

use nachhall_core::{AudioSettings, TransmitMode};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
	pub id: String,
	pub name: String,
	pub address: String,
	#[serde(default)]
	pub nickname: Option<String>,
	#[serde(default)]
	pub channel: Option<String>,
	/// The server password sits in the system's credential store under the bookmark id.
	#[serde(default)]
	pub has_password: bool,
}

/// Global hotkeys besides push-to-talk (which lives in [`AudioConfig::ptt_key`]).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HotkeyConfig {
	pub toggle_mic: Option<String>,
	pub toggle_sound: Option<String>,
	pub toggle_away: Option<String>,
	pub toggle_overlay: Option<String>,
}

/// The server to reconnect to on the next start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastServer {
	pub address: String,
	#[serde(default)]
	pub channel: Option<String>,
	#[serde(default)]
	pub bookmark_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UiConfig {
	/// Short sounds for joins, leaves, pokes, messages and mute changes.
	pub sounds: bool,
	pub sound_volume: f32,
	pub auto_connect: bool,
	/// The user said no to taking over the TeamSpeak identity; do not ask again.
	pub identity_hint_dismissed: bool,
	pub last_server: Option<LastServer>,
	/// Which channels have a password in the system's credential store, as
	/// `address|channel path`. Only the names live here, never the passwords.
	pub channel_passwords: Vec<String>,
	/// How loud single people are played for us, by the unique id of their
	/// identity. 1.0 is unchanged and not stored, 0.0 is muted for us.
	pub volumes: std::collections::BTreeMap<String, f32>,
	/// Closing the window while connected keeps Nachhall running next to the clock.
	pub close_to_tray: bool,
	/// Colour scheme, accent, type, size and so on. The interface owns the shape
	/// and fills in whatever is missing, so this is stored as it comes.
	pub appearance: serde_json::Value,
	/// The in-game overlay: on or off, corner, what it shows. Owned by the
	/// interface in the same way.
	pub overlay: serde_json::Value,
}

impl Default for UiConfig {
	fn default() -> Self {
		Self {
			sounds: true,
			sound_volume: 0.5,
			auto_connect: false,
			identity_hint_dismissed: false,
			last_server: None,
			channel_passwords: Vec::new(),
			volumes: Default::default(),
			close_to_tray: true,
			appearance: serde_json::Value::Null,
			overlay: serde_json::Value::Null,
		}
	}
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioConfig {
	pub mode: TransmitMode,
	pub vad_threshold: f32,
	pub input_gain: f32,
	pub master_volume: f32,
	pub denoise: bool,
	pub input_device: Option<String>,
	pub output_device: Option<String>,
	/// Push-to-talk key as a `KeyboardEvent.code`, e.g. `F13` or `Backquote`.
	pub ptt_key: Option<String>,
}

impl Default for AudioConfig {
	fn default() -> Self {
		Self {
			mode: TransmitMode::VoiceActivity,
			vad_threshold: 0.04,
			input_gain: 1.0,
			master_volume: 1.0,
			denoise: true,
			input_device: None,
			output_device: None,
			ptt_key: None,
		}
	}
}

impl AudioConfig {
	/// Pushes the values into the live engine settings.
	pub fn apply(&self, settings: &AudioSettings) {
		settings.set_mode(self.mode);
		settings.set_vad_threshold(self.vad_threshold);
		settings.set_input_gain(self.input_gain);
		settings.set_master_volume(self.master_volume);
		settings.set_denoise(self.denoise);
	}
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
	pub nickname: String,
	pub bookmarks: Vec<Bookmark>,
	pub audio: AudioConfig,
	pub hotkeys: HotkeyConfig,
	pub ui: UiConfig,
}

impl Default for AppConfig {
	fn default() -> Self {
		let nickname = std::env::var("USER")
			.or_else(|_| std::env::var("USERNAME"))
			.ok()
			.filter(|n| n.chars().count() >= 3)
			.unwrap_or_else(|| "Nachhall".into());
		Self {
			nickname,
			bookmarks: Vec::new(),
			audio: AudioConfig::default(),
			hotkeys: HotkeyConfig::default(),
			ui: UiConfig::default(),
		}
	}
}

impl AppConfig {
	/// Loads the config. A missing file yields the defaults; a damaged one is
	/// moved aside (`config.json.bak`) so nothing is silently overwritten.
	pub fn load(path: &Path) -> Self {
		let text = match fs::read_to_string(path) {
			Ok(text) => text,
			Err(e) => {
				if e.kind() != io::ErrorKind::NotFound {
					tracing::warn!(error = %e, "Could not read config");
				}
				return Self::default();
			}
		};
		match serde_json::from_str(&text) {
			Ok(config) => config,
			Err(e) => {
				tracing::warn!(error = %e, "Config is damaged, keeping a backup and starting fresh");
				let _ = fs::rename(path, path.with_extension("json.bak"));
				Self::default()
			}
		}
	}

	pub fn save(&self, path: &Path) -> io::Result<()> {
		if let Some(dir) = path.parent() {
			fs::create_dir_all(dir)?;
		}
		let tmp = path.with_extension("json.tmp");
		fs::write(&tmp, serde_json::to_vec_pretty(self).map_err(io::Error::other)?)?;
		fs::rename(&tmp, path)
	}
}

/// TeamSpeak accepts nicknames of 3 to 30 characters.
pub fn validate_nickname(name: &str) -> Result<(), String> {
	match name.trim().chars().count() {
		3..=30 => Ok(()),
		_ => Err("Der Nickname muss 3 bis 30 Zeichen lang sein.".into()),
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn round_trip_and_recovery() {
		let dir = std::env::temp_dir().join(format!("nachhall-cfg-{}", std::process::id()));
		let _ = fs::remove_dir_all(&dir);
		let path = dir.join("config.json");

		assert_eq!(AppConfig::load(&path), AppConfig::default());

		let mut config = AppConfig::default();
		config.audio.ptt_key = Some("F13".into());
		config.bookmarks.push(Bookmark {
			id: "1".into(),
			name: "Zuhause".into(),
			address: "ts.example.org".into(),
			nickname: None,
			channel: Some("Lobby".into()),
			has_password: true,
		});
		config.hotkeys.toggle_mic = Some("Ctrl+Shift+KeyM".into());
		config.ui.auto_connect = true;
		config.save(&path).unwrap();
		assert_eq!(AppConfig::load(&path), config);

		// Older or hand-edited files with missing fields still load.
		fs::write(&path, r#"{"nickname":"Aron","audio":{"mode":"pushToTalk"}}"#).unwrap();
		let partial = AppConfig::load(&path);
		assert_eq!(partial.nickname, "Aron");
		assert_eq!(partial.audio.mode, TransmitMode::PushToTalk);
		assert!(partial.audio.denoise);
		assert!(partial.ui.sounds);
		assert_eq!(partial.hotkeys, HotkeyConfig::default());

		fs::write(&path, "{ broken").unwrap();
		assert_eq!(AppConfig::load(&path), AppConfig::default());
		assert!(path.with_extension("json.bak").exists());
		fs::remove_dir_all(&dir).unwrap();
	}

	#[test]
	fn nickname_rules() {
		assert!(validate_nickname("abc").is_ok());
		assert!(validate_nickname("ab").is_err());
		assert!(validate_nickname("  ab  ").is_err());
		assert!(validate_nickname(&"x".repeat(31)).is_err());
		assert!(validate_nickname("Jürgen").is_ok());
	}
}
