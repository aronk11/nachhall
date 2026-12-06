//! Global hotkeys: push-to-talk, mute toggles, away and the overlay.
//!
//! On Windows a low-level keyboard and mouse hook watches all input without
//! swallowing it. The key keeps working in the game, mouse side buttons can be
//! used, and holding Shift or Ctrl (sprinting, crouching) while pressing
//! push-to-talk does not break it. Elsewhere the global-shortcut plugin is used,
//! which only knows keyboard keys and reserves them while registered.
//!
//! Bindings are strings like `F13`, `Mouse4`, `AltRight` or `Ctrl+Shift+KeyM`:
//! optional modifiers, then a `KeyboardEvent.code` or `Mouse3`..`Mouse5`.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
	PushToTalk,
	ToggleMic,
	ToggleSound,
	ToggleAway,
	ToggleOverlay,
}

const CTRL: u8 = 1;
const SHIFT: u8 = 2;
const ALT: u8 = 4;
const META: u8 = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Binding {
	mods: u8,
	key: String,
}

/// The modifier a key stands for, if it is one.
fn modifier_of(key: &str) -> Option<u8> {
	match key {
		"ControlLeft" | "ControlRight" => Some(CTRL),
		"ShiftLeft" | "ShiftRight" => Some(SHIFT),
		"AltLeft" | "AltRight" => Some(ALT),
		"MetaLeft" | "MetaRight" => Some(META),
		_ => None,
	}
}

impl Binding {
	pub fn parse(text: &str) -> Option<Self> {
		let mut parts: Vec<&str> = text.split('+').map(str::trim).filter(|p| !p.is_empty()).collect();
		let key = parts.pop()?.to_string();
		let mut mods = 0;
		for part in parts {
			mods |= match part {
				"Ctrl" => CTRL,
				"Shift" => SHIFT,
				"Alt" => ALT,
				"Meta" => META,
				_ => return None,
			};
		}
		Some(Self { mods, key })
	}

	pub fn format(mods: u8, key: &str) -> String {
		let mut out = String::new();
		for (bit, name) in [(CTRL, "Ctrl"), (SHIFT, "Shift"), (ALT, "Alt"), (META, "Meta")] {
			if mods & bit != 0 {
				out.push_str(name);
				out.push('+');
			}
		}
		out.push_str(key);
		out
	}

	#[cfg_attr(windows, allow(dead_code))]
	fn is_mouse(&self) -> bool { self.key.starts_with("Mouse") }
}

/// What a capture ended with.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "result", content = "binding", rename_all = "camelCase")]
pub enum Captured {
	Bound(String),
	/// Backspace or Delete: remove the binding.
	Cleared,
	/// Escape, or another recording took over.
	Cancelled,
	/// Nothing was pressed in time.
	#[cfg_attr(not(windows), allow(dead_code))]
	TimedOut,
}

/// Picks the binding for `key` given the modifiers held. Extra modifiers are
/// fine (Shift while sprinting); the most specific binding wins.
fn resolve(bindings: &[(Action, Binding)], key: &str, held: u8) -> Option<Action> {
	bindings
		.iter()
		.filter(|(_, b)| b.key == key && b.mods & held == b.mods)
		.max_by_key(|(_, b)| b.mods.count_ones())
		.map(|(a, _)| *a)
}

#[cfg(windows)]
pub use win::Hotkeys;

#[cfg(windows)]
mod win {
	use std::collections::HashMap;
	use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
	use std::sync::mpsc::{self, Receiver, Sender};
	use std::sync::{Arc, Mutex, OnceLock, RwLock};
	use std::time::{Duration, Instant};

	use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
	use windows_sys::Win32::Foundation::HMODULE;
	use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
	use windows_sys::Win32::System::Threading::{
		GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
	};
	use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
	use windows_sys::Win32::UI::WindowsAndMessaging::{
		CallNextHookEx, DispatchMessageW, GetMessageW, PostThreadMessageW, SetTimer, SetWindowsHookExW,
		TranslateMessage, UnhookWindowsHookEx, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSG,
		MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_APP, WM_KEYDOWN, WM_KEYUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
		WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER, WM_XBUTTONDOWN, WM_XBUTTONUP,
	};

	use super::{modifier_of, resolve, Action, Binding, Captured};

	enum Raw {
		Key { vk: u32, scan: u32, extended: bool, down: bool },
		Mouse { button: u8, down: bool },
	}

	static RAW: OnceLock<Sender<Raw>> = OnceLock::new();

