//! Self-update from the GitHub releases of this repository.
//!
//! A few seconds after start, and then every few hours, Nachhall fetches
//! `latest.json` from the newest GitHub release. If that names a newer version,
//! the package is downloaded in the background and its signature is checked
//! against the public key in `tauri.conf.json`. The UI then offers to restart
//! into the new version; if nobody clicks, it is installed when the app closes.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(5);
const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// What the UI receives on the `update` event and from `update_status`.
#[derive(Clone, Default, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateStatus {
	#[default]
	Idle,
	Checking,
	UpToDate,
	Downloading { version: String, percent: Option<u8> },
	Ready { version: String, notes: Option<String> },
	Failed { message: String },
}

#[derive(Default)]
pub struct UpdateState {
	status: Mutex<UpdateStatus>,
	/// A downloaded, signature-checked update waiting to be installed.
	ready: Mutex<Option<(Update, Vec<u8>)>>,
	busy: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

fn set(app: &AppHandle, status: UpdateStatus) {
	*lock(&app.state::<UpdateState>().status) = status.clone();
	let _ = app.emit("update", status);
}

pub fn status(app: &AppHandle) -> UpdateStatus { lock(&app.state::<UpdateState>().status).clone() }

/// Starts the background checks. Debug builds never update themselves.
pub fn start(app: AppHandle) {
	if cfg!(debug_assertions) {
		return;
	}
	let _ = std::thread::Builder::new().name("updater".into()).spawn(move || {
		std::thread::sleep(FIRST_CHECK);
		// Stop once an update is waiting; there is nothing newer to fetch until it is installed.
		while !check(&app) {
			std::thread::sleep(INTERVAL);
		}
	});
}

/// Checks once and downloads a newer version. Returns true if one is ready.
pub fn check(app: &AppHandle) -> bool {
	let state = app.state::<UpdateState>();
	if lock(&state.ready).is_some() {
		return true;
	}
	if state.busy.swap(true, Ordering::SeqCst) {
		return false;
	}
	let ready = tauri::async_runtime::block_on(check_and_download(app));
	state.busy.store(false, Ordering::SeqCst);
	ready
}

async fn check_and_download(app: &AppHandle) -> bool {
	let updater = match app.updater() {
		Ok(updater) => updater,
		Err(e) => {
			tracing::warn!("updater unavailable: {e}");
			return false;
		}
	};
	set(app, UpdateStatus::Checking);
	let update = match updater.check().await {
		Ok(Some(update)) => update,
		Ok(None) => {
			set(app, UpdateStatus::UpToDate);
			return false;
		}
		Err(e) => {
			// Offline or GitHub unreachable: try again next round, don't bother the user.
			tracing::warn!("update check failed: {e}");
			set(app, UpdateStatus::Failed { message: e.to_string() });
			return false;
		}
	};

	let version = update.version.clone();
	set(app, UpdateStatus::Downloading { version: version.clone(), percent: None });
	let mut received: u64 = 0;
	let mut last: Option<u8> = None;
	let progress_version = version.clone();
	let result = update
		.download(
			|chunk, total| {
				received += chunk as u64;
				let percent = total.filter(|t| *t > 0).map(|t| (received * 100 / t).min(100) as u8);
				if percent != last {
					last = percent;
					set(app, UpdateStatus::Downloading { version: progress_version.clone(), percent });
				}
			},
			|| {},
		)
		.await;

	match result {
		Ok(bytes) => {
			let notes = update.body.clone().filter(|n| !n.trim().is_empty());
			*lock(&app.state::<UpdateState>().ready) = Some((update, bytes));
			set(app, UpdateStatus::Ready { version, notes });
			true
		}
		Err(e) => {
			tracing::warn!("update download failed: {e}");
			set(app, UpdateStatus::Failed { message: format!("Download von {version} fehlgeschlagen: {e}") });
			false
		}
	}
}

/// Installs the waiting update. On Windows the installer takes over, the app
/// exits right here and, with `restart`, the installer starts the new version.
/// Elsewhere the files are replaced in place and the caller restarts.
pub fn install(app: &AppHandle, restart: bool) -> Result<bool, String> {
	let Some((update, bytes)) = lock(&app.state::<UpdateState>().ready).take() else {
		return Ok(false);
	};
	let update = update.restart_after_install(restart);
	update.install(&bytes).map_err(|e| format!("Das Update konnte nicht installiert werden: {e}"))?;
	Ok(true)
}
