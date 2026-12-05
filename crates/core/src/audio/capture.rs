//! Microphone capture: device -> mono 48 kHz -> [`VoiceProcessor`] -> packets.

use std::sync::Arc;

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};
use tokio::sync::mpsc::UnboundedSender;
use tsproto_packets::packets::{AudioData, CodecType, OutAudio, OutPacket};

use super::resample::Resampler;
use super::voice::{VoiceFrame, VoiceProcessor};
use super::{find_device, AudioError, AudioSettings, SAMPLE_RATE};

/// What the capture thread reports, once per 20 ms frame.
#[derive(Debug)]
pub enum CaptureMsg {
	Frame {
		/// Peak level of the frame, 0..1.
		level: f32,
		transmitting: bool,
		/// The packet to send, if any. An empty voice packet marks the end of speech.
		packet: Option<OutPacket>,
	},
	/// The device reported an error (usually: unplugged). The stream is dead.
	Failed(String),
}

/// A running capture stream. Dropping it stops the microphone.
pub struct Capture {
	_stream: cpal::Stream,
}

fn voice_packet(data: &[u8]) -> OutPacket {
	OutAudio::new(&AudioData::C2S { id: 0, codec: CodecType::OpusVoice, data })
}

struct Pipeline {
	channels: usize,
	resampler: Option<Resampler>,
	processor: VoiceProcessor,
	settings: Arc<AudioSettings>,
	tx: UnboundedSender<CaptureMsg>,
	mono: Vec<f32>,
	resampled: Vec<f32>,
}

impl Pipeline {
	fn feed(&mut self, samples: impl Iterator<Item = f32>) {
		// Downmix to mono by averaging the channels of each frame.
		self.mono.clear();
		let (mut acc, mut n) = (0.0, 0);
		for s in samples {
			acc += s;
			n += 1;
			if n == self.channels {
				self.mono.push(acc / n as f32);
				acc = 0.0;
				n = 0;
			}
		}

		let input = match &mut self.resampler {
			Some(r) => {
				self.resampled.clear();
				r.process(&self.mono, &mut self.resampled);
				&self.resampled
			}
			None => &self.mono,
		};

		let tx = &self.tx;
		self.processor.push(input, &self.settings, |level, frame| {
			let (transmitting, packet) = match frame {
				VoiceFrame::Voice(data) => (true, Some(voice_packet(data))),
				VoiceFrame::End => (false, Some(voice_packet(&[]))),
				VoiceFrame::Silence => (false, None),
			};
			// The receiver only disappears while the session shuts down.
			let _ = tx.send(CaptureMsg::Frame { level, transmitting, packet });
		});
	}
}

fn build<T>(
	device: &cpal::Device, config: cpal::StreamConfig, mut pipeline: Pipeline,
) -> Result<cpal::Stream, cpal::Error>
where
	T: SizedSample,
	f32: FromSample<T>,
{
	let err_tx = pipeline.tx.clone();
	device.build_input_stream(
		config,
		move |data: &[T], _: &cpal::InputCallbackInfo| {
			pipeline.feed(data.iter().map(|s| f32::from_sample(*s)));
		},
		move |error| {
			if super::is_fatal(&error) {
				let _ = err_tx.send(CaptureMsg::Failed(error.to_string()));
			} else {
				tracing::debug!(%error, "microphone glitch");
			}
		},
		None,
	)
}

impl Capture {
	/// Opens `device_id` (or the default input) and starts capturing.
	pub fn start(
		device_id: Option<&str>, settings: Arc<AudioSettings>, tx: UnboundedSender<CaptureMsg>,
	) -> Result<Self, AudioError> {
		let device = find_device(device_id, true)?;
		let supported = device.default_input_config()?;
		let config = supported.config();
		let pipeline = Pipeline {
			channels: usize::from(config.channels).max(1),
			resampler: (config.sample_rate != SAMPLE_RATE)
				.then(|| Resampler::new(config.sample_rate, SAMPLE_RATE, 1)),
			processor: VoiceProcessor::new()?,
			settings,
			tx,
			mono: Vec::with_capacity(4096),
			resampled: Vec::with_capacity(4096),
		};
		let stream = match supported.sample_format() {
			SampleFormat::F32 => build::<f32>(&device, config, pipeline),
			SampleFormat::I16 => build::<i16>(&device, config, pipeline),
			SampleFormat::U16 => build::<u16>(&device, config, pipeline),
			SampleFormat::I32 => build::<i32>(&device, config, pipeline),
			SampleFormat::U8 => build::<u8>(&device, config, pipeline),
			other => return Err(AudioError::UnsupportedFormat(other)),
		}?;
		stream.play()?;
		Ok(Self { _stream: stream })
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::audio::TransmitMode;

	#[test]
	fn stereo_44k1_input_becomes_20ms_packets() {
		let settings = Arc::new(AudioSettings::default());
		settings.set_mode(TransmitMode::Continuous);
		let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
		let mut p = Pipeline {
			channels: 2,
			resampler: Some(Resampler::new(44_100, SAMPLE_RATE, 1)),
			processor: VoiceProcessor::new().unwrap(),
			settings: settings.clone(),
			tx,
			mono: Vec::new(),
			resampled: Vec::new(),
		};
		// One second of stereo audio, left = +0.5, right = -0.1 -> mono 0.2
		for _ in 0..100 {
			p.feed((0..441).flat_map(|_| [0.5_f32, -0.1]));
		}
		settings.set_mic_muted(true);
		p.feed((0..4410).flat_map(|_| [0.5_f32, -0.1]));

		let mut voiced = 0;
		let mut ended = 0;
		while let Ok(msg) = rx.try_recv() {
			let CaptureMsg::Frame { transmitting, packet, .. } = msg else { panic!() };
			match (transmitting, packet) {
				(true, Some(_)) => voiced += 1,
				(false, Some(_)) => ended += 1,
				(false, None) => {}
				other => panic!("unexpected {other:?}"),
			}
		}
		// 1 s at 48 kHz is 50 frames; resampler start-up may cost one.
		assert!((49..=50).contains(&voiced), "{voiced} frames");
		assert_eq!(ended, 1);
	}
}
