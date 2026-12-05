//! A small streaming linear resampler.
//!
//! Linear interpolation is not hi-fi, but for speech between the common
//! 44.1/48/96 kHz device rates it is inaudible next to the Opus codec, has no
//! latency and needs no dependency.

/// Converts interleaved audio between sample rates, keeping phase across calls.
#[derive(Debug)]
pub struct Resampler {
	channels: usize,
	/// Input frames advanced per output frame.
	step: f64,
	/// Position of the next output frame relative to the start of the next
	/// input chunk. Always in `[-1, 0)` between calls; -1 addresses `last`.
	pos: f64,
	/// The final frame of the previous chunk.
	last: Vec<f32>,
}

impl Resampler {
	pub fn new(from_rate: u32, to_rate: u32, channels: usize) -> Self {
		assert!(from_rate > 0 && to_rate > 0 && channels > 0);
		Self {
			channels,
			step: f64::from(from_rate) / f64::from(to_rate),
			pos: -1.0,
			last: vec![0.0; channels],
		}
	}

	/// Appends the resampled version of `input` to `out`.
	///
	/// `input.len()` must be a multiple of the channel count.
	pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
		let ch = self.channels;
		debug_assert_eq!(input.len() % ch, 0);
		let frames = input.len() / ch;
		if frames == 0 {
			return;
		}
		// An output frame at `pos` interpolates frames floor(pos) and floor(pos)+1.
		while self.pos < (frames - 1) as f64 {
			let i = self.pos.floor();
			let frac = (self.pos - i) as f32;
			let i = i as isize;
			for c in 0..ch {
				let a = if i < 0 { self.last[c] } else { input[i as usize * ch + c] };
				let b = input[(i + 1) as usize * ch + c];
				out.push(a + (b - a) * frac);
			}
			self.pos += self.step;
		}
		self.pos -= frames as f64;
		self.last.copy_from_slice(&input[(frames - 1) * ch..]);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn sine(rate: u32, n: usize) -> Vec<f32> {
		(0..n).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin()).collect()
	}

	#[test]
	fn same_rate_is_a_one_frame_delay() {
		let mut r = Resampler::new(48_000, 48_000, 1);
		let mut out = Vec::new();
		r.process(&[1.0, 2.0, 3.0], &mut out);
		r.process(&[4.0], &mut out);
		assert_eq!(out, vec![0.0, 1.0, 2.0, 3.0]);
	}

	#[test]
	fn output_length_matches_ratio() {
		for (from, to) in [(44_100, 48_000), (96_000, 48_000), (16_000, 48_000), (48_000, 44_100)] {
			let mut r = Resampler::new(from, to, 1);
			let mut out = Vec::new();
			for chunk in sine(from, from as usize).chunks(441) {
				r.process(chunk, &mut out);
			}
			let diff = out.len() as i64 - i64::from(to);
			assert!(diff.abs() <= 1, "{from}->{to}: got {} frames", out.len());
		}
	}

	#[test]
	fn chunking_does_not_change_the_result() {
		let input = sine(44_100, 10_000);
		let mut whole = Vec::new();
		Resampler::new(44_100, 48_000, 1).process(&input, &mut whole);

		let mut pieces = Vec::new();
		let mut r = Resampler::new(44_100, 48_000, 1);
		for chunk in input.chunks(7) {
			r.process(chunk, &mut pieces);
		}
		assert_eq!(whole.len(), pieces.len());
		for (a, b) in whole.iter().zip(&pieces) {
			assert!((a - b).abs() < 1e-4);
		}
	}

	#[test]
	fn preserves_a_sine() {
		let mut out = Vec::new();
		Resampler::new(44_100, 48_000, 1).process(&sine(44_100, 4410), &mut out);
		// The output is the input delayed by one input frame.
		let delay = 48_000.0 / 44_100.0;
		for (i, s) in out.iter().enumerate().skip(4) {
			let t = (i as f32 - delay) / 48_000.0;
			let want = (t * 440.0 * std::f32::consts::TAU).sin();
			assert!((s - want).abs() < 0.01, "sample {i}: {s} vs {want}");
		}
	}

	#[test]
	fn keeps_channels_apart() {
		let mut r = Resampler::new(24_000, 48_000, 2);
		let mut out = Vec::new();
		r.process(&[1.0, -1.0, 1.0, -1.0, 1.0, -1.0], &mut out);
		assert_eq!(out.len() % 2, 0);
		for f in out.chunks(2).skip(2) {
			assert_eq!(f, [1.0, -1.0]);
		}
	}
}
