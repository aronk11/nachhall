//! Microphone capture, voice processing and playback.
//!
//! Everything on the wire is 48 kHz Opus in 20 ms frames. Devices rarely
//! offer exactly that, so capture and playback open the device in its native
//! format and convert at the edge.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};

use cpal::traits::{DeviceTrait, HostTrait};
use serde::{Deserialize, Serialize};

pub mod capture;
pub mod playback;
pub mod resample;
pub mod voice;

/// Sample rate of everything between the device edge and the network.
pub const SAMPLE_RATE: u32 = 48_000;
/// Samples in one 20 ms mono frame.
pub const FRAME_SIZE: usize = 960;

#[derive(Debug, thiserror::Error)]
pub enum AudioError {
	#[error("no {0} device available")]
	NoDevice(&'static str),
	#[error("{0} device '{1}' not found")]
	DeviceNotFound(&'static str, String),
	#[error("unsupported sample format {0:?}")]
	UnsupportedFormat(cpal::SampleFormat),
	#[error("audio backend: {0}")]
	Backend(#[from] cpal::Error),
	#[error("opus: {0}")]
	Opus(#[from] audiopus::Error),
}

/// Whether a stream error means the stream is dead. cpal also reports glitches
/// (buffer under-/overruns), a followed default-device switch and a refused
/// real-time priority this way; the stream keeps running after those.
pub(crate) fn is_fatal(error: &cpal::Error) -> bool {
	use cpal::ErrorKind::*;
	!matches!(error.kind(), Xrun | DeviceChanged | RealtimeDenied)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransmitMode {
	PushToTalk = 0,
	VoiceActivity = 1,
	Continuous = 2,
}

/// Settings that the audio callbacks read on every frame.
///
/// They are plain atomics so that the UI can change them without ever making
/// a realtime audio thread wait for a lock.
#[derive(Debug)]
pub struct AudioSettings {
	mode: AtomicU8,
	ptt_down: AtomicBool,
	mic_muted: AtomicBool,
	sound_muted: AtomicBool,
	denoise: AtomicBool,
	loopback: AtomicBool,
	vad_threshold: AtomicU32,
	input_gain: AtomicU32,
	master_volume: AtomicU32,
}

impl Default for AudioSettings {
	fn default() -> Self {
		Self {
			mode: AtomicU8::new(TransmitMode::VoiceActivity as u8),
			ptt_down: AtomicBool::new(false),
			mic_muted: AtomicBool::new(false),
			sound_muted: AtomicBool::new(false),
			denoise: AtomicBool::new(true),
			loopback: AtomicBool::new(false),
			vad_threshold: AtomicU32::new(0.04_f32.to_bits()),
			input_gain: AtomicU32::new(1.0_f32.to_bits()),
			master_volume: AtomicU32::new(1.0_f32.to_bits()),
		}
	}
}

fn load_f32(a: &AtomicU32) -> f32 { f32::from_bits(a.load(Ordering::Relaxed)) }
fn store_f32(a: &AtomicU32, v: f32, min: f32, max: f32) {
	// NaN would poison every sample that passes through, so fall back to the minimum.
	let v = if v.is_nan() { min } else { v.clamp(min, max) };
	a.store(v.to_bits(), Ordering::Relaxed);
}

impl AudioSettings {
	pub fn mode(&self) -> TransmitMode {
		match self.mode.load(Ordering::Relaxed) {
			0 => TransmitMode::PushToTalk,
			2 => TransmitMode::Continuous,
			_ => TransmitMode::VoiceActivity,
		}
	}
	pub fn set_mode(&self, mode: TransmitMode) { self.mode.store(mode as u8, Ordering::Relaxed); }

	pub fn ptt_down(&self) -> bool { self.ptt_down.load(Ordering::Relaxed) }
	pub fn set_ptt_down(&self, down: bool) { self.ptt_down.store(down, Ordering::Relaxed); }

	pub fn mic_muted(&self) -> bool { self.mic_muted.load(Ordering::Relaxed) }
	pub fn set_mic_muted(&self, muted: bool) { self.mic_muted.store(muted, Ordering::Relaxed); }

	pub fn sound_muted(&self) -> bool { self.sound_muted.load(Ordering::Relaxed) }
	pub fn set_sound_muted(&self, muted: bool) { self.sound_muted.store(muted, Ordering::Relaxed); }

	pub fn denoise(&self) -> bool { self.denoise.load(Ordering::Relaxed) }
	pub fn set_denoise(&self, on: bool) { self.denoise.store(on, Ordering::Relaxed); }

	/// "Hear yourself": what the microphone sends is also played back locally.
	pub fn loopback(&self) -> bool { self.loopback.load(Ordering::Relaxed) }
	pub fn set_loopback(&self, on: bool) { self.loopback.store(on, Ordering::Relaxed); }

	/// Peak level (0..1) above which voice activation opens the microphone.
	pub fn vad_threshold(&self) -> f32 { load_f32(&self.vad_threshold) }
	pub fn set_vad_threshold(&self, v: f32) { store_f32(&self.vad_threshold, v, 0.0, 1.0); }

	pub fn input_gain(&self) -> f32 { load_f32(&self.input_gain) }
	pub fn set_input_gain(&self, v: f32) { store_f32(&self.input_gain, v, 0.0, 4.0); }

	pub fn master_volume(&self) -> f32 { load_f32(&self.master_volume) }
	pub fn set_master_volume(&self, v: f32) { store_f32(&self.master_volume, v, 0.0, 2.0); }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
	/// Stable identifier to pass back when selecting the device.
	pub id: String,
	pub name: String,
	pub is_default: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct DeviceList {
	pub inputs: Vec<DeviceInfo>,
	pub outputs: Vec<DeviceInfo>,
}

/// Lists the audio devices of the default host.
pub fn list_devices() -> DeviceList {
	let host = cpal::default_host();
	let describe = |d: &cpal::Device, default: &Option<String>| {
		let id = d.id().ok()?.to_string();
		let name = d.description().map(|x| x.name().to_string()).unwrap_or_else(|_| id.clone());
		Some(DeviceInfo { is_default: default.as_deref() == Some(&id), id, name })
	};
	let default_in = host.default_input_device().and_then(|d| d.id().ok()).map(|i| i.to_string());
	let default_out = host.default_output_device().and_then(|d| d.id().ok()).map(|i| i.to_string());
	DeviceList {
		inputs: host
			.input_devices()
			.map(|it| it.filter_map(|d| describe(&d, &default_in)).collect())
			.unwrap_or_default(),
		outputs: host
			.output_devices()
			.map(|it| it.filter_map(|d| describe(&d, &default_out)).collect())
			.unwrap_or_default(),
	}
}

/// Resolves a device id from [`list_devices`]; `None` selects the system default.
pub(crate) fn find_device(id: Option<&str>, input: bool) -> Result<cpal::Device, AudioError> {
	let host = cpal::default_host();
	let kind = if input { "input" } else { "output" };
	match id {
		None => if input { host.default_input_device() } else { host.default_output_device() }
			.ok_or(AudioError::NoDevice(kind)),
		Some(id) => {
			let parsed: cpal::DeviceId =
				id.parse().map_err(|_| AudioError::DeviceNotFound(kind, id.to_string()))?;
			host.device_by_id(&parsed).ok_or_else(|| AudioError::DeviceNotFound(kind, id.to_string()))
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn glitches_do_not_kill_a_stream() {
		assert!(!is_fatal(&cpal::ErrorKind::Xrun.into()));
		assert!(!is_fatal(&cpal::ErrorKind::DeviceChanged.into()));
		assert!(is_fatal(&cpal::ErrorKind::DeviceNotAvailable.into()));
		assert!(is_fatal(&cpal::ErrorKind::StreamInvalidated.into()));
	}

	#[test]
	fn settings_clamp_and_reject_nan() {
		let s = AudioSettings::default();
		s.set_input_gain(99.0);
		assert_eq!(s.input_gain(), 4.0);
		s.set_master_volume(-1.0);
		assert_eq!(s.master_volume(), 0.0);
		s.set_vad_threshold(f32::NAN);
		assert_eq!(s.vad_threshold(), 0.0);
		s.set_mode(TransmitMode::Continuous);
		assert_eq!(s.mode(), TransmitMode::Continuous);
	}
}
