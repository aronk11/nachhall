//! Playback: incoming Opus packets -> per-client jitter buffers -> mix -> device.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};
use tokio::sync::mpsc::UnboundedSender;
use tsclientlib::audio::AudioHandler;
use tsclientlib::ClientId;
use tsproto_packets::packets::{AudioData, CodecType, Direction, InAudioBuf, OutAudio, OutPacket};

use super::resample::Resampler;
use super::{find_device, AudioError, AudioSettings, SAMPLE_RATE};

/// The mixer always produces interleaved stereo.
const MIX_CHANNELS: usize = 2;
/// Frames rendered per step when the device does not run at 48 kHz (10 ms).
const RENDER_CHUNK: usize = 480;

/// The "client" our own voice is played back as while testing the microphone.
/// Servers hand out ids from the bottom, so this one never meets a real client.
pub const LOOPBACK: ClientId = ClientId(u16::MAX);

/// Turns a voice packet on its way to the server into the packet the server
/// would relay to everybody else, so it can go through the normal playback.
fn relayed(packet: &OutPacket, id: u16) -> Option<InAudioBuf> {
	// Client to server: packet id (2 bytes), codec (1 byte), Opus data.
	let data = packet.content().get(3..)?;
	let out = OutAudio::new(&AudioData::S2C { id, from: LOOPBACK.0, codec: CodecType::OpusVoice, data });
	InAudioBuf::try_new(Direction::S2C, out.into_vec()).ok()
}

#[derive(Debug)]
pub enum PlaybackMsg {
	/// A client's audio stream ran dry: it stopped talking.
	Stopped(ClientId),
	/// The device reported an error (usually: unplugged). The stream is dead.
	Failed(String),
}

/// The part of playback shared between the network side and the audio callback.
#[derive(Default)]
struct Mixer {
	handler: AudioHandler<ClientId>,
	/// Local per-client volume. Clients not listed play at 1.0.
	volumes: HashMap<ClientId, f32>,
}

impl Mixer {
	/// Mixes `out.len() / 2` frames of 48 kHz stereo into `out` and returns
	/// the clients that stopped talking.
	fn render(&mut self, out: &mut [f32], settings: &AudioSettings) -> Vec<ClientId> {
		out.fill(0.0);
		// Always drain the queues, even when muted, so talk indicators keep
		// working and no stale audio piles up for the moment we unmute.
		let stopped = self.handler.fill_buffer(out);
		let volume = if settings.sound_muted() { 0.0 } else { settings.master_volume() };
		for s in out.iter_mut() {
			*s = if s.is_finite() { (*s * volume).clamp(-1.0, 1.0) } else { 0.0 };
		}
		stopped
	}
}

/// Writes interleaved stereo into a device buffer with `channels` channels.
fn write_device<T: Sample + FromSample<f32>>(stereo: &[f32], channels: usize, out: &mut [T]) {
	for (frame, src) in out.chunks_mut(channels).zip(stereo.chunks_exact(MIX_CHANNELS)) {
		match frame {
			[mono] => *mono = T::from_sample((src[0] + src[1]) * 0.5),
			[left, right, rest @ ..] => {
				*left = T::from_sample(src[0]);
				*right = T::from_sample(src[1]);
				rest.fill(T::EQUILIBRIUM);
			}
			[] => {}
		}
	}
}

struct Output {
	mixer: Arc<Mutex<Mixer>>,
	settings: Arc<AudioSettings>,
	tx: UnboundedSender<PlaybackMsg>,
	channels: usize,
	resampler: Option<Resampler>,
	/// Rendered 48 kHz stereo for the current callback.
	mix: Vec<f32>,
	/// Resampled stereo not yet handed to the device.
	fifo: Vec<f32>,
}

fn lock(mixer: &Mutex<Mixer>) -> MutexGuard<'_, Mixer> {
	// A panic while mixing must not silence audio for the rest of the session.
	mixer.lock().unwrap_or_else(|e| e.into_inner())
}