	/// The thread that owns the hooks, so it can be asked to set them again.
	static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);

	/// Thread message: set the hooks again now.
	const RENEW: u32 = WM_APP + 1;

	/// Windows drops a low-level hook without a word once its thread answered too
	/// slowly, and a system that stalls while a game loads is enough for that.
	/// Nothing reports it, so the hooks are simply set again every so often.
	const RENEW_EVERY_MS: u32 = 20_000;

	/// Installs both hooks. Must run on the thread that pumps their messages.
	unsafe fn set_hooks(module: HMODULE) -> (HHOOK, HHOOK) {
		unsafe {
			(
				SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), module, 0),
				SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0),
			)
		}
	}

	unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
		if code == HC_ACTION as i32 {
			// SAFETY: for WH_KEYBOARD_LL with HC_ACTION, lparam points to a KBDLLHOOKSTRUCT.
			let k = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
			let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
			let up = matches!(wparam as u32, WM_KEYUP | WM_SYSKEYUP);
			if down || up {
				if let Some(tx) = RAW.get() {
					let _ = tx.send(Raw::Key {
						vk: k.vkCode,
						scan: k.scanCode,
						extended: k.flags & LLKHF_EXTENDED != 0,
						down,
					});
				}
			}
		}
		// Never swallow anything: the key still reaches the game.
		unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
	}

	unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
		if code == HC_ACTION as i32 {
			let msg = wparam as u32;
			let event = match msg {
				WM_MBUTTONDOWN | WM_MBUTTONUP => Some((3, msg == WM_MBUTTONDOWN)),
				WM_XBUTTONDOWN | WM_XBUTTONUP => {
					// SAFETY: for WH_MOUSE_LL with HC_ACTION, lparam points to an MSLLHOOKSTRUCT.
					let m = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
					let button = if (m.mouseData >> 16) & 0xFFFF == 2 { 5 } else { 4 };
					Some((button, msg == WM_XBUTTONDOWN))
				}
				_ => None,
			};
			if let (Some((button, down)), Some(tx)) = (event, RAW.get()) {
				let _ = tx.send(Raw::Mouse { button, down });
			}
		}
		unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
	}

	/// `KeyboardEvent.code` for a key, so bindings match what the UI shows.
	/// Mostly by scan code (the physical key, independent of the layout).
	fn key_name(vk: u32, scan: u32, extended: bool) -> Option<String> {
		let by_vk = match vk {
			// Alt Gr on many layouts sends a fake left Ctrl (scan 0x21D) before the
			// right Alt; ignoring it keeps Alt Gr a single, clean key.
			0xA2 if scan & 0x200 != 0 => return None,
			0x70..=0x87 => return Some(format!("F{}", vk - 0x6F)),
			0x13 => "Pause",
			0x90 => "NumLock",
			0x2C => "PrintScreen",
			0xA0 => "ShiftLeft",
			0xA1 => "ShiftRight",
			0xA2 => "ControlLeft",
			0xA3 => "ControlRight",
			0xA4 => "AltLeft",
			0xA5 => "AltRight",
			0x5B => "MetaLeft",
			0x5C => "MetaRight",
			_ => "",
		};
		if !by_vk.is_empty() {
			return Some(by_vk.into());
		}
		const ROW1: &str = "QWERTYUIOP";
		const ROW2: &str = "ASDFGHJKL";
		const ROW3: &str = "ZXCVBNM";
		let name = match (scan, extended) {
			(0x01, _) => "Escape",
			(0x02..=0x0A, false) => return Some(format!("Digit{}", scan - 1)),
			(0x0B, false) => "Digit0",
			(0x0C, false) => "Minus",
			(0x0D, false) => "Equal",
			(0x0E, _) => "Backspace",
			(0x0F, _) => "Tab",
			(0x10..=0x19, false) => return Some(format!("Key{}", &ROW1[(scan - 0x10) as usize..][..1])),
			(0x1A, false) => "BracketLeft",
			(0x1B, false) => "BracketRight",
			(0x1C, false) => "Enter",
			(0x1C, true) => "NumpadEnter",
			(0x1E..=0x26, false) => return Some(format!("Key{}", &ROW2[(scan - 0x1E) as usize..][..1])),
			(0x27, false) => "Semicolon",
			(0x28, false) => "Quote",
			(0x29, false) => "Backquote",
			(0x2B, false) => "Backslash",
			(0x2C..=0x32, false) => return Some(format!("Key{}", &ROW3[(scan - 0x2C) as usize..][..1])),
			(0x33, false) => "Comma",
			(0x34, false) => "Period",
			(0x35, false) => "Slash",
			(0x35, true) => "NumpadDivide",
			(0x37, false) => "NumpadMultiply",
			(0x39, _) => "Space",
			(0x3A, _) => "CapsLock",
			(0x46, _) => "ScrollLock",
			(0x47, false) => "Numpad7",
			(0x47, true) => "Home",
			(0x48, false) => "Numpad8",
			(0x48, true) => "ArrowUp",
			(0x49, false) => "Numpad9",
			(0x49, true) => "PageUp",
			(0x4A, _) => "NumpadSubtract",
			(0x4B, false) => "Numpad4",
			(0x4B, true) => "ArrowLeft",
			(0x4C, _) => "Numpad5",
			(0x4D, false) => "Numpad6",
			(0x4D, true) => "ArrowRight",
			(0x4E, _) => "NumpadAdd",
			(0x4F, false) => "Numpad1",
			(0x4F, true) => "End",
			(0x50, false) => "Numpad2",
			(0x50, true) => "ArrowDown",
			(0x51, false) => "Numpad3",
			(0x51, true) => "PageDown",
			(0x52, false) => "Numpad0",
			(0x52, true) => "Insert",
			(0x53, false) => "NumpadDecimal",
			(0x53, true) => "Delete",
			(0x56, _) => "IntlBackslash",
			(0x5D, true) => "ContextMenu",
			_ => return (vk != 0).then(|| format!("VK{vk}")),
		};
		Some(name.into())
	}

	/// A key that went down and has not come up yet, as far as the hook saw.
	struct Held {
		vk: u32,
		seen: Instant,
	}

	/// A key that is held repeats faster than this; an older entry means its
	/// release was never seen (lock screen, an elevated window) and it is stale.
	const REPEAT_WINDOW: Duration = Duration::from_millis(1500);

	fn is_down(vk: u32) -> bool {
		// SAFETY: plain query of the keyboard state, no pointers involved.
		unsafe { GetAsyncKeyState(vk as i32) < 0 }
	}

	struct Capture {
		/// Tells requests apart, so one that ends late cannot clear a newer one.
		id: u64,
		reply: Sender<Captured>,
		/// A modifier pressed on its own; it becomes the binding if released without another key.
		lone_modifier: Option<String>,
	}

	struct Worker<F> {
		bindings: Arc<RwLock<Vec<(Action, Binding)>>>,
		capture: Arc<Mutex<Option<Capture>>>,
		held: HashMap<String, Held>,
		/// Which key started which action, so the release ends exactly that one.
		active: HashMap<String, Action>,
		on_action: F,
	}

	impl<F: Fn(Action, bool)> Worker<F> {
		fn mods(&mut self, except: &str) -> u8 {
			// A modifier whose release was missed must not stick to every later key.
			self.held.retain(|name, h| name == except || modifier_of(name).is_none() || is_down(h.vk));
			self.held.keys().filter(|k| k.as_str() != except).filter_map(|k| modifier_of(k)).fold(0, |a, m| a | m)
		}

		fn run(mut self, rx: Receiver<Raw>) {
			while let Ok(raw) = rx.recv() {
				let (name, vk, down) = match raw {
					Raw::Key { vk, scan, extended, down } => match key_name(vk, scan, extended) {
						Some(n) => (n, vk, down),
						None => continue,
					},
					// VK_MBUTTON, VK_XBUTTON1 and VK_XBUTTON2 are 4, 5 and 6.
					Raw::Mouse { button, down } => (format!("Mouse{button}"), u32::from(button) + 1, down),
				};
				if down {
					self.on_down(name, vk);
				} else {
					self.on_up(name);
				}
			}
		}

		fn on_down(&mut self, name: String, vk: u32) {
			let now = Instant::now();
			let repeat = match self.held.insert(name.clone(), Held { vk, seen: now }) {
				// Mouse buttons never repeat, so a second press is always a new one.
				Some(old) => !name.starts_with("Mouse") && now.duration_since(old.seen) < REPEAT_WINDOW,
				None => false,
			};
			let mods = self.mods(&name);
			{
				let mut capture = self.capture.lock().unwrap_or_else(|e| e.into_inner());
				if let Some(c) = capture.as_mut() {
					if repeat {
						return;
					}
					if modifier_of(&name).is_some() {
						c.lone_modifier.get_or_insert(name);
						return;
					}
					let result = match (name.as_str(), mods) {
						("Escape", 0) => Captured::Cancelled,
						("Backspace" | "Delete", 0) => Captured::Cleared,
						_ => Captured::Bound(Binding::format(mods, &name)),
					};
					let c = capture.take().expect("checked above");
					let _ = c.reply.send(result);
					return;
				}
			}
			if repeat {
				return;
			}
			let action = {
				let bindings = self.bindings.read().unwrap_or_else(|e| e.into_inner());
				resolve(&bindings, &name, mods)
			};
			if let Some(action) = action {
				self.active.insert(name, action);
				(self.on_action)(action, true);
			}
		}

		fn on_up(&mut self, name: String) {
			self.held.remove(&name);
			{
				let mut capture = self.capture.lock().unwrap_or_else(|e| e.into_inner());
				if capture.as_ref().is_some_and(|c| c.lone_modifier.as_deref() == Some(name.as_str())) {
					let c = capture.take().expect("checked above");
					let _ = c.reply.send(Captured::Bound(name.clone()));
				}
			}
			if let Some(action) = self.active.remove(&name) {
				(self.on_action)(action, false);
			}
		}
	}

	pub struct Hotkeys {
		bindings: Arc<RwLock<Vec<(Action, Binding)>>>,
		capture: Arc<Mutex<Option<Capture>>>,
	}

	impl Hotkeys {
		pub fn start<R: tauri::Runtime>(
			_app: &tauri::AppHandle<R>, on_action: impl Fn(Action, bool) + Send + 'static,
		) -> Self {
			let bindings = Arc::new(RwLock::new(Vec::new()));
			let capture = Arc::new(Mutex::new(None));
			let (tx, rx) = mpsc::channel();
			if RAW.set(tx).is_ok() {
				let worker = Worker {
					bindings: bindings.clone(),
					capture: capture.clone(),
					held: HashMap::new(),
					active: HashMap::new(),
					on_action,
				};
				let _ = std::thread::Builder::new().name("hotkeys".into()).spawn(move || worker.run(rx));
				let _ = std::thread::Builder::new().name("input-hook".into()).spawn(|| unsafe {
					let module = GetModuleHandleW(std::ptr::null());
					HOOK_THREAD.store(GetCurrentThreadId(), Ordering::Relaxed);
					// All input of the system waits for this thread to answer, so it goes
					// first. It only ever hands an event to the worker and returns.
					SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
					let mut hooks = set_hooks(module);
					if hooks.0.is_null() || hooks.1.is_null() {
						tracing::warn!("could not install input hooks; hotkeys only work while focused");
					}
					SetTimer(std::ptr::null_mut(), 0, RENEW_EVERY_MS, None);
					// The hooks are called on this thread, which therefore has to pump messages.
					let mut msg: MSG = std::mem::zeroed();
					while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
						if msg.hwnd.is_null() && matches!(msg.message, WM_TIMER | RENEW) {
							for hook in [hooks.0, hooks.1] {
								if !hook.is_null() {
									UnhookWindowsHookEx(hook);
								}
							}
							hooks = set_hooks(module);
							continue;
						}
						TranslateMessage(&msg);
						DispatchMessageW(&msg);
					}
				});
			}
			Self { bindings, capture }
		}

		pub fn set_bindings(&self, list: Vec<(Action, String)>) -> Vec<String> {
			let parsed = list.into_iter().filter_map(|(a, s)| Some((a, Binding::parse(&s)?))).collect();
			*self.bindings.write().unwrap_or_else(|e| e.into_inner()) = parsed;
			Vec::new()
		}

		pub fn supports_capture(&self) -> bool { true }

		/// Waits for the next key or mouse button, anywhere on the system.
		pub fn capture(&self, timeout: Duration) -> Captured {
			static NEXT: AtomicU64 = AtomicU64::new(1);
			let id = NEXT.fetch_add(1, Ordering::Relaxed);
			let (reply, rx) = mpsc::channel();
			// In case the hooks were dropped meanwhile: the key to record must arrive.
			let thread = HOOK_THREAD.load(Ordering::Relaxed);
			if thread != 0 {
				// SAFETY: posts a plain message without pointers to our own thread.
				unsafe { PostThreadMessageW(thread, RENEW, 0, 0) };
			}
			{
				let mut slot = self.capture.lock().unwrap_or_else(|e| e.into_inner());
				// A request that is still waiting gives way to the new one.
				if let Some(old) = slot.replace(Capture { id, reply, lone_modifier: None }) {
					let _ = old.reply.send(Captured::Cancelled);
				}
			}
			let result = rx.recv_timeout(timeout).unwrap_or(Captured::TimedOut);
			// Only our own request is cleared: a newer one may already be waiting,
			// and taking that away would leave it deaf until it times out.
			let mut slot = self.capture.lock().unwrap_or_else(|e| e.into_inner());
			if slot.as_ref().is_some_and(|c| c.id == id) {
				slot.take();
			}
			result
		}

		pub fn cancel_capture(&self) {
			if let Some(c) = self.capture.lock().unwrap_or_else(|e| e.into_inner()).take() {
				let _ = c.reply.send(Captured::Cancelled);
			}
		}
	}
}

