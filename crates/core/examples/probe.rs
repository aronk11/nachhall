//! Headless smoke test: connects to a server and prints every engine event
//! as one JSON line. Handy for debugging without the UI.
//!
//!     cargo run -p nachhall-core --example probe -- ts.example.org Nickname

use std::sync::mpsc;
use std::sync::Arc;

use nachhall_core::{AudioSettings, ConnState, ConnectConfig, Session, UiEvent};

fn main() {
	let mut args = std::env::args().skip(1);
	let address = args.next().unwrap_or_else(|| "localhost".into());
	let nickname = args.next().unwrap_or_else(|| "nachhall-probe".into());

	let config = ConnectConfig {
		address,
		nickname,
		server_password: None,
		channel: None,
		channel_password: None,
		identity_path: std::env::temp_dir().join("nachhall-probe-identity.json"),
		cache_dir: None,
		input_device: None,
		output_device: None,
	};
	let (tx, rx) = mpsc::channel();
	let _session = Session::connect(config, Arc::new(AudioSettings::default()), move |event| {
		let _ = tx.send(event);
	})
	.expect("failed to start session thread");

	for event in rx {
		// The microphone level arrives 20 times a second; skip it.
		if matches!(event, UiEvent::Mic { .. }) {
			continue;
		}
		println!("{}", serde_json::to_string(&event).unwrap());
		if matches!(event, UiEvent::Status { state: ConnState::Disconnected, .. }) {
			break;
		}
	}
}