impl Output {
	fn fill<T: Sample + FromSample<f32>>(&mut self, out: &mut [T]) {
		let frames = out.len() / self.channels;
		let mut stopped = Vec::new();
		match &mut self.resampler {
			None => {
				self.mix.resize(frames * MIX_CHANNELS, 0.0);
				stopped = lock(&self.mixer).render(&mut self.mix, &self.settings);
				write_device(&self.mix, self.channels, out);
			}
			Some(resampler) => {
				self.mix.resize(RENDER_CHUNK * MIX_CHANNELS, 0.0);
				while self.fifo.len() < frames * MIX_CHANNELS {
					stopped.extend(lock(&self.mixer).render(&mut self.mix, &self.settings));
					resampler.process(&self.mix, &mut self.fifo);
				}
				write_device(&self.fifo[..frames * MIX_CHANNELS], self.channels, out);
				self.fifo.drain(..frames * MIX_CHANNELS);
			}
		}
		for id in stopped {
			let _ = self.tx.send(PlaybackMsg::Stopped(id));
		}
	}
}

fn build<T>(
	device: &cpal::Device, config: cpal::StreamConfig, mut output: Output,
) -> Result<cpal::Stream, cpal::Error>
where
	T: SizedSample + FromSample<f32>,
{
	let err_tx = output.tx.clone();
	device.build_output_stream(
		config,
		move |data: &mut [T], _: &cpal::OutputCallbackInfo| output.fill(data),
		move |error| {
			if super::is_fatal(&error) {
				let _ = err_tx.send(PlaybackMsg::Failed(error.to_string()));
			} else {
				tracing::debug!(%error, "audio output glitch");
			}
		},
		None,
	)
}

/// A running playback stream. Dropping it stops the output.
pub struct Playback {
	mixer: Arc<Mutex<Mixer>>,
	/// `false` when no device drains the mixer; packets are dropped then.
	enabled: bool,
	_stream: Option<cpal::Stream>,
}

impl Playback {
	/// Opens `device_id` (or the default output) and starts playing.
	pub fn start(
		device_id: Option<&str>, settings: Arc<AudioSettings>, tx: UnboundedSender<PlaybackMsg>,
	) -> Result<Self, AudioError> {
		let device = find_device(device_id, false)?;
		let supported = device.default_output_config()?;
		let config = supported.config();
		let mixer = Arc::new(Mutex::new(Mixer::default()));
		let output = Output {
			mixer: mixer.clone(),
			settings,
			tx,
			channels: usize::from(config.channels).max(1),
			resampler: (config.sample_rate != SAMPLE_RATE)
				.then(|| Resampler::new(SAMPLE_RATE, config.sample_rate, MIX_CHANNELS)),
			mix: Vec::with_capacity(8192),
			fifo: Vec::with_capacity(8192),
		};
		let stream = match supported.sample_format() {
			SampleFormat::F32 => build::<f32>(&device, config, output),
			SampleFormat::I16 => build::<i16>(&device, config, output),
			SampleFormat::U16 => build::<u16>(&device, config, output),
			SampleFormat::I32 => build::<i32>(&device, config, output),
			SampleFormat::U8 => build::<u8>(&device, config, output),
			other => return Err(AudioError::UnsupportedFormat(other)),
		}?;
		stream.play()?;
		Ok(Self { mixer, enabled: true, _stream: Some(stream) })
	}

	/// A playback without a device: packets are accepted and dropped.
	///
	/// Used when no output device can be opened, so the rest of the client
	/// keeps working.
	pub fn disabled() -> Self { Self { mixer: Default::default(), enabled: false, _stream: None } }

	pub fn is_disabled(&self) -> bool { !self.enabled }

