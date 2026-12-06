//! Avatars and icons: small pictures the server hands out over its file transfer.
//!
//! They are kept on disk under the name the server knows them by. An avatar is
//! named by the hash of its content and an icon by its checksum, so a file that
//! is there never goes stale and is shared between servers.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tsclientlib::FiletransferHandle;

/// Downloads running at the same time; servers only allow a few per client.
const PARALLEL: usize = 2;
/// Nobody waits longer than this for one picture.
const TIMEOUT: Duration = Duration::from_secs(20);
/// Icon ids below this are the icons built into every TeamSpeak client.
pub const FIRST_CUSTOM_ICON: u32 = 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
	Avatar,
	Icon,
}

impl AssetKind {
	fn folder(self) -> &'static str {
		match self {
			Self::Avatar => "avatars",
			Self::Icon => "icons",
		}
	}

	/// The largest file that is accepted, in bytes.
	fn limit(self) -> u64 {
		match self {
			Self::Avatar => 2 * 1024 * 1024,
			Self::Icon => 512 * 1024,
		}
	}

	/// Whether `key` is a name this kind of file can have. Everything else is
	/// refused, so a server cannot make us read or write some other path.
	fn accepts(self, key: &str) -> bool {
		match self {
			Self::Avatar => key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit()),
			Self::Icon => !key.is_empty() && key.len() <= 10 && key.bytes().all(|b| b.is_ascii_digit()),
		}
	}
}

/// Where a file of this kind and name lives, if the name is acceptable.
pub fn path(dir: &Path, kind: AssetKind, key: &str) -> Option<PathBuf> {
	kind.accepts(key).then(|| dir.join(kind.folder()).join(key.to_ascii_lowercase()))
}

/// The image type of a file, told by its first bytes. Only the bitmap formats
/// TeamSpeak itself accepts; anything else is not shown.
pub fn mime(data: &[u8]) -> Option<&'static str> {
	if data.starts_with(b"\x89PNG\r\n\x1a\n") {
		Some("image/png")
	} else if data.starts_with(&[0xff, 0xd8, 0xff]) {
		Some("image/jpeg")
	} else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
		Some("image/gif")
	} else if data.len() > 12 && data.starts_with(b"RIFF") && &data[8..12] == b"WEBP" {
		Some("image/webp")
	} else {
		None
	}
}

/// Reads a stored picture: its image type and its bytes.
pub fn read(dir: &Path, kind: AssetKind, key: &str) -> Option<(&'static str, Vec<u8>)> {
	let data = std::fs::read(path(dir, kind, key)?).ok()?;
	Some((mime(&data)?, data))
}

/// A picture to fetch: what it is and where the server keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Wanted {
	pub kind: AssetKind,
	pub key: String,
	pub remote: String,
}

/// Keeps track of what was asked for, so nothing is fetched twice and only a
/// few downloads run at once.
pub struct Queue {
	dir: Option<PathBuf>,
	asked: HashSet<(AssetKind, String)>,
	waiting: VecDeque<Wanted>,
	running: HashMap<FiletransferHandle, Wanted>,
	/// Downloads between the server's go-ahead and the last byte.
	reading: usize,
}

impl Queue {
	/// Without a directory nothing is fetched.
	pub fn new(dir: Option<PathBuf>) -> Self {
		Self { dir, asked: HashSet::new(), waiting: VecDeque::new(), running: HashMap::new(), reading: 0 }
	}

	/// Notes a picture that is in use. It is queued unless it is on disk
	/// already or was asked for before in this connection.
	pub fn want(&mut self, kind: AssetKind, key: &str, remote: impl FnOnce() -> String) {
		let Some(dir) = &self.dir else { return };
		let Some(file) = path(dir, kind, key) else { return };
		if self.asked.contains(&(kind, key.to_string())) {
			return;
		}
		self.asked.insert((kind, key.to_string()));
		if !file.exists() {
			self.waiting.push_back(Wanted { kind, key: key.to_string(), remote: remote() });
		}
	}

	/// The next picture to request, if another download may start.
	pub fn next(&mut self) -> Option<Wanted> {
		if self.running.len() + self.reading >= PARALLEL {
			return None;
		}
		self.waiting.pop_front()
	}

	pub fn started(&mut self, handle: FiletransferHandle, wanted: Wanted) { self.running.insert(handle, wanted); }

	/// The server answered a request. Returns what it was for; on success the
	/// caller reads the file and reports back with [`Queue::read_done`].
	pub fn answered(&mut self, handle: FiletransferHandle, success: bool) -> Option<Wanted> {
		let wanted = self.running.remove(&handle)?;
		if success {
			self.reading += 1;
		}
		Some(wanted)
	}

	pub fn read_done(&mut self) { self.reading = self.reading.saturating_sub(1); }

	/// A new connection starts from scratch: requests of the old one are void.
	pub fn reset(&mut self) {
		self.asked.clear();
		self.waiting.clear();
		self.running.clear();
	}

