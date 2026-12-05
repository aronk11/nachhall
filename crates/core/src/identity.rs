//! Loading and persisting the TeamSpeak identity (the private key that makes
//! a server recognise you across sessions).

use std::fs;
use std::io;
use std::path::Path;

use tsclientlib::Identity;

/// Loads the identity at `path`, creating and saving a new one if the file
/// does not exist yet.
///
/// A file that exists but cannot be parsed is an error: silently replacing it
/// would cost the user their server groups and channel rights.
pub fn load_or_create(path: &Path) -> io::Result<Identity> {
	match fs::read_to_string(path) {
		Ok(s) => serde_json::from_str(&s).map_err(|e| {
			io::Error::new(
				io::ErrorKind::InvalidData,
				format!("identity file {} is damaged: {e}", path.display()),
			)
		}),
		Err(e) if e.kind() == io::ErrorKind::NotFound => {
			let id = Identity::create();
			save(path, &id)?;
			Ok(id)
		}
		Err(e) => Err(e),
	}
}

/// Writes the identity atomically so a crash cannot leave half a key on disk.
pub fn save(path: &Path, id: &Identity) -> io::Result<()> {
	if let Some(dir) = path.parent() {
		fs::create_dir_all(dir)?;
	}
	let tmp = path.with_extension("json.tmp");
	let json = serde_json::to_string(id).map_err(io::Error::other)?;
	write_private(&tmp, json.as_bytes())?;
	fs::rename(&tmp, path)
}

#[cfg(unix)]
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
	use std::io::Write;
	use std::os::unix::fs::OpenOptionsExt;
	let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
	f.write_all(data)?;
	f.sync_all()
}

#[cfg(not(unix))]
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> { fs::write(path, data) }

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn creates_then_reloads_the_same_identity() {
		let dir = std::env::temp_dir().join(format!("nachhall-id-{}", std::process::id()));
		let path = dir.join("identity.json");
		let _ = fs::remove_dir_all(&dir);

		let a = load_or_create(&path).unwrap();
		let b = load_or_create(&path).unwrap();
		assert_eq!(a.key().to_pub().get_uid(), b.key().to_pub().get_uid());
		assert_eq!(a.counter(), b.counter());
		assert!(a.level() >= 8);

		fs::write(&path, "not json").unwrap();
		assert_eq!(load_or_create(&path).unwrap_err().kind(), io::ErrorKind::InvalidData);
		fs::remove_dir_all(&dir).unwrap();
	}
}