#[cfg(not(windows))]
pub use other::Hotkeys;

/// Keyboard-only fallback through the global-shortcut plugin.
#[cfg(not(windows))]
mod other {
	use std::collections::HashMap;
	use std::sync::{Arc, Mutex};
	use std::time::Duration;

	use tauri::{AppHandle, Wry};
	use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

	use super::{Action, Binding, Captured};

	pub struct Hotkeys {
		app: AppHandle<Wry>,
		map: Arc<Mutex<HashMap<u32, Action>>>,
	}

	fn to_shortcut(b: &Binding) -> Option<Shortcut> {
		let mut text = String::new();
		for (bit, name) in [(super::CTRL, "Control"), (super::SHIFT, "Shift"), (super::ALT, "Alt"), (super::META, "Super")] {
			if b.mods & bit != 0 {
				text.push_str(name);
				text.push('+');
			}
		}
		text.push_str(&b.key);
		text.parse().ok()
	}

	impl Hotkeys {
		pub fn start(app: &AppHandle<Wry>, on_action: impl Fn(Action, bool) + Send + Sync + 'static) -> Self {
			let map: Arc<Mutex<HashMap<u32, Action>>> = Arc::default();
			let lookup = map.clone();
			let _ = app.plugin(
				tauri_plugin_global_shortcut::Builder::new()
					.with_handler(move |_app, shortcut, event| {
						let action = lookup.lock().unwrap_or_else(|e| e.into_inner()).get(&shortcut.id()).copied();
						if let Some(action) = action {
							on_action(action, event.state() == ShortcutState::Pressed);
						}
					})
					.build(),
			);
			Self { app: app.clone(), map }
		}

