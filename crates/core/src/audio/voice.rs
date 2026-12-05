//! The device-independent part of the microphone path: 48 kHz mono samples in,
//! gated Opus frames out. Kept free of cpal so it can be tested.

use audiopus::coder::Encoder;
use audiopus::{Application, Bitrate, Channels, SampleRate};
use nnnoiseless::DenoiseState;

use super::{AudioSettings, TransmitMode, FRAME_SIZE};

/// The maximum size of an Opus frame (RFC 6716).
const MAX_OPUS_FRAME: usize = 1275;
/// How long voice activation keeps the microphone open after the level drops,
/// in 20 ms frames. Bridges the gaps between words.
const VAD_HANG_FRAMES: u32 = 20;

/// What to do with one 20 ms frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GateDecision {
	/// Not transmitting.
	Closed,
	/// Transmit this frame.
	Open,
	/// Transmission just ended; tell the server so it stops the talk indicator.
	End,
}

/// Decides per frame whether the microphone is live.
#[derive(Debug, Default)]
pub struct Gate {
	open: bool,
	hang: u32,
}

impl Gate {
	pub fn update(&mut self, settings: &AudioSettings, level: f32) -> GateDecision {
		let want = !settings.mic_muted()
			&& match settings.mode() {
				TransmitMode::Continuous => true,
				TransmitMode::PushToTalk => settings.ptt_down(),
				TransmitMode::VoiceActivity => {
					if level >= settings.vad_threshold() {
						self.hang = VAD_HANG_FRAMES;
						true
					} else if self.hang > 0 {
						self.hang -= 1;
						true
					} else {
						false
					}
				}
			};
		if !want {
			self.hang = 0;
		}
		let decision = match (self.open, want) {
			(_, true) => GateDecision::Open,
			(true, false) => GateDecision::End,
			(false, false) => GateDecision::Closed,
		};
		self.open = want;
		decision
	}
}

/// Output of [`VoiceProcessor::push`] for one frame.
#[derive(Debug, PartialEq)]
pub enum VoiceFrame<'a> {
	/// An encoded Opus frame to send.
	Voice(&'a [u8]),
	/// Transmission ended.
	End,
	/// Nothing to send.
	Silence,
}

pub struct VoiceProcessor {
	encoder: Encoder,
	denoiser: Box<DenoiseState<'static>>,
	gate: Gate,
	/// Samples waiting for a full frame.
	pending: Vec<f32>,
	frame: [f32; FRAME_SIZE],
	scratch: [f32; DenoiseState::FRAME_SIZE],
	opus: [u8; MAX_OPUS_FRAME],
}