	pub fn dir(&self) -> Option<&Path> { self.dir.as_deref() }
}

/// Reads one picture from the server's transfer connection and stores it.
/// Returns whether a usable file is on disk afterwards.
pub async fn store(dir: PathBuf, wanted: Wanted, size: u64, mut stream: TcpStream) -> bool {
	let Some(file) = path(&dir, wanted.kind, &wanted.key) else { return false };
	if size == 0 || size > wanted.kind.limit() {
		return false;
	}
	let mut data = vec![0u8; size as usize];
	match tokio::time::timeout(TIMEOUT, stream.read_exact(&mut data)).await {
		Ok(Ok(_)) => {}
		_ => return false,
	}
	if mime(&data).is_none() {
		return false;
	}
	// Written under another name first, so a half-written file is never read.
	let partial = file.with_extension("part");
	let written = file
		.parent()
		.map_or(Ok(()), std::fs::create_dir_all)
		.and_then(|_| std::fs::write(&partial, &data))
		.and_then(|_| std::fs::rename(&partial, &file));
	if written.is_err() {
		let _ = std::fs::remove_file(&partial);
	}
	written.is_ok()
}

/// The badges a client wears, from TeamSpeak's `overwolf=0:badges=a,b,c`.
pub fn parse_badges(raw: &str) -> Vec<String> {
	raw.split(':')
		.find_map(|part| part.strip_prefix("badges="))
		.map(|list| {
			list.split(',')
				.filter(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
				.take(3)
				.map(str::to_ascii_lowercase)
				.collect()
		})
		.unwrap_or_default()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_plain_names_become_paths() {
		let dir = Path::new("cache");
		assert_eq!(
			path(dir, AssetKind::Avatar, "0123456789ABCDEF0123456789abcdef"),
			Some(dir.join("avatars").join("0123456789abcdef0123456789abcdef"))
		);
		assert_eq!(path(dir, AssetKind::Icon, "3053193187"), Some(dir.join("icons").join("3053193187")));
		for bad in ["", "..", "../../config", "0123456789abcdef0123456789abcde/", "abc"] {
			assert_eq!(path(dir, AssetKind::Avatar, bad), None, "{bad}");
		}
		for bad in ["", "-1", "12a", "..", "12345678901"] {
			assert_eq!(path(dir, AssetKind::Icon, bad), None, "{bad}");
		}
	}

	#[test]
	fn pictures_are_told_by_their_first_bytes() {
		assert_eq!(mime(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
		assert_eq!(mime(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
		assert_eq!(mime(b"GIF89a...."), Some("image/gif"));
		assert_eq!(mime(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
		assert_eq!(mime(b"<svg xmlns='http://www.w3.org/2000/svg'>"), None);
		assert_eq!(mime(b"MZ\x90\0"), None);
		assert_eq!(mime(b""), None);
	}

	#[test]
	fn nothing_is_asked_for_twice() {
		let mut queue = Queue::new(Some(PathBuf::from("does-not-exist")));
		queue.want(AssetKind::Icon, "1234", || "/icon_1234".into());
		queue.want(AssetKind::Icon, "1234", || unreachable!());
		queue.want(AssetKind::Icon, "../x", || unreachable!());
		queue.want(AssetKind::Icon, "5678", || "/icon_5678".into());
		queue.want(AssetKind::Icon, "9999", || "/icon_9999".into());

		// Two may run at once; the third waits until one is through.
		let first = queue.next().unwrap();
		assert_eq!(first.remote, "/icon_1234");
		queue.started(FiletransferHandle(1), first);
		let second = queue.next().unwrap();
		queue.started(FiletransferHandle(2), second);
		assert_eq!(queue.next(), None);
		assert_eq!(queue.answered(FiletransferHandle(1), true).unwrap().key, "1234");
		assert_eq!(queue.next(), None);
		queue.read_done();
		assert_eq!(queue.next().unwrap().key, "9999");
		assert_eq!(queue.answered(FiletransferHandle(7), true), None);

		let mut off = Queue::new(None);
		off.want(AssetKind::Icon, "1234", || unreachable!());
		assert_eq!(off.next(), None);
	}

	#[test]
	fn badges_are_read_from_the_client_property() {
		let a = "1cb07348-34a4-4741-b50f-c41e584370f7";
		let b = "50bbdbc8-0f2a-46eb-9808-602225b49627";
		assert_eq!(parse_badges(&format!("overwolf=0:badges={a},{b}")), vec![a.to_string(), b.to_string()]);
		assert_eq!(parse_badges(&format!("badges={}", a.to_uppercase())), vec![a.to_string()]);
		assert!(parse_badges("overwolf=1").is_empty());
		assert!(parse_badges("badges=../../x,<script>").is_empty());
		assert!(parse_badges("").is_empty());
	}
}
