//! The in-game overlay: a small window above everything else that shows who
//! is in the channel and who is talking.
//!
//! It is an ordinary top-most window, nothing is injected into the game, so
//! anti-cheat software has nothing to object to. The price: it shows over games
//! that run borderless or windowed, not over exclusive fullscreen.
//!
//! The window never takes the focus and lets every click through, so it cannot
//! pull anyone out of a game. That is also why it is shown and hidden with the
//! system's own calls here instead of the toolkit's, which would activate it.

use tauri::AppHandle;

/// Whether this system gets an overlay at all.
pub const SUPPORTED: bool = cfg!(windows);

/// The window in logical pixels at scale 1. The page arranges itself inside;
/// whatever it leaves empty is transparent and lets clicks through.
#[cfg_attr(not(windows), allow(dead_code))]
const SIZE: (f64, f64) = (340.0, 640.0);

/// Distance to the edge of the screen, in logical pixels.
#[cfg_attr(not(windows), allow(dead_code))]
const MARGIN: f64 = 18.0;

/// The top-left corner for a window of `size` on a monitor given as
/// `(x, y, width, height)`. The anchor names the row (`t`, `m`, `b`) and the
/// column (`l`, `c`, `r`), e.g. `tr` for the top right corner.
#[cfg_attr(not(windows), allow(dead_code))]
fn origin(anchor: &str, monitor: (i32, i32, i32, i32), size: (i32, i32), margin: i32) -> (i32, i32) {
	let (mx, my, mw, mh) = monitor;
	let (w, h) = size;
	let mut letters = anchor.chars();
	let row = letters.next().unwrap_or('t');
	let column = letters.next().unwrap_or('l');
	let x = match column {
		'r' => mx + mw - w - margin,
		'c' => mx + (mw - w) / 2,
		_ => mx + margin,
	};
	let y = match row {
		'b' => my + mh - h - margin,
		'm' => my + (mh - h) / 2,
		_ => my + margin,
	};
	(x, y)
}

/// Whether a window `(left, top, right, bottom)` fills the whole monitor it is
/// on, the way a game does in fullscreen or borderless mode. A maximized
/// window does not: it leaves the taskbar free.
#[cfg_attr(not(windows), allow(dead_code))]
fn covers(window: (i32, i32, i32, i32), monitor: (i32, i32, i32, i32)) -> bool {
	window.0 <= monitor.0 && window.1 <= monitor.1 && window.2 >= monitor.2 && window.3 >= monitor.3
}

/// Brings the overlay window in line with what the interface wants.
///
/// `wanted` decides whether the window exists at all (it costs a renderer
/// process, so it only lives while there is something to show), `visible`
/// whether it is on screen right now.
#[cfg(windows)]
pub fn sync(
	app: &AppHandle, browser_args: &str, wanted: bool, visible: bool, anchor: &str, scale: f64,
) -> Result<(), String> {
	win::sync(app, browser_args, wanted, visible, anchor, scale)
}

#[cfg(not(windows))]
pub fn sync(
	_app: &AppHandle, _browser_args: &str, _wanted: bool, _visible: bool, _anchor: &str, _scale: f64,
) -> Result<(), String> {
	Ok(())
}

#[cfg(windows)]
mod win {
	use std::sync::Once;
	use std::time::Duration;

	use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
	use windows_sys::Win32::Foundation::{HWND, RECT};
	use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
	use windows_sys::Win32::UI::WindowsAndMessaging::{
		GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
		SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
		SW_HIDE, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
	};

	use super::{covers, origin, MARGIN, SIZE};

	pub const LABEL: &str = "overlay";

