//! DualSense HD haptics over USB audio: over a cable the pad is also a 4-channel, 48 kHz sound card whose channels 3 and
//! 4 drive its left and right voice coils. [`HapticsOutput`] opens it with `cpal`, runs [`HapticSynth`] in the audio
//! callback on those two channels (1 and 2, its speaker and headset, stay silent) and takes new levels and pulses from
//! the game through a lock-free ring, so the callback never locks or allocates.
//!
//! Over Bluetooth the pad has no audio device: use [`crate::dualsense::BtHapticsPacker`] and report 0x32 instead.
//!
//! The `cpal` stream lives on its own thread (it is not `Send` on every platform); dropping the [`HapticsOutput`]
//! stops it. Behind the `audio` feature (on by default).

#![forbid(unsafe_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread::JoinHandle;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rtrb::{Consumer, Producer, RingBuffer};

use crate::haptics::{HapticParams, HapticSynth, Pulse};

/// The pad's audio rate.
pub const SAMPLE_RATE: u32 = 48_000;
/// Its channels: speaker, headset, left coil, right coil.
pub const PAD_CHANNELS: u16 = 4;
const LEFT_COIL: usize = 2;
const RIGHT_COIL: usize = 3;

/// A message to the audio callback.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HapticCommand {
    Params(HapticParams),
    Pulse(Pulse),
}

/// Why the pad's audio could not start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AudioError {
    /// No audio output named like a DualSense (it is on Bluetooth, or unplugged)
    NotFound,
    /// The output has fewer than 4 channels at 48 kHz in 32-bit float
    NoFourChannels(String),
    /// cpal refused
    Stream(String),
}

