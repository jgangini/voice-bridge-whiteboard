use serde_json::Value;
use std::collections::VecDeque;
use std::ops::Range;

pub(super) struct OriginalAudio<'a> {
    target: &'a str,
    rate: u32,
    pcm: VecDeque<u8>,
    discarded: u64,
    previous_end: u64,
    span: Option<Range<u64>>,
    other_language: bool,
}

impl<'a> OriginalAudio<'a> {
    pub(super) fn new(target: &'a str, rate: u32) -> Self {
        Self {
            target,
            rate,
            pcm: VecDeque::new(),
            discarded: 0,
            previous_end: 0,
            span: None,
            other_language: false,
        }
    }

    pub(super) fn push(&mut self, bytes: &[u8]) {
        let limit = self.rate as usize * 2 * 40;
        self.pcm.extend(bytes);
        let excess = self.pcm.len().saturating_sub(limit);
        self.pcm.drain(..excess);
        self.discarded += excess as u64;
    }

    pub(super) fn observe(&mut self, token: &Value) {
        if !matches!(
            token["translation_status"].as_str(),
            Some("none" | "original")
        ) {
            return;
        }
        let (Some(start), Some(end)) = (token["start_ms"].as_u64(), token["end_ms"].as_u64())
        else {
            return;
        };
        if start >= end {
            return;
        }
        self.other_language |= token["language"] != self.target;
        if let Some(span) = &mut self.span {
            span.start = span.start.min(start);
            span.end = span.end.max(end);
        } else {
            self.span = Some(start..end);
        }
    }

    pub(super) fn finish(&mut self, no_translation: bool) -> Option<Vec<u8>> {
        let other = std::mem::take(&mut self.other_language);
        let span = self.span.take()?;
        // Include a little context already captured on either side of the timed tokens.
        let to_byte = |ms: u64| ms.saturating_mul(u64::from(self.rate)) / 1_000 * 2;
        let available_end = self.discarded + self.pcm.len() as u64;
        let start = to_byte(span.start.saturating_sub(120))
            .max(self.previous_end)
            .max(self.discarded);
        let end = to_byte(span.end.saturating_add(120)).min(available_end);
        self.previous_end = self.previous_end.max(to_byte(span.end).min(available_end));
        if !no_translation || other || start >= end {
            return None;
        }
        self.previous_end = self.previous_end.max(end);
        let range = (start - self.discarded) as usize..(end - self.discarded) as usize;
        let pcm = self.pcm.range(range).copied().collect();
        Some(Resampler::default().convert(pcm, self.rate))
    }
}

#[derive(Default)]
pub(crate) struct Resampler {
    previous: Option<i16>,
    phase: u32,
}

impl Resampler {
    pub(crate) fn convert(&mut self, pcm: Vec<u8>, rate: u32) -> Vec<u8> {
        const OUTPUT: u32 = 48_000;
        if rate == OUTPUT {
            return pcm;
        }
        let frames = (pcm.len() / 2 * OUTPUT as usize).div_ceil(rate as usize);
        let mut out = Vec::with_capacity(frames * 2);
        for pair in pcm.chunks_exact(2) {
            let sample = i16::from_le_bytes([pair[0], pair[1]]);
            let previous = self.previous.replace(sample).unwrap_or(sample);
            let delta = i64::from(sample) - i64::from(previous);
            // Keep the fractional input position across microphone packets.
            while self.phase < OUTPUT {
                let value = i64::from(previous) + delta * i64::from(self.phase) / i64::from(OUTPUT);
                out.extend((value as i16).to_le_bytes());
                self.phase += rate;
            }
            self.phase -= OUTPUT;
        }
        out
    }
}