		/// Registers the bindings. Returns warnings for those that could not be.
		pub fn set_bindings(&self, list: Vec<(Action, String)>) -> Vec<String> {
			let shortcuts = self.app.global_shortcut();
			let _ = shortcuts.unregister_all();
			let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
			map.clear();
			let mut warnings = Vec::new();
			for (action, text) in list {
				let Some(binding) = Binding::parse(&text) else { continue };
				if binding.is_mouse() {
					warnings.push(format!("Maustasten gehen auf diesem System nicht als Hotkey ({text})."));
					continue;
				}
				match to_shortcut(&binding) {
					Some(s) if shortcuts.register(s).is_ok() => {
						map.insert(s.id(), action);
					}
					_ => warnings.push(format!("„{text}“ konnte nicht global belegt werden.")),
				}
			}
			warnings
		}

		pub fn supports_capture(&self) -> bool { false }

		pub fn capture(&self, _timeout: Duration) -> Captured { Captured::Cancelled }

		pub fn cancel_capture(&self) {}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn parse_and_format() {
		let b = Binding::parse("Ctrl+Shift+KeyM").unwrap();
		assert_eq!(b, Binding { mods: CTRL | SHIFT, key: "KeyM".into() });
		assert_eq!(Binding::format(b.mods, &b.key), "Ctrl+Shift+KeyM");
		assert_eq!(Binding::parse("Mouse4").unwrap(), Binding { mods: 0, key: "Mouse4".into() });
		assert!(Binding::parse("Hyper+KeyA").is_none());
		assert!(Binding::parse("").is_none());
	}

	#[test]
	fn extra_modifiers_still_match_and_specific_wins() {
		let bindings = vec![
			(Action::PushToTalk, Binding::parse("Mouse4").unwrap()),
			(Action::ToggleMic, Binding::parse("KeyM").unwrap()),
			(Action::ToggleSound, Binding::parse("Shift+KeyM").unwrap()),
		];
		// Sprinting with Shift held does not block push-to-talk.
		assert_eq!(resolve(&bindings, "Mouse4", SHIFT), Some(Action::PushToTalk));
		assert_eq!(resolve(&bindings, "KeyM", 0), Some(Action::ToggleMic));
		assert_eq!(resolve(&bindings, "KeyM", SHIFT), Some(Action::ToggleSound));
		assert_eq!(resolve(&bindings, "KeyM", CTRL), Some(Action::ToggleMic));
		assert_eq!(resolve(&bindings, "KeyN", 0), None);
	}
}