	/// Queues a voice packet. Returns the sender if it just started talking.
	pub fn handle_packet(&self, packet: InAudioBuf) -> Option<ClientId> {
		if !self.enabled {
			return None;
		}
		let from = ClientId(match packet.data().data() {
			AudioData::S2C { from, .. } | AudioData::S2CWhisper { from, .. } => *from,
			// The server never relays client-to-server packets back.
			_ => return None,
		});
		let mut mixer = lock(&self.mixer);
		match mixer.handler.handle_packet(from, packet) {
			Ok(Some(id)) => {
				let volume = mixer.volumes.get(&id).copied().unwrap_or(1.0);
				if let Some(queue) = mixer.handler.get_mut_queues().get_mut(&id) {
					queue.volume = volume;
				}
				Some(id)
			}
			Ok(None) => None,
			Err(error) => {
				tracing::debug!(%error, client = from.0, "Dropped audio packet");
				None
			}
		}
	}

	/// Plays one of our own outgoing voice packets, as others would hear it.
	/// `id` counts the packets of the test.
	pub fn play_loopback(&self, packet: &OutPacket, id: u16) {
		if let Some(packet) = relayed(packet, id) {
			self.handle_packet(packet);
		}
	}

	/// Sets the local volume of one client (0 = muted for us, 1 = unchanged).
	pub fn set_client_volume(&self, id: ClientId, volume: f32) {
		let volume = if volume.is_nan() { 1.0 } else { volume.clamp(0.0, 2.0) };
		let mut mixer = lock(&self.mixer);
		if volume == 1.0 {
			mixer.volumes.remove(&id);
		} else {
			mixer.volumes.insert(id, volume);
		}
		if let Some(queue) = mixer.handler.get_mut_queues().get_mut(&id) {
			queue.volume = volume;
		}
	}

	pub fn client_volume(&self, id: ClientId) -> f32 {
		lock(&self.mixer).volumes.get(&id).copied().unwrap_or(1.0)
	}

	/// Forgets a client that left the server. Client ids are reused, so a
	/// stale volume would otherwise apply to a stranger.
	pub fn forget_client(&self, id: ClientId) {
		let mut mixer = lock(&self.mixer);
		mixer.volumes.remove(&id);
		mixer.handler.get_mut_queues().remove(&id);
	}

