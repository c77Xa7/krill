//! The player: one thread that keeps a device filled, and one for each track that decodes ahead.
//! Knows nothing of Windows, so that the tests can listen to what it plays.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::decode::{Decoder, Format};
use super::source::{Download, Reader};

/// Decoded ahead, and how much of it before a track starts.
const AHEAD: f64 = 5.0;
const ENOUGH: f64 = 0.3;

/// An open output. It takes whole periods, when it asks for them.
pub trait Device {
    /// Waits until the device wants sound; how many frames.
    fn wanted(&mut self) -> Result<usize, String>;
    /// Exactly that many, interleaved, each sample with its highest bit at the top of the 32.
    fn write(&mut self, samples: &[i32]) -> Result<(), String>;
    fn name(&self) -> String;
    /// Bits of each sample that reach the device.
    fn bits(&self) -> u16;
}

#[derive(Clone, Debug, Deserialize)]
pub struct Source {
    pub key: String,
    pub url: String,
    /// ReplayGain, as a factor.
    pub gain: f64,
}

pub enum Order {
    Load {
        source: Source,
        device: Option<String>,
        start: f64,
        play: bool,
    },
    Next(Option<Source>),
    Play,
    Pause,
    Stop,
    Seek(f64),
    Gain(String, f64),
    Volume(f64),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Stopped,
    Loading,
    Playing,
    Paused,
}

/// What the web app hears about, as the `audio` event.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Time {
        position: f64,
    },
    Status {
        status: Status,
    },
    Advanced {
        key: String,
    },
    Ended,
    Error {
        message: String,
    },
    /// This track does not play here: the web app's own player takes it.
    Refused {
        key: String,
        reason: String,
    },
    /// What the device was opened with; `exact` when it takes every bit of the file.
    Output {
        device: String,
        rate: u32,
        bits: u16,
        exact: bool,
    },
    /// A media key.
    Key {
        action: &'static str,
    },
}

// --- a track, decoded ahead --------------------------------------------------------------------

#[derive(Default)]
struct Ahead {
    samples: VecDeque<i32>,
    format: Option<Format>,
    /// Nothing more comes; the reason if it is not the end.
    end: Option<Result<(), String>>,
}

