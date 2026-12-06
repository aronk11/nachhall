//! The icon in the notification area next to the clock.
//!
//! It keeps Nachhall within reach while its window is closed: a click brings
//! the window back, the menu mutes and quits. The icon carries a red dot while
//! the microphone or the sound is off, so that is visible at a glance.

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

/// What a click in the menu asks for; the application carries it out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wish {
	Open,
	ToggleMic,
	ToggleSound,
	Quit,
}

pub struct Tray {
	icon: TrayIcon<Wry>,
	mic: CheckMenuItem<Wry>,
	sound: CheckMenuItem<Wry>,
	/// The app icon as RGBA with its width and height, the base for the dot.
	base: Option<(Vec<u8>, u32, u32)>,
}

/// Brings the main window back, wherever it was: hidden, minimized or behind others.
pub fn show_main(app: &AppHandle) {
	if let Some(window) = app.get_webview_window("main") {
		let _ = window.unminimize();
		let _ = window.show();
		let _ = window.set_focus();
	}
}

/// Paints a red dot with a dark rim into the lower right corner of an RGBA image.
fn with_dot(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
	let mut out = rgba.to_vec();
	let size = width.min(height) as f32;
	let radius = size * 0.26;
	let (cx, cy) = (width as f32 - radius - size * 0.03, height as f32 - radius - size * 0.03);
	let rim = (size * 0.07).max(1.0);
	for y in 0..height {
		for x in 0..width {
			let distance = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
			let colour = if distance <= radius {
				[229, 72, 77, 255]
			} else if distance <= radius + rim {
				[24, 26, 30, 255]
			} else {
				continue;
			};
			let at = ((y * width + x) * 4) as usize;
			if let Some(pixel) = out.get_mut(at..at + 4) {
				pixel.copy_from_slice(&colour);
			}
		}
	}
	out
}

impl Tray {
	/// Creates the icon. `on_wish` runs on the main thread.
	pub fn create(app: &AppHandle, on_wish: impl Fn(&AppHandle, Wish) + Send + Sync + 'static) -> tauri::Result<Self> {
		let open = MenuItem::with_id(app, "open", "Nachhall öffnen", true, None::<&str>)?;
		let mic = CheckMenuItem::with_id(app, "mic", "Mikrofon stumm", true, false, None::<&str>)?;
		let sound = CheckMenuItem::with_id(app, "sound", "Ton aus", true, false, None::<&str>)?;
		let quit = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;
		let line = PredefinedMenuItem::separator(app)?;
		let line2 = PredefinedMenuItem::separator(app)?;
		let menu = Menu::with_items(app, &[&open, &line, &mic, &sound, &line2, &quit])?;

		let image = app.default_window_icon().cloned();
		let base = image.as_ref().map(|i| (i.rgba().to_vec(), i.width(), i.height()));
		let on_wish = std::sync::Arc::new(on_wish);
		let from_menu = on_wish.clone();
		let mut builder = TrayIconBuilder::with_id("main")
			.tooltip("Nachhall")
			.menu(&menu)
			.show_menu_on_left_click(false)
			.on_menu_event(move |app, event| {
				let wish = match event.id.as_ref() {
					"open" => Wish::Open,
					"mic" => Wish::ToggleMic,
					"sound" => Wish::ToggleSound,
					"quit" => Wish::Quit,
					_ => return,
				};
				from_menu(app, wish);
			})
			.on_tray_icon_event(move |tray, event| {
				if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
					on_wish(tray.app_handle(), Wish::Open);
				}
			});
		if let Some(image) = image {
			builder = builder.icon(image);
		}
		Ok(Self { icon: builder.build(app)?, mic, sound, base })
	}

	/// Shows the mute state in the menu and on the icon.
	pub fn set_muted(&self, mic: bool, sound: bool) {
		let _ = self.mic.set_checked(mic);
		let _ = self.sound.set_checked(sound);
		if let Some((rgba, width, height)) = &self.base {
			let image = if mic || sound {
				Image::new_owned(with_dot(rgba, *width, *height), *width, *height)
			} else {
				Image::new_owned(rgba.clone(), *width, *height)
			};
			let _ = self.icon.set_icon(Some(image));
		}
	}

	/// The text shown when the pointer rests on the icon.
	pub fn set_status(&self, text: &str) {
		let _ = self.icon.set_tooltip(Some(text));
	}
}

#[cfg(test)]
mod tests {
	use super::with_dot;

	#[test]
	fn the_dot_sits_in_the_lower_right_corner() {
		let (w, h) = (32u32, 32u32);
		let clear = vec![0u8; (w * h * 4) as usize];
		let out = with_dot(&clear, w, h);
		let pixel = |x: u32, y: u32| &out[((y * w + x) * 4) as usize..][..4];
		// Red in the middle of the dot, untouched at the opposite corner.
		assert_eq!(pixel(23, 23), [229, 72, 77, 255]);
		assert_eq!(pixel(2, 2), [0, 0, 0, 0]);
		assert_eq!(out.len(), clear.len());
	}
}