	/// Whether the program in front fills its screen: a game, a film, a
	/// presentation. The desktop itself and Nachhall's own windows do not count.
	fn fullscreen_in_front() -> bool {
		// SAFETY: all calls only read; the buffers are local and their sizes passed along.
		unsafe {
			let hwnd = GetForegroundWindow();
			if hwnd.is_null() {
				return false;
			}
			let mut process = 0u32;
			GetWindowThreadProcessId(hwnd, &mut process);
			if process == std::process::id() {
				return false;
			}
			let mut class = [0u16; 64];
			let len = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
			let class = String::from_utf16_lossy(&class[..len]);
			if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd") {
				return false;
			}
			let mut rect: RECT = std::mem::zeroed();
			let mut info: MONITORINFO = std::mem::zeroed();
			info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
			if GetWindowRect(hwnd, &mut rect) == 0
				|| GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) == 0
			{
				return false;
			}
			let m = info.rcMonitor;
			covers((rect.left, rect.top, rect.right, rect.bottom), (m.left, m.top, m.right, m.bottom))
		}
	}

	/// Tells the interface (event `fullscreen`) whenever a fullscreen program
	/// comes to the front or leaves it. Looking twice a second is plenty for
	/// that and costs nothing; it starts with the first overlay and then stays.
	fn watch_foreground(app: &AppHandle) {
		static STARTED: Once = Once::new();
		STARTED.call_once(|| {
			let app = app.clone();
			let _ = std::thread::Builder::new().name("overlay-watch".into()).spawn(move || {
				let mut last = None;
				loop {
					let now = fullscreen_in_front();
					if last != Some(now) {
						last = Some(now);
						let _ = app.emit_to("main", "fullscreen", now);
					}
					std::thread::sleep(Duration::from_millis(500));
				}
			});
		});
	}

	fn create(app: &AppHandle, browser_args: &str) -> tauri::Result<WebviewWindow> {
		let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("overlay.html".into()))
			.title("Nachhall Overlay")
			.inner_size(SIZE.0, SIZE.1)
			.transparent(true)
			.decorations(false)
			.shadow(false)
			.resizable(false)
			.always_on_top(true)
			.skip_taskbar(true)
			// Hidden and without focus from the first moment on, and never able to take it.
			.focusable(false)
			.focused(false)
			.visible(false)
			// All windows of one app share a browser process and must agree on these.
			.additional_browser_args(browser_args)
			.build()?;
		let _ = window.set_ignore_cursor_events(true);
		Ok(window)
	}

	pub fn sync(
		app: &AppHandle, browser_args: &str, wanted: bool, visible: bool, anchor: &str, scale: f64,
	) -> Result<(), String> {
		let existing = app.get_webview_window(LABEL);
		if !wanted {
			if let Some(window) = existing {
				window.destroy().map_err(|e| e.to_string())?;
			}
			return Ok(());
		}
		watch_foreground(app);
		let window = match existing {
			Some(window) => window,
			None => create(app, browser_args).map_err(|e| e.to_string())?,
		};
		// A raw window handle may not cross threads as a pointer; as a number it may.
		let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;

		let place = if visible {
			let monitor = window
				.primary_monitor()
				.map_err(|e| e.to_string())?
				.ok_or_else(|| "Kein Bildschirm gefunden.".to_string())?;
			let dpi = monitor.scale_factor();
			let (area, at) = (monitor.size(), monitor.position());
			let (mw, mh) = (area.width as i32, area.height as i32);
			let margin = (MARGIN * dpi).round() as i32;
			let factor = dpi * scale.clamp(0.5, 2.0);
			let size = (
				((SIZE.0 * factor).round() as i32).min(mw - 2 * margin),
				((SIZE.1 * factor).round() as i32).min(mh - 2 * margin),
			);
			Some((origin(anchor, (at.x, at.y, mw, mh), size, margin), size))
		} else {
			None
		};

		// On the thread that owns the window, and after anything queued for it
		// before (the click-through setting above), so nothing overwrites this.
		app.run_on_main_thread(move || {
			let hwnd = hwnd as HWND;
			// SAFETY: the handle belongs to our own window; if that is gone by now,
			// these calls fail without doing anything.
			unsafe {
				let Some(((x, y), (w, h))) = place else {
					ShowWindow(hwnd, SW_HIDE);
					return;
				};
				// Never activated, never in the taskbar or Alt+Tab, clicks fall through.
				let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
				let wanted = style
					| (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED) as isize;
				if wanted != style {
					SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted);
				}
				SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
			}
		})
		.map_err(|e| e.to_string())
	}
}

#[cfg(test)]
mod tests {
	use super::{covers, origin};

	#[test]
	fn only_fullscreen_covers_the_monitor() {
		let monitor = (0, 0, 2560, 1440);
		// Borderless or exclusive fullscreen.
		assert!(covers((0, 0, 2560, 1440), monitor));
		// Maximized: the frame sticks out, but the taskbar stays free.
		assert!(!covers((-8, -8, 2568, 1400), monitor));
		// An ordinary window.
		assert!(!covers((200, 100, 1600, 900), monitor));
		// On a second monitor to the right.
		assert!(covers((2560, 0, 4480, 1080), (2560, 0, 4480, 1080)));
	}

	#[test]
	fn anchors_land_in_their_corner() {
		// A second monitor to the left of the main one, 1920 × 1080.
		let monitor = (-1920, 0, 1920, 1080);
		let size = (340, 640);
		assert_eq!(origin("tl", monitor, size, 18), (-1902, 18));
		assert_eq!(origin("tr", monitor, size, 18), (-358, 18));
		assert_eq!(origin("bl", monitor, size, 18), (-1902, 422));
		assert_eq!(origin("br", monitor, size, 18), (-358, 422));
		assert_eq!(origin("tc", monitor, size, 18), (-1130, 18));
		assert_eq!(origin("ml", monitor, size, 18), (-1902, 220));
		assert_eq!(origin("mr", monitor, size, 18), (-358, 220));
		assert_eq!(origin("bc", monitor, size, 18), (-1130, 422));
		// Anything unknown falls back to the top left.
		assert_eq!(origin("", monitor, size, 18), (-1902, 18));
		assert_eq!(origin("xy", monitor, size, 18), (-1902, 18));
	}
}