impl std::fmt::Display for AudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => f.write_str("The DualSense's audio output was not found: connect it with a USB cable"),
            Self::NoFourChannels(m) | Self::Stream(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for AudioError {}

/// Picks the pad among output device names: "DualSense" first (a DualShock 4's audio is also "Wireless Controller").
#[must_use]
pub fn pick_pad(names: &[String]) -> Option<usize> {
    let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
    lower.iter().position(|n| n.contains("dualsense")).or_else(|| lower.iter().position(|n| n.contains("wireless controller")))
}

/// Fills interleaved `data` of `channels` per frame: the synth on the coils, silence elsewhere. Applies queued commands
/// first.
pub fn fill(synth: &mut HapticSynth, commands: &mut Consumer<HapticCommand>, data: &mut [f32], channels: usize) {
    while let Ok(cmd) = commands.pop() {
        match cmd {
            HapticCommand::Params(p) => synth.set_params(&p),
            HapticCommand::Pulse(p) => {
                let _ = synth.pulse(&p);
            }
        }
    }
    for frame in data.chunks_exact_mut(channels.max(1)) {
        frame.fill(0.0);
        let (l, r) = synth.next_frame();
        #[allow(clippy::cast_possible_truncation)]
        if frame.len() > RIGHT_COIL {
            frame[LEFT_COIL] = l as f32;
            frame[RIGHT_COIL] = r as f32;
        }
    }
}

/// The running haptics stream.
pub struct HapticsOutput {
    commands: Producer<HapticCommand>,
    stop: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
    failed: Arc<AtomicBool>,
    device_name: String,
}

impl HapticsOutput {
    /// Opens the pad's audio output and starts the synth, silent.
    pub fn start() -> Result<Self, AudioError> {
        let (commands, rx) = RingBuffer::new(256);
        let (ready_tx, ready_rx) = mpsc::channel::<Result<String, AudioError>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let failed = Arc::new(AtomicBool::new(false));
        let failed_cb = Arc::clone(&failed);
        let thread = std::thread::Builder::new()
            .name("lc-dualsense-haptics".to_owned())
            .spawn(move || {
                let stream = match open_stream(rx, failed_cb) {
                    Ok((stream, name)) => {
                        let _ = ready_tx.send(Ok(name));
                        stream
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                // Hold the stream until the handle is dropped
                let _ = stop_rx.recv();
                drop(stream);
            })
            .map_err(|e| AudioError::Stream(e.to_string()))?;
        match ready_rx.recv() {
            Ok(Ok(device_name)) => Ok(Self { commands, stop: Some(stop_tx), thread: Some(thread), failed, device_name }),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err(AudioError::Stream("the haptics thread ended before opening the pad".to_owned())),
        }
    }

    /// The output it opened.
    #[must_use]
    pub fn device_name(&self) -> &str {
        &self.device_name
    }

    /// True once the stream reported an error (the pad was unplugged).
    #[must_use]
    pub fn failed(&self) -> bool {
        self.failed.load(Ordering::Relaxed)
    }

    /// New levels; false when the ring is full (the next update replaces it anyway).
    pub fn set_params(&mut self, p: &HapticParams) -> bool {
        self.commands.push(HapticCommand::Params(*p)).is_ok()
    }

    /// A one-off pulse; false when the ring is full.
    pub fn pulse(&mut self, p: &Pulse) -> bool {
        self.commands.push(HapticCommand::Pulse(*p)).is_ok()
    }
}

impl Drop for HapticsOutput {
    fn drop(&mut self) {
        let _ = self.commands.push(HapticCommand::Params(HapticParams::SILENT));
        drop(self.stop.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn open_stream(mut commands: Consumer<HapticCommand>, failed: Arc<AtomicBool>) -> Result<(cpal::Stream, String), AudioError> {
    let host = cpal::default_host();
    let devices: Vec<cpal::Device> = host.output_devices().map_err(|e| AudioError::Stream(e.to_string()))?.collect();
    let names: Vec<String> = devices.iter().map(ToString::to_string).collect();
    let i = pick_pad(&names).ok_or(AudioError::NotFound)?;
    let (device, name) = (&devices[i], names[i].clone());
    let supported = device
        .supported_output_configs()
        .map_err(|e| AudioError::Stream(e.to_string()))?
        .filter(|c| c.sample_format() == cpal::SampleFormat::F32)
        .filter(|c| c.min_sample_rate() <= SAMPLE_RATE && SAMPLE_RATE <= c.max_sample_rate())
        .max_by_key(cpal::SupportedStreamConfigRange::channels);
    let channels = supported.as_ref().map_or(0, cpal::SupportedStreamConfigRange::channels);
    if channels < PAD_CHANNELS {
        return Err(AudioError::NoFourChannels(format!(
            "{name} opened with {channels} channels at {SAMPLE_RATE} Hz; HD haptics need its {PAD_CHANNELS}"
        )));
    }
    let config = cpal::StreamConfig { channels, sample_rate: SAMPLE_RATE, buffer_size: cpal::BufferSize::Default };
    let mut synth = HapticSynth::new(f64::from(SAMPLE_RATE));
    let n = usize::from(channels);
    let stream = device
        .build_output_stream(
            config,
            move |data: &mut [f32], _: &cpal::OutputCallbackInfo| fill(&mut synth, &mut commands, data, n),
            move |_err| failed.store(true, Ordering::Relaxed),
            None,
        )
        .map_err(|e| AudioError::Stream(e.to_string()))?;
    stream.play().map_err(|e| AudioError::Stream(e.to_string()))?;
    Ok((stream, name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::haptics::Side;

    #[test]
    fn picks_dualsense_before_a_ds4() {
        let names = ["MacBook Speakers", "Wireless Controller", "DualSense Wireless Controller"].map(String::from);
        assert_eq!(pick_pad(&names), Some(2));
        assert_eq!(pick_pad(&names[..2]), Some(1));
        assert_eq!(pick_pad(&names[..1]), None);
    }

    #[test]
    fn coils_carry_the_synth_and_the_speaker_stays_silent() {
        let (mut tx, mut rx) = RingBuffer::new(8);
        let mut synth = HapticSynth::new(48_000.0);
        let mut data = vec![1.0f32; 4 * 480];
        assert!(tx.push(HapticCommand::Pulse(Pulse { side: Side::Right, seconds: 0.01, hz: 100.0, amp: 0.8 })).is_ok());
        fill(&mut synth, &mut rx, &mut data, 4);
        for f in data.chunks_exact(4) {
            assert_eq!((f[0], f[1], f[2]), (0.0, 0.0, 0.0));
        }
        assert!(data.chunks_exact(4).any(|f| f[3].abs() > 0.1));
    }

    #[test]
    #[ignore = "needs a DualSense on USB"]
    fn plays_on_a_real_pad() {
        let mut out = HapticsOutput::start().expect("a DualSense on USB");
        eprintln!("haptics on {}", out.device_name());
        assert!(out.pulse(&Pulse { side: Side::Both, seconds: 0.3, hz: 120.0, amp: 0.8 }));
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!out.failed());
    }
}
