//! Finds the identities of an installed TeamSpeak client, so Nachhall can use
//! the same one: servers then recognise you with your groups and rights.
//!
//! TeamSpeak 5 and 6 keep them in `settings.db` as protobuf items, TeamSpeak 3
//! as an ini-style block in the same kind of database. Both store the key in
//! TeamSpeak's own obfuscated form (`<counter>V<base64>`), which tsclientlib
//! reads. Exported identity files (`.ini`) and the bare string work, too.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use tsclientlib::Identity;

/// An identity found in a TeamSpeak installation or pasted by the user.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundIdentity {
	/// Where it came from, e.g. "TeamSpeak 6".
	pub source: String,
	pub name: String,
	pub nickname: String,
	/// The public unique ID servers know you by.
	pub uid: String,
	pub level: u8,
	/// The identity TeamSpeak uses unless a bookmark says otherwise.
	pub is_default: bool,
	/// The private key in TeamSpeak's format. Never leaves the backend.
	#[serde(skip)]
	key: String,
}

impl FoundIdentity {
	fn new(source: &str, name: &str, nickname: &str, key: &str, is_default: bool) -> Option<Self> {
		let key = key.trim().trim_matches('"').to_string();
		let id = Identity::new_from_ts_str(&key).ok()?;
		Some(Self {
			source: source.into(),
			name: name.trim().into(),
			nickname: nickname.trim().into(),
			uid: uid(&id),
			level: id.level(),
			is_default,
			key,
		})
	}

	pub fn identity(&self) -> Result<Identity, String> {
		Identity::new_from_ts_str(&self.key).map_err(|e| format!("Die Identität ist ungültig: {e}"))
	}
}

/// The public unique ID of an identity, as TeamSpeak shows it.
pub fn uid(id: &Identity) -> String { id.key().to_pub().get_uid() }

/// Looks through the usual places of TeamSpeak 3, 5 and 6. Identities found
/// more than once (e.g. synced between clients) are listed once.
pub fn find_installed() -> Vec<FoundIdentity> {
	let mut found: Vec<FoundIdentity> = Vec::new();
	for (path, source) in candidate_databases() {
		match read_settings_db(&path, source) {
			Ok(list) => {
				for id in list {
					match found.iter_mut().find(|f| f.uid == id.uid) {
						Some(existing) => existing.is_default |= id.is_default,
						None => found.push(id),
					}
				}
			}
			Err(e) => tracing::warn!(path = %path.display(), error = %e, "Could not read TeamSpeak settings"),
		}
	}
	// The default first, then the higher security level.
	found.sort_by(|a, b| b.is_default.cmp(&a.is_default).then(b.level.cmp(&a.level)));
	found
}

fn candidate_databases() -> Vec<(PathBuf, &'static str)> {
	let mut out = Vec::new();
	let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
	let mut new_client_dirs = Vec::new();
	let mut ts3 = Vec::new();
	if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
		new_client_dirs.push(appdata.join("TeamSpeak"));
		ts3.push(appdata.join("TS3Client").join("settings.db"));
	}
	if let Some(home) = &home {
		new_client_dirs.push(home.join(".config").join("TeamSpeak"));
		new_client_dirs.push(home.join("Library").join("Application Support").join("TeamSpeak"));
		ts3.push(home.join(".ts3client").join("settings.db"));
		ts3.push(home.join("Library").join("Application Support").join("TeamSpeak 3").join("settings.db"));
	}
	// TeamSpeak 5/6 keep one folder per profile ("Default").
	for dir in new_client_dirs {
		let Ok(entries) = std::fs::read_dir(&dir) else { continue };
		for entry in entries.flatten() {
			let db = entry.path().join("settings.db");
			if db.is_file() {
				out.push((db, "TeamSpeak 6"));
			}
		}
	}
	out.extend(ts3.into_iter().filter(|p| p.is_file()).map(|p| (p, "TeamSpeak 3")));
	out
}

/// Reads the identities of one TeamSpeak `settings.db`.
pub fn read_settings_db(path: &Path, source: &str) -> Result<Vec<FoundIdentity>, String> {
	let db = open_read_only(path)?;
	let tables: Vec<String> = db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.and_then(|mut st| st.query_map([], |r| r.get(0))?.collect())
		.map_err(|e| e.to_string())?;
	let mut out = Vec::new();
	if tables.iter().any(|t| t == "ProtobufItems") {
		let mut st = db.prepare("SELECT value FROM ProtobufItems").map_err(|e| e.to_string())?;
		let mut rows = st.query([]).map_err(|e| e.to_string())?;
		while let Some(row) = rows.next().map_err(|e| e.to_string())? {
			let Ok(bytes) = row.get_ref(0).map_err(|_| ()).and_then(|v| v.as_bytes().map_err(|_| ())) else { continue };
			if let Some(id) = identity_from_item(bytes, source) {
				out.push(id);
			}
		}
	}
	if tables.iter().any(|t| t == "Identities") {
		let text: Option<String> = db
			.query_row("SELECT value FROM Identities WHERE key = 'Identities'", [], |r| r.get(0))
			.ok();
		if let Some(text) = text {
			out.extend(parse_ini(&text, source));
		}
	}
	Ok(out)
}

