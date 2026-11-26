use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use std::io::{BufWriter, Seek};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tempfile::NamedTempFile;

pub const MAX_DURATION: Duration = Duration::from_secs(90);

struct Capture {
    samples: Vec<i16>,
    max_frames: usize,
    error: Option<String>,
}

impl Capture {
    fn new(sample_rate: u32) -> Result<Self, String> {
        // At 192 kHz, 90 seconds of mono PCM16 plus the WAV header stays under 35 MB.
        if !(1..=192_000).contains(&sample_rate) {
            return Err("Choose a microphone sample rate of 192 kHz or lower.".into());
        }
        let max_frames = sample_rate as usize * MAX_DURATION.as_secs() as usize;
        Ok(Self {
            samples: Vec::with_capacity(max_frames),
            max_frames,
            error: None,
        })
    }

    fn append<T: SizedSample>(&mut self, data: &[T], channels: usize)
    where
        i16: FromSample<T>,
    {
        let remaining = self.max_frames - self.samples.len();
        self.samples
            .extend(data.chunks_exact(channels).take(remaining).map(|frame| {
                let sum: i64 = frame.iter().map(|s| i64::from(s.to_sample::<i16>())).sum();
                (sum / channels as i64) as i16
            }));
    }

    fn write_wav(&self, sample_rate: u32) -> Result<NamedTempFile, String> {
        if let Some(error) = &self.error {
            return Err(format!("Microphone recording failed: {error}"));
        }
        if self.samples.is_empty() {
            return Err("No audio was recorded. Check your microphone and record again.".into());
        }
        let mut file = tempfile::Builder::new()
            .suffix(".wav")
            .tempfile()
            .map_err(|e| e.to_string())?;
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(BufWriter::new(file.as_file_mut()), spec)
            .map_err(|e| e.to_string())?;
        for &sample in &self.samples {
            writer.write_sample(sample).map_err(|e| e.to_string())?;
        }
        writer.finalize().map_err(|e| e.to_string())?;
        file.rewind().map_err(|e| e.to_string())?;
        Ok(file)
    }
}

fn input_stream<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    capture: &Arc<Mutex<Capture>>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    i16: FromSample<T>,
{
    let channels = usize::from(config.channels);
    let samples = Arc::clone(capture);
    let errors = Arc::clone(capture);
    device.build_input_stream(
        config,
        move |data: &[T], _| {
            if let Ok(mut captured) = samples.lock() {
                captured.append(data, channels);
            }
        },
        move |error| {
            if let Ok(mut captured) = errors.lock() {
                captured.error = Some(error.to_string());
            }
        },
        None,
    )
}

pub struct Recording {
    stream: cpal::Stream,
    capture: Arc<Mutex<Capture>>,
    sample_rate: u32,
    started: Instant,
}

impl Recording {
    pub fn start(device_name: Option<&str>) -> Result<Self, String> {
        let host = cpal::default_host();
        let device = match device_name.filter(|name| !name.trim().is_empty()) {
            Some(name) => host
                .input_devices()
                .map_err(|e| format!("Could not list microphones: {e}"))?
                .find(|device| device.name().is_ok_and(|candidate| candidate == name))
                .ok_or_else(|| {
                    format!(
                        "Microphone “{name}” is unavailable. Refresh devices and choose an input."
                    )
                })?,
            None => host
                .default_input_device()
                .ok_or("Choose an available microphone.")?,
        };
        let supported = device
            .default_input_config()
            .map_err(|e| format!("Could not read the microphone format: {e}"))?;
        let config = supported.config();
        if config.channels == 0 {
            return Err("The microphone has no input channels.".into());
        }
        let sample_rate = config.sample_rate.0;
        let capture = Arc::new(Mutex::new(Capture::new(sample_rate)?));
        let build = match supported.sample_format() {
            SampleFormat::I16 => input_stream::<i16>,
            SampleFormat::I32 => input_stream::<i32>,
            SampleFormat::I64 => input_stream::<i64>,
            SampleFormat::U8 => input_stream::<u8>,
            SampleFormat::F32 => input_stream::<f32>,
            format => return Err(format!("Unsupported microphone sample format: {format}.")),
        };
        let stream = build(&device, &config, &capture)
            .map_err(|e| format!("Could not open the microphone: {e}"))?;
        stream
            .play()
            .map_err(|e| format!("Could not start the microphone: {e}"))?;
        Ok(Self {
            stream,
            capture,
            sample_rate,
            started: Instant::now(),
        })
    }

    pub fn elapsed(&self) -> Duration {
        self.started.elapsed().min(MAX_DURATION)
    }

    pub fn finish(self) -> Result<NamedTempFile, String> {
        drop(self.stream);
        self.capture
            .lock()
            .map_err(|_| "Microphone recording was interrupted.")?
            .write_wav(self.sample_rate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmixes_frames_to_a_temporary_mono_pcm_wav() {
        let mut capture = Capture::new(48_000).unwrap();
        assert!(capture.write_wav(48_000).is_err());
        capture.append(&[0.5_f32, -0.5, 0.5, 0.0], 2);
        capture.append(&[u16::MIN, u16::MAX, u16::MAX, u16::MAX], 2);
        let mut file = capture.write_wav(48_000).unwrap();
        let path = file.path().to_owned();
        assert_eq!(path.extension().unwrap(), "wav");
        let mut reader = hound::WavReader::new(file.as_file_mut()).unwrap();
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.spec().sample_rate, 48_000);
        assert_eq!(reader.spec().bits_per_sample, 16);
        assert_eq!(reader.spec().sample_format, hound::SampleFormat::Int);
        assert_eq!(
            reader
                .samples::<i16>()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            [0, 8192, 0, i16::MAX]
        );
        drop(file);
        assert!(!path.exists());
    }

    #[test]
    fn caps_audio_by_frame_count_and_rejects_incomplete_recordings() {
        let mut capture = Capture::new(1).unwrap();
        capture.append(&[55_i16; 200], 2);
        capture.append(&[1_i16; 8], 1);
        assert_eq!(capture.samples, vec![55; 90]);
        assert!(Capture::new(192_001).is_err());
        assert!(Capture::new(192_000).unwrap().max_frames * 2 + 44 < 35_000_000);
        capture.error = Some("disconnected".into());
        assert!(capture.write_wav(1).unwrap_err().contains("disconnected"));
    }
}