	/// Drops all queued audio and volumes, e.g. after a reconnect.
	pub fn reset(&self) {
		let mut mixer = lock(&self.mixer);
		mixer.handler.reset();
		mixer.volumes.clear();
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::audio::voice::{VoiceFrame, VoiceProcessor};
	use crate::audio::{TransmitMode, FRAME_SIZE};

	#[test]
	fn loopback_keeps_the_voice_data() {
		let sent = OutAudio::new(&AudioData::C2S { id: 0, codec: CodecType::OpusVoice, data: &[1, 2, 3] });
		let back = super::relayed(&sent, 7).unwrap();
		match back.data().data() {
			AudioData::S2C { id, from, data, .. } => {
				assert_eq!((*id, *from), (7, LOOPBACK.0));
				assert_eq!(*data, &[1, 2, 3]);
			}
			other => panic!("unexpected packet {other:?}"),
		}
	}

	#[test]
	fn device_channel_mapping() {
		let stereo = [0.5, -0.5, 1.0, 0.0];
		let mut mono = [9.0_f32; 2];
		write_device(&stereo, 1, &mut mono);
		assert_eq!(mono, [0.0, 0.5]);

		let mut two = [9.0_f32; 4];
		write_device(&stereo, 2, &mut two);
		assert_eq!(two, stereo);

		let mut surround = [9.0_f32; 12];
		write_device(&stereo, 6, &mut surround);
		assert_eq!(&surround[..6], &[0.5, -0.5, 0.0, 0.0, 0.0, 0.0]);
		assert_eq!(&surround[6..], &[1.0, 0.0, 0.0, 0.0, 0.0, 0.0]);

		let mut ints = [1_i16; 2];
		write_device(&[1.0, -1.0], 2, &mut ints);
		assert_eq!(ints, [i16::MAX, i16::MIN]);
	}

	/// Builds the packet a server would relay for `data` spoken by `from`.
	fn relayed(id: u16, from: u16, data: &[u8]) -> InAudioBuf {
		let out = OutAudio::new(&AudioData::S2C { id, from, codec: CodecType::OpusVoice, data });
		InAudioBuf::try_new(Direction::S2C, out.into_vec()).unwrap()
	}

	/// Speaks one second of a tone as client `from` and returns the peak that
	/// comes out of the mixer plus who was reported as started/stopped.
	fn speak(playback: &Playback, settings: &AudioSettings, from: u16) -> (f32, usize, Vec<ClientId>) {
		let voice_settings = AudioSettings::default();
		voice_settings.set_mode(TransmitMode::Continuous);
		voice_settings.set_denoise(false);
		let mut voice = VoiceProcessor::new().unwrap();
		let tone: Vec<f32> = (0..FRAME_SIZE * 50)
			.map(|i| 0.5 * (i as f32 * 300.0 * std::f32::consts::TAU / 48_000.0).sin())
			.collect();

		let (mut peak, mut started, mut stopped) = (0.0_f32, 0, Vec::new());
		let mut id = 0;
		let mut buf = vec![0.0; FRAME_SIZE * MIX_CHANNELS];
		let mut pump = |playback: &Playback, peak: &mut f32, stopped: &mut Vec<ClientId>| {
			stopped.extend(lock(&playback.mixer).render(&mut buf, settings));
			*peak = buf.iter().fold(*peak, |m, s| m.max(s.abs()));
		};
		voice.push(&tone, &voice_settings, |_, frame| {
			let VoiceFrame::Voice(data) = frame else { panic!() };
			started += usize::from(playback.handle_packet(relayed(id, from, data)).is_some());
			id += 1;
			pump(playback, &mut peak, &mut stopped);
		});
		// End of speech, then let the queue drain.
		playback.handle_packet(relayed(id, from, &[]));
		for _ in 0..50 {
			pump(playback, &mut peak, &mut stopped);
		}
		(peak, started, stopped)
	}

	/// A playback whose mixer is driven by the test instead of a device.
	fn headless() -> Playback {
		Playback { mixer: Default::default(), enabled: true, _stream: None }
	}

	#[test]
	fn voice_round_trip_through_the_mixer() {
		let settings = AudioSettings::default();
		let playback = headless();
		let (peak, started, stopped) = speak(&playback, &settings, 7);
		assert!(peak > 0.2 && peak <= 1.0, "peak {peak}");
		assert_eq!(started, 1);
		assert_eq!(stopped, vec![ClientId(7)]);
	}

	#[test]
	fn disabled_playback_drops_packets() {
		let playback = Playback::disabled();
		assert!(playback.is_disabled());
		assert!(playback.handle_packet(relayed(0, 7, &[1, 2, 3])).is_none());
		assert!(lock(&playback.mixer).handler.get_queues().is_empty());
	}

	#[test]
	fn mute_and_volumes_apply() {
		let settings = AudioSettings::default();
		let playback = headless();

		settings.set_sound_muted(true);
		let (peak, started, stopped) = speak(&playback, &settings, 7);
		assert_eq!(peak, 0.0);
		// Talk state is still tracked while muted.
		assert_eq!((started, stopped), (1, vec![ClientId(7)]));
		settings.set_sound_muted(false);

		playback.set_client_volume(ClientId(7), 0.0);
		assert_eq!(speak(&playback, &settings, 7).0, 0.0);
		// Another client is unaffected.
		assert!(speak(&playback, &settings, 8).0 > 0.2);

		playback.forget_client(ClientId(7));
		assert_eq!(playback.client_volume(ClientId(7)), 1.0);
		assert!(speak(&playback, &settings, 7).0 > 0.2);

		settings.set_master_volume(2.0);
		assert!(speak(&playback, &settings, 7).0 <= 1.0);
	}
}