/// Opens the database without writing to it. If TeamSpeak holds a lock, a
/// private copy is read instead.
fn open_read_only(path: &Path) -> Result<Connection, String> {
	let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
	let try_open = |p: &Path| -> rusqlite::Result<Connection> {
		let db = Connection::open_with_flags(p, flags)?;
		db.busy_timeout(std::time::Duration::from_millis(1500))?;
		db.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))?;
		Ok(db)
	};
	match try_open(path) {
		Ok(db) => Ok(db),
		Err(first) => {
			let copy = std::env::temp_dir().join(format!("nachhall-ts-{}.db", std::process::id()));
			std::fs::copy(path, &copy).map_err(|_| first.to_string())?;
			let db = try_open(&copy).map_err(|e| e.to_string());
			// The connection keeps the file open; it is removed when Nachhall exits or next time.
			db
		}
	}
}

// ── TeamSpeak 5/6: protobuf items ────────────────────────────────────────

fn varint(b: &[u8], i: &mut usize) -> Option<u64> {
	let mut value = 0u64;
	for shift in (0..64).step_by(7) {
		let byte = *b.get(*i)?;
		*i += 1;
		value |= u64::from(byte & 0x7f) << shift;
		if byte & 0x80 == 0 {
			return Some(value);
		}
	}
	None
}

enum Field<'a> {
	Varint(u64),
	Bytes(&'a [u8]),
}

/// A minimal protobuf reader: field number and value, nothing more is needed.
fn fields(b: &[u8]) -> Vec<(u64, Field<'_>)> {
	let mut out = Vec::new();
	let mut i = 0;
	while i < b.len() {
		let Some(key) = varint(b, &mut i) else { break };
		let number = key >> 3;
		match key & 7 {
			0 => match varint(b, &mut i) {
				Some(v) => out.push((number, Field::Varint(v))),
				None => break,
			},
			1 => i += 8,
			2 => {
				let Some(len) = varint(b, &mut i).and_then(|l| usize::try_from(l).ok()) else { break };
				let Some(end) = i.checked_add(len).filter(|&e| e <= b.len()) else { break };
				out.push((number, Field::Bytes(&b[i..end])));
				i = end;
			}
			5 => i += 4,
			_ => break,
		}
	}
	out
}

/// An item holding an identity has it in field 17: key (1), name (2),
/// nickname (3) and whether it is the default (5).
fn identity_from_item(item: &[u8], source: &str) -> Option<FoundIdentity> {
	let inner = fields(item).into_iter().find_map(|(n, f)| match f {
		Field::Bytes(b) if n == 17 => Some(b),
		_ => None,
	})?;
	let parts = fields(inner);
	let text = |n: u64| {
		parts
			.iter()
			.find_map(|(f, v)| match v {
				Field::Bytes(b) if *f == n => std::str::from_utf8(b).ok(),
				_ => None,
			})
			.unwrap_or("")
	};
	let is_default = parts.iter().any(|(f, v)| *f == 5 && matches!(v, Field::Varint(1)));
	FoundIdentity::new(source, text(2), text(3), text(1), is_default)
}

// ── TeamSpeak 3 and exported files: ini ──────────────────────────────────

/// Reads TeamSpeak 3's identity block (`1/identity="…"`, `SelectedIdentity=…`)
/// as well as an exported identity file (`identity="…"` without a number).
pub fn parse_ini(text: &str, source: &str) -> Vec<FoundIdentity> {
	use std::collections::BTreeMap;
	let mut entries: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
	let mut selected = None;
	for line in text.lines() {
		let Some((key, value)) = line.split_once('=') else { continue };
		let key = key.trim();
		let value = value.trim().trim_matches('"').to_string();
		if key.eq_ignore_ascii_case("SelectedIdentity") {
			selected = Some(value);
			continue;
		}
		let (group, field) = match key.split_once(['/', '\\']) {
			Some((g, f)) => (g.to_string(), f),
			None => (String::new(), key),
		};
		entries.entry(group).or_default().insert(field.to_ascii_lowercase(), value);
	}
	entries
		.values()
		.filter_map(|e| {
			let name = e.get("id").map(String::as_str).unwrap_or("");
			let is_default = selected.as_deref().is_some_and(|s| s == name);
			FoundIdentity::new(source, name, e.get("nickname").map(String::as_str).unwrap_or(""), e.get("identity")?, is_default)
		})
		.collect()
}

