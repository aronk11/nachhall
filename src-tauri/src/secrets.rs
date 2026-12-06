//! Passwords, kept in the system's credential store (Windows Credential
//! Manager, macOS Keychain, Linux kernel keyring) instead of the config file:
//! the server passwords of bookmarks and the passwords of channels.

const SERVICE: &str = "Nachhall";

/// What a password belongs to. Each kind has its own names in the store, so a
/// bookmark and a channel can never end up reading each other's entry.
#[derive(Clone, Copy)]
pub enum Kind {
	/// By the bookmark's id.
	Bookmark,
	/// By server address and channel path, as the interface builds it.
	Channel,
}

fn entry(kind: Kind, name: &str) -> Result<keyring::Entry, String> {
	let prefix = match kind {
		Kind::Bookmark => "bookmark",
		Kind::Channel => "channel",
	};
	keyring::Entry::new(SERVICE, &format!("{prefix}:{name}")).map_err(|e| e.to_string())
}

pub fn set(kind: Kind, name: &str, password: &str) -> Result<(), String> {
	entry(kind, name)?
		.set_password(password)
		.map_err(|e| format!("Passwort konnte nicht gespeichert werden: {e}"))
}

pub fn get(kind: Kind, name: &str) -> Option<String> { entry(kind, name).ok()?.get_password().ok() }

pub fn delete(kind: Kind, name: &str) {
	if let Ok(e) = entry(kind, name) {
		let _ = e.delete_credential();
	}
}