impl VoiceProcessor {
	pub fn new() -> Result<Self, audiopus::Error> {
		let mut encoder = Encoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)?;
		encoder.set_bitrate(Bitrate::BitsPerSecond(48_000))?;
		// Lets the receiver rebuild a lost frame from the next one.
		encoder.set_inband_fec(true)?;
		encoder.set_packet_loss_perc(10)?;
		Ok(Self {
			encoder,
			denoiser: DenoiseState::new(),
			gate: Gate::default(),
			pending: Vec::with_capacity(FRAME_SIZE * 2),
			frame: [0.0; FRAME_SIZE],
			scratch: [0.0; DenoiseState::FRAME_SIZE],
			opus: [0; MAX_OPUS_FRAME],
		})
	}

	/// Feeds 48 kHz mono samples. `sink` is called once per completed 20 ms
	/// frame with the peak level (0..1) and what to send.
	pub fn push(
		&mut self, samples: &[f32], settings: &AudioSettings,
		mut sink: impl FnMut(f32, VoiceFrame<'_>),
	) {
		self.pending.extend_from_slice(samples);
		let mut start = 0;
		while self.pending.len() - start >= FRAME_SIZE {
			self.frame.copy_from_slice(&self.pending[start..start + FRAME_SIZE]);
			start += FRAME_SIZE;
			self.process_frame(settings, &mut sink);
		}
		self.pending.drain(..start);
	}

	fn process_frame(
		&mut self, settings: &AudioSettings, sink: &mut impl FnMut(f32, VoiceFrame<'_>),
	) {
		let gain = settings.input_gain();
		for s in &mut self.frame {
			// Devices occasionally hand out NaN/inf on glitches; Opus must never see them.
			*s = if s.is_finite() { (*s * gain).clamp(-1.0, 1.0) } else { 0.0 };
		}

		if settings.denoise() {
			// RNNoise works on 10 ms frames in the i16 value range.
			const SCALE: f32 = 32767.0;
			for half in self.frame.chunks_exact_mut(DenoiseState::FRAME_SIZE) {
				for (dst, src) in self.scratch.iter_mut().zip(half.iter()) {
					*dst = *src * SCALE;
				}
				let input = self.scratch;
				self.denoiser.process_frame(&mut self.scratch, &input);
				for (dst, src) in half.iter_mut().zip(self.scratch.iter()) {
					*dst = (*src / SCALE).clamp(-1.0, 1.0);
				}
			}
		}

		let level = self.frame.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
		match self.gate.update(settings, level) {
			GateDecision::Closed => sink(level, VoiceFrame::Silence),
			GateDecision::End => sink(level, VoiceFrame::End),
			GateDecision::Open => match self.encoder.encode_float(&self.frame, &mut self.opus) {
				Ok(len) => sink(level, VoiceFrame::Voice(&self.opus[..len])),
				Err(error) => {
					tracing::warn!(%error, "Failed to encode audio frame");
					sink(level, VoiceFrame::Silence);
				}
			},
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn tone(amp: f32, n: usize) -> Vec<f32> {
		(0..n).map(|i| amp * (i as f32 * 300.0 * std::f32::consts::TAU / 48_000.0).sin()).collect()
	}

	fn settings(mode: TransmitMode) -> AudioSettings {
		let s = AudioSettings::default();
		s.set_mode(mode);
		s.set_denoise(false);
		s
	}

	#[test]
	fn push_to_talk_follows_the_key_and_signals_the_end_once() {
		let s = settings(TransmitMode::PushToTalk);
		let mut g = Gate::default();
		assert_eq!(g.update(&s, 1.0), GateDecision::Closed);
		s.set_ptt_down(true);
		assert_eq!(g.update(&s, 0.0), GateDecision::Open);
		s.set_ptt_down(false);
		assert_eq!(g.update(&s, 1.0), GateDecision::End);
		assert_eq!(g.update(&s, 1.0), GateDecision::Closed);
	}

	#[test]
	fn voice_activation_hangs_over_short_pauses() {
		let s = settings(TransmitMode::VoiceActivity);
		s.set_vad_threshold(0.1);
		let mut g = Gate::default();
		assert_eq!(g.update(&s, 0.05), GateDecision::Closed);
		assert_eq!(g.update(&s, 0.5), GateDecision::Open);
		for _ in 0..VAD_HANG_FRAMES {
			assert_eq!(g.update(&s, 0.0), GateDecision::Open);
		}
		assert_eq!(g.update(&s, 0.0), GateDecision::End);
		assert_eq!(g.update(&s, 0.0), GateDecision::Closed);
	}

	#[test]
	fn mute_wins_over_every_mode_and_cuts_immediately() {
		for mode in [TransmitMode::Continuous, TransmitMode::PushToTalk, TransmitMode::VoiceActivity] {
			let s = settings(mode);
			s.set_ptt_down(true);
			let mut g = Gate::default();
			assert_eq!(g.update(&s, 1.0), GateDecision::Open);
			s.set_mic_muted(true);
			assert_eq!(g.update(&s, 1.0), GateDecision::End, "{mode:?}");
			assert_eq!(g.update(&s, 1.0), GateDecision::Closed, "{mode:?}");
		}
	}

	#[test]
	fn frames_are_cut_at_20ms_regardless_of_chunk_size() {
		let s = settings(TransmitMode::Continuous);
		let mut p = VoiceProcessor::new().unwrap();
		let mut frames = 0;
		let mut bytes = 0;
		// 2.5 frames in awkward chunks
		for chunk in tone(0.5, FRAME_SIZE * 5 / 2).chunks(333) {
			p.push(chunk, &s, |level, f| {
				frames += 1;
				assert!(level > 0.4 && level <= 0.5001);
				match f {
					VoiceFrame::Voice(d) => bytes += d.len(),
					other => panic!("expected voice, got {other:?}"),
				}
			});
		}
		assert_eq!(frames, 2);
		assert!(bytes > 20);
		assert_eq!(p.pending.len(), FRAME_SIZE / 2);
	}

	#[test]
	fn encoded_frames_decode_back_to_20ms() {
		let s = settings(TransmitMode::Continuous);
		let mut p = VoiceProcessor::new().unwrap();
		let mut dec =
			audiopus::coder::Decoder::new(SampleRate::Hz48000, Channels::Mono).unwrap();
		let mut pcm = [0.0_f32; FRAME_SIZE];
		p.push(&tone(0.5, FRAME_SIZE), &s, |_, f| {
			let VoiceFrame::Voice(d) = f else { panic!() };
			let packet = audiopus::packet::Packet::try_from(d).unwrap();
			let signals = audiopus::MutSignals::try_from(&mut pcm[..]).unwrap();
			let n = dec.decode_float(Some(packet), signals, false).unwrap();
			assert_eq!(n, FRAME_SIZE);
		});
	}

	#[test]
	fn gain_denoise_and_bad_samples_stay_in_range() {
		let s = settings(TransmitMode::Continuous);
		s.set_denoise(true);
		s.set_input_gain(4.0);
		let mut p = VoiceProcessor::new().unwrap();
		let mut input = tone(0.9, FRAME_SIZE * 3);
		input[10] = f32::NAN;
		input[11] = f32::INFINITY;
		let mut n = 0;
		p.push(&input, &s, |level, f| {
			n += 1;
			assert!(level.is_finite() && (0.0..=1.0).contains(&level));
			assert!(matches!(f, VoiceFrame::Voice(_)));
		});
		assert_eq!(n, 3);
	}

	#[test]
	fn silent_when_gate_is_closed() {
		let s = settings(TransmitMode::PushToTalk);
		let mut p = VoiceProcessor::new().unwrap();
		p.push(&tone(0.5, FRAME_SIZE), &s, |_, f| assert_eq!(f, VoiceFrame::Silence));
	}
}