/// An identity the user pasted: an exported `.ini` or just the `<counter>V…` string.
pub fn from_text(text: &str) -> Result<FoundIdentity, String> {
	let text = text.trim();
	if let Some(id) = parse_ini(text, "Eingefügt").into_iter().next() {
		return Ok(id);
	}
	FoundIdentity::new("Eingefügt", "", "", text, false)
		.ok_or_else(|| "Das sieht nicht nach einer TeamSpeak-Identität aus. Erwartet wird der Export aus TeamSpeak (Datei oder Text mit „…V…“).".into())
}

#[cfg(test)]
mod tests {
	use super::*;
	use base64::Engine;

	/// TeamSpeak's obfuscated form of a key, the inverse of tsclientlib's reader.
	fn obfuscate(id: &Identity) -> String {
		use sha1::Digest;
		let mut data = id.key().to_ts().into_bytes();
		for (i, b) in data.iter_mut().take(100).enumerate() {
			*b ^= tsproto_types_obfuscation()[i];
		}
		let pos = data[20..].iter().position(|b| *b == 0).unwrap_or(data.len() - 20);
		let hash = sha1::Sha1::digest(&data[20..20 + pos]);
		for i in 0..20 {
			data[i] ^= hash[i];
		}
		format!("{}V{}", id.counter(), base64::engine::general_purpose::STANDARD.encode(data))
	}

	fn tsproto_types_obfuscation() -> &'static [u8] {
		b"b9dfaa7bee6ac57ac7b65f1094a1c155e747327bc2fe5d51c512023fe54a280201004e90ad1daaae1075d53b7d571c30e063b5a62a4a017bb394833aa0983e6e"
	}

	fn item(key: &str, name: &str, nickname: &str, default: bool) -> Vec<u8> {
		fn field(n: u8, data: &[u8]) -> Vec<u8> {
			let mut out = vec![(n << 3) | 2];
			let mut len = data.len();
			loop {
				let byte = (len & 0x7f) as u8;
				len >>= 7;
				if len == 0 {
					out.push(byte);
					break;
				}
				out.push(byte | 0x80);
			}
			out.extend_from_slice(data);
			out
		}
		let mut inner = [field(1, key.as_bytes()), field(2, name.as_bytes()), field(3, nickname.as_bytes())].concat();
		inner.extend_from_slice(&[5 << 3, u8::from(default)]);
		let mut outer = field(2, b"40a0c59e-ac46-c3da-f874-ea6b106dd937");
		// Field 17 needs a two-byte key.
		let mut wrapped = field(17 & 0x0f, &inner);
		wrapped[0] = 0x8a;
		wrapped.insert(1, 0x01);
		outer.extend(wrapped);
		outer
	}

	#[test]
	fn reads_identities_from_all_formats() {
		let id = Identity::create();
		let key = obfuscate(&id);
		let expected = uid(&id);

		// The bare string and an exported file.
		assert_eq!(from_text(&key).unwrap().uid, expected);
		let ini = format!("[Identity]\nid=Spielen\nidentity=\"{key}\"\nnickname=Aron\n");
		let found = from_text(&ini).unwrap();
		assert_eq!((found.uid.as_str(), found.name.as_str(), found.nickname.as_str()), (expected.as_str(), "Spielen", "Aron"));
		assert_eq!(found.identity().unwrap().counter(), id.counter());

		// TeamSpeak 3's block with a selected identity.
		let other = obfuscate(&Identity::create());
		let ts3 = format!("[Identities]\n1/id=Alt\n1/identity=\"{other}\"\n2/id=Haupt\n2/identity=\"{key}\"\n2/nickname=Aron\nsize=2\nSelectedIdentity=Haupt\n");
		let list = parse_ini(&ts3, "TeamSpeak 3");
		assert_eq!(list.len(), 2);
		assert!(list.iter().any(|f| f.uid == expected && f.is_default));

		// TeamSpeak 6's protobuf item.
		let found = identity_from_item(&item(&key, "Default", "mopschond", true), "TeamSpeak 6").unwrap();
		assert_eq!(found.uid, expected);
		assert_eq!(found.nickname, "mopschond");
		assert!(found.is_default);

		assert!(from_text("hallo").is_err());
	}
}
