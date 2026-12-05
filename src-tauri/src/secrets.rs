//! Server passwords of bookmarks, kept in the system's credential store
//! (Windows Credential Manager, macOS Keychain, Linux kernel keyring) instead
//! of the config file.

const SERVICE: &str = "Nachhall";

fn entry(id: &str) -> Result<keyring::Entry, String> {
	keyring::Entry::new(SERVICE, &format!("bookmark:{id}")).map_err(|e| e.to_string())
}

pub fn set(id: &str, password: &str) -> Result<(), String> {
	entry(id)?.set_password(password).map_err(|e| format!("Passwort konnte nicht gespeichert werden: {e}"))
}

pub fn get(id: &str) -> Option<String> { entry(id).ok()?.get_password().ok() }

pub fn delete(id: &str) {
	if let Ok(e) = entry(id) {
		let _ = e.delete_credential();
	}
}
