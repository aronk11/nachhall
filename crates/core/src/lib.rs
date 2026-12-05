//! Connection, state and audio engine for Nachhall.
//!
//! This crate knows nothing about the UI. It exposes a [`Session`] that owns
//! one TeamSpeak connection plus the audio devices, takes [`Command`]s and
//! reports everything that happens as serialisable [`UiEvent`]s.

pub mod audio;
pub mod identity;
pub mod model;
pub mod session;
pub mod teamspeak;

pub mod tree;

pub use audio::{list_devices, AudioSettings, DeviceList, TransmitMode};
pub use model::*;
pub use session::{Command, ConnectConfig, Session};