#[derive(Default)]
struct Shared {
    ahead: Mutex<Ahead>,
    room: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Ahead> {
        self.ahead.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Voice {
    source: Source,
    download: Arc<Download>,
    shared: Arc<Shared>,
    closed: Arc<AtomicBool>,
    start: f64,
    /// Frames that went to the device.
    played: u64,
}

impl Voice {
    fn open(source: Source, download: Arc<Download>, start: f64) -> Self {
        let shared = Arc::new(Shared::default());
        let closed = Arc::new(AtomicBool::new(false));
        let (to, stop, file) = (shared.clone(), closed.clone(), download.clone());
        std::thread::spawn(move || {
            // What the server said explains more than what the decoder made of it.
            let end =
                decode(&to, &stop, file.clone(), start).map_err(|e| file.failure().unwrap_or(e));
            to.lock().end = Some(end);
        });
        Self {
            source,
            download,
            shared,
            closed,
            start,
            played: 0,
        }
    }

    fn format(&self) -> Option<Format> {
        self.shared.lock().format
    }

    fn position(&self) -> f64 {
        let rate = self.format().map_or(1, |f| f.rate);
        self.start + self.played as f64 / f64::from(rate)
    }

    /// Enough is decoded to start, or it never will be.
    fn ready(&self) -> bool {
        let ahead = self.shared.lock();
        let enough = |f: Format| seconds(f, ENOUGH);
        ahead.end.is_some()
            || ahead
                .format
                .is_some_and(|f| ahead.samples.len() >= enough(f))
    }

    /// Why it cannot be played, if so.
    fn failure(&self) -> Option<String> {
        let ahead = self.shared.lock();
        match &ahead.end {
            Some(Err(e)) if ahead.samples.is_empty() => Some(e.clone()),
            _ => None,
        }
    }

    /// A jump past the end: a track with nothing in it.
    fn empty(&self) -> bool {
        let ahead = self.shared.lock();
        ahead.format.is_none() && matches!(ahead.end, Some(Ok(())))
    }

    /// Moves what is there into `out`, from sample `at` on; how many, and whether that was all of it.
    fn take(&mut self, out: &mut [i32], at: usize, volume: f64) -> (usize, bool) {
        let mut ahead = self.shared.lock();
        let n = ahead.samples.len().min(out.len() - at);
        let gain = self.source.gain * volume;
        for (to, sample) in out[at..at + n].iter_mut().zip(ahead.samples.drain(..n)) {
            // Left alone at full volume: that is the point of all this.
            *to = if gain == 1.0 {
                sample
            } else {
                (f64::from(sample) * gain).round() as i32 // "as" stops at the ends
            };
        }
        let channels = ahead.format.map_or(1, |f| f.channels);
        let over = ahead.samples.is_empty() && ahead.end.is_some();
        drop(ahead);
        self.shared.room.notify_all();
        self.played += n as u64 / u64::from(channels);
        (n, over)
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Relaxed);
        self.shared.room.notify_all();
    }
}

fn seconds(f: Format, seconds: f64) -> usize {
    (f64::from(f.rate) * seconds) as usize * usize::from(f.channels)
}

fn decode(
    to: &Shared,
    closed: &Arc<AtomicBool>,
    file: Arc<Download>,
    start: f64,
) -> Result<(), String> {
    let reader = Reader {
        download: file,
        closed: closed.clone(),
        at: 0,
    };
    let Some(mut decoder) = Decoder::open(Box::new(reader), start)? else {
        return Ok(());
    };
    let most = seconds(decoder.format, AHEAD);
    to.lock().format = Some(decoder.format);
    let mut part = vec![];
    while decoder.read(&mut part)? {
        let mut ahead = to.lock();
        while ahead.samples.len() > most && !closed.load(Ordering::Relaxed) {
            let wait = Duration::from_millis(500);
            ahead = to
                .room
                .wait_timeout(ahead, wait)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        if closed.load(Ordering::Relaxed) {
            break;
        }
        ahead.samples.extend(&part);
    }
    Ok(())
}

// --- the player ---------------------------------------------------------------------------------

pub struct Engine<O, F, T> {
    /// Opens a device (by ID, or the system's own choice) for a format.
    pub open: O,
    pub fetch: F,
    pub tell: T,
    device: Option<Box<dyn Device>>,
    /// The format `device` was opened for.
    opened: Option<Format>,
    wish: Option<String>,
    current: Option<Voice>,
    next: Option<Voice>,
    playing: bool,
    status: Status,
    volume: f64,
    told: Instant,
}

impl<O, F, T> Engine<O, F, T>
where
    O: FnMut(Option<&str>, Format) -> Result<Box<dyn Device>, String>,
    F: Fn(&str) -> Arc<Download>,
    T: Fn(Event),
{
    pub fn new(open: O, fetch: F, tell: T) -> Self {
        Self {
            open,
            fetch,
            tell,
            device: None,
            opened: None,
            wish: None,
            current: None,
            next: None,
            playing: false,
            status: Status::Stopped,
            volume: 1.0,
            told: Instant::now(),
        }
    }

    /// Until nobody can give orders any more.
    pub fn run(&mut self, orders: &Receiver<Order>) {
        loop {
            let order = if self.device.is_some() {
                // The device sets the pace.
                match orders.try_recv() {
                    Ok(order) => Some(order),
                    Err(TryRecvError::Empty) => None,
                    Err(TryRecvError::Disconnected) => return,
                }
            } else if self.playing {
                match orders.recv_timeout(Duration::from_millis(10)) {
                    Ok(order) => Some(order),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            } else {
                match orders.recv() {
                    Ok(order) => Some(order),
                    Err(_) => return,
                }
            };
            match order {
                Some(order) => self.obey(order),
                None => self.play_on(),
            }
        }
    }

    fn set(&mut self, status: Status) {
        if status != self.status {
            self.status = status;
            (self.tell)(Event::Status { status });
        }
    }

    /// Gives the device back, so that other programs can be heard.
    fn close(&mut self) {
        self.device = None;
        self.opened = None;
    }

    fn voice(&self, source: Source, start: f64) -> Voice {
        let download = (self.fetch)(&source.url);
        Voice::open(source, download, start)
    }

    fn obey(&mut self, order: Order) {
        match order {
            Order::Load {
                source,
                device,
                start,
                play,
            } => {
                if device != self.wish {
                    self.close();
                    self.wish = device;
                }
                // Often the next track, already on its way.
                let next = self.next.take().filter(|n| n.source.url == source.url);
                self.current = Some(match next {
                    Some(n) if start == 0.0 && n.source.key == source.key => n,
                    Some(n) => Voice::open(source, n.download.clone(), start),
                    None => self.voice(source, start),
                });
                self.playing = play;
                self.status = Status::Stopped; // said again even if it is the same
                if !play {
                    self.close();
                }
                self.set(if play {
                    Status::Loading
                } else {
                    Status::Paused
                });
            }
            Order::Next(source) => {
                let same = |n: &Voice, s: &Source| n.source.key == s.key && n.source.url == s.url;
                match (source, &mut self.next) {
                    (Some(s), Some(n)) if same(n, &s) => n.source.gain = s.gain,
                    (source, _) => self.next = source.map(|s| self.voice(s, 0.0)),
                }
            }
            Order::Play if self.current.is_some() => {
                self.playing = true;
                self.set(Status::Loading);
            }
            Order::Play => {}
            Order::Pause => {
                self.playing = false;
                self.close();
                if self.current.is_some() {
                    self.set(Status::Paused);
                }
            }
            Order::Stop => {
                self.playing = false;
                self.close();
                self.current = None;
                self.next = None;
                self.set(Status::Stopped);
            }
            Order::Seek(to) => {
                if let Some(v) = self.current.take() {
                    let to = to.max(0.0);
                    self.current = Some(Voice::open(v.source.clone(), v.download.clone(), to));
                    (self.tell)(Event::Time { position: to });
                }
            }
            Order::Gain(key, gain) => {
                for v in [&mut self.current, &mut self.next].into_iter().flatten() {
                    if v.source.key == key {
                        v.source.gain = gain;
                    }
                }
            }
            Order::Volume(volume) => self.volume = volume.clamp(0.0, 1.0),
        }
    }

    /// The next piece of sound for the device; opens it first when there is none yet.
    fn play_on(&mut self) {
        let Some(current) = &self.current else {
            return self.ended();
        };
        if self.device.is_none() && !current.ready() {
            return;
        }
        let key = current.source.key.clone();
        if let Some(reason) = current.failure() {
            return self.refuse(key, reason);
        }
        if current.empty() {
            return self.move_on();
        }
        // Not known yet after a jump: the device goes on, silent.
        let Some(format) = current.format().or(self.opened) else {
            return;
        };
        if self.opened != Some(format) {
            self.close();
            match (self.open)(self.wish.as_deref(), format) {
                Ok(device) => {
                    (self.tell)(Event::Output {
                        device: device.name(),
                        rate: format.rate,
                        bits: device.bits(),
                        exact: device.bits() >= format.bits,
                    });
                    self.device = Some(device);
                    self.opened = Some(format);
                }
                Err(reason) => return self.refuse(key, reason),
            }
        }
        if let Err(message) = self.fill(format) {
            // Unplugged, or taken away: never on through the speakers by itself.
            self.playing = false;
            self.close();
            self.set(Status::Paused);
            (self.tell)(Event::Error { message });
        }
    }

    fn refuse(&mut self, key: String, reason: String) {
        self.playing = false;
        self.close();
        self.current = None;
        self.next = None;
        self.status = Status::Stopped; // the other player says what happens now
        (self.tell)(Event::Refused { key, reason });
    }

    /// To the next track, for which the device is opened anew.
    fn move_on(&mut self) {
        self.close();
        self.current = self.next.take();
        match &self.current {
            Some(v) => (self.tell)(Event::Advanced {
                key: v.source.key.clone(),
            }),
            None => self.ended(),
        }
    }

    fn ended(&mut self) {
        self.playing = false;
        self.close();
        self.set(Status::Stopped);
        (self.tell)(Event::Ended);
    }

    fn fill(&mut self, format: Format) -> Result<(), String> {
        let Some(device) = &mut self.device else {
            return Ok(());
        };
        let mut out = vec![0; device.wanted()? * usize::from(format.channels)];
        let mut at = 0;
        let mut over = false;
        while let Some(voice) = &mut self.current {
            let (n, done) = voice.take(&mut out, at, self.volume);
            at += n;
            over = done;
            if !done {
                break;
            }
            // On the very next sample, if the device can go on as it is.
            let gapless = |n: &Voice| n.format() == Some(format) && n.ready();
            let Some(next) = self.next.take_if(|n| gapless(n)) else {
                break;
            };
            (self.tell)(Event::Advanced {
                key: next.source.key.clone(),
            });
            self.current = Some(next);
            over = false;
        }
        device.write(&out)?;
        if over {
            // Two periods of silence, so that the last sound is heard before the device closes.
            for _ in 0..2 {
                let silence = vec![0; device.wanted()? * usize::from(format.channels)];
                device.write(&silence)?;
            }
            self.move_on();
            return Ok(());
        }
        self.set(if at > 0 {
            Status::Playing
        } else {
            Status::Loading
        });
        if self.told.elapsed() >= Duration::from_millis(250) {
            self.told = Instant::now();
            if let Some(v) = &self.current {
                let position = v.position();
                (self.tell)(Event::Time { position });
            }
        }
        Ok(())
    }
}
