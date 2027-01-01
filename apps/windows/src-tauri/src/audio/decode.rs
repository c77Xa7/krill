//! Decoding a file into samples, exactly as they are in it.

use symphonia::core::codecs::audio::well_known::CODEC_ID_ALAC;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::{Error, SeekErrorKind};
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatReader, SeekMode, SeekTo, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::units::Time;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Format {
    pub rate: u32,
    pub channels: u16,
    /// What a device must take for the sound to stay exact: the file's own bits, and 16 for a lossy
    /// one, which has none.
    pub bits: u16,
}

pub struct Decoder {
    file: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track: u32,
    pub format: Format,
    /// Samples before the place jumped to.
    skip: usize,
    /// Decoded to learn the format.
    first: Vec<i32>,
}

impl Decoder {
    /// `None`: the track has nothing after `start`.
    pub fn open(source: Box<dyn MediaSource>, start: f64) -> Result<Option<Self>, String> {
        let say = |e: Error| match e {
            Error::Unsupported(_) => "This kind of file can’t be played this way.".to_string(),
            e => e.to_string(),
        };
        let stream = MediaSourceStream::new(source, Default::default());
        let mut file = symphonia::default::get_probe()
            .probe(&Hint::new(), stream, Default::default(), Default::default())
            .map_err(say)?;
        let track = file
            .default_track(TrackType::Audio)
            .ok_or("There is no sound in this file.")?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|p| p.audio())
            .ok_or("This kind of file can’t be played this way.")?;
        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(params, &AudioDecoderOptions::default())
            .map_err(say)?;
        let bits = match params.codec {
            // Only its own header says it: the sixth byte of Apple's ALACSpecificConfig.
            CODEC_ID_ALAC => params
                .extra_data
                .as_ref()
                .and_then(|x| x.get(5))
                .map(|b| u32::from(*b)),
            _ => params.bits_per_sample,
        };
        let bits = bits.unwrap_or(16) as u16;
        let (track, base) = (track.id, track.time_base);
        let mut skip = 0.0;
        if start > 0.0 {
            let time = Time::try_from_secs_f64(start).ok_or("no such place in the track")?;
            let to = SeekTo::Time {
                time,
                track_id: Some(track),
            };
            let at = match file.seek(SeekMode::Accurate, to) {
                Err(Error::SeekError(SeekErrorKind::OutOfRange)) => return Ok(None),
                at => at.map_err(say)?,
            };
            let base = base.ok_or("This file has no clock.")?;
            let ticks = at.required_ts.get() - at.actual_ts.get();
            skip = ticks.max(0) as f64 * f64::from(base.numer.get()) / f64::from(base.denom.get());
        }
        let mut this = Self {
            file,
            decoder,
            track,
            format: Format {
                rate: 0,
                channels: 0,
                bits,
            },
            skip: 0,
            first: vec![],
        };
        // The file's header may be wrong or silent about it (AAC): the first sound is not.
        let mut first = vec![];
        if !this.packet(&mut first).map_err(say)? {
            if start > 0.0 {
                return Ok(None);
            }
            return Err("There is no sound in this file.".into());
        }
        let Format { rate, channels, .. } = this.format;
        this.skip = (skip * f64::from(rate)).round() as usize * usize::from(channels);
        this.first = first;
        Ok(Some(this))
    }

    /// The next samples, interleaved, each with its highest bit at the top of the 32; `false` at the
    /// end.
    pub fn read(&mut self, out: &mut Vec<i32>) -> Result<bool, String> {
        loop {
            if self.first.is_empty() {
                if !self.packet(out).map_err(|e| e.to_string())? {
                    return Ok(false);
                }
            } else {
                *out = std::mem::take(&mut self.first);
            }
            let skip = self.skip.min(out.len());
            self.skip -= skip;
            out.drain(..skip);
            if !out.is_empty() {
                return Ok(true);
            }
        }
    }

    fn packet(&mut self, out: &mut Vec<i32>) -> Result<bool, Error> {
        loop {
            let packet = match self.file.next_packet() {
                Ok(Some(packet)) => packet,
                Ok(None) | Err(Error::ResetRequired) => return Ok(false),
                Err(e) => return Err(e),
            };
            if packet.track_id != self.track {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(sound) if sound.frames() > 0 => {
                    let spec = sound.spec();
                    let (rate, channels) = (spec.rate(), spec.channels().count() as u16);
                    if self.format.rate == 0 {
                        self.format = Format {
                            rate,
                            channels,
                            ..self.format
                        };
                    } else if (rate, channels) != (self.format.rate, self.format.channels) {
                        return Ok(false); // another song glued on: no device plays both at once
                    }
                    sound.copy_to_vec_interleaved(out);
                    return Ok(true);
                }
                // A broken packet is left out, as any player does.
                Ok(_) | Err(Error::DecodeError(_)) => {}
                Err(e) => return Err(e),
            }
        }
    }
}
