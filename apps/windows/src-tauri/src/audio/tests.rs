//! Plays into a pretend device, as fast as it takes the sound, and looks at what arrived.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::decode::Format;
use super::engine::{Device, Engine, Event, Order, Source, Status};
use super::source::Download;

const PERIOD: usize = 441;

/// What one opening of the device got.
type Heard = Arc<Mutex<Vec<(Format, Vec<i32>)>>>;

struct Pretend {
    heard: Heard,
    /// Fails after so many periods.
    life: Option<usize>,
}

impl Device for Pretend {
    fn wanted(&mut self) -> Result<usize, String> {
        if self.life == Some(0) {
            return Err("It was unplugged.".into());
        }
        self.life = self.life.map(|n| n - 1);
        std::thread::sleep(Duration::from_micros(200));
        Ok(PERIOD)
    }
    fn write(&mut self, samples: &[i32]) -> Result<(), String> {
        let mut heard = self.heard.lock().unwrap();
        let (format, all) = heard.last_mut().unwrap();
        assert_eq!(samples.len(), PERIOD * usize::from(format.channels));
        all.extend(samples);
        Ok(())
    }
    fn name(&self) -> String {
        "Pretend".into()
    }
    fn bits(&self) -> u16 {
        24
    }
}

struct Rig {
    orders: Sender<Order>,
    events: Receiver<Event>,
    heard: Heard,
}

fn rig(files: Vec<(&str, Vec<u8>)>, life: Option<usize>) -> Rig {
    let (orders, from) = channel();
    let (to, events) = channel();
    let heard = Heard::default();
    let files: HashMap<String, Vec<u8>> = files.into_iter().map(|(n, b)| (n.into(), b)).collect();
    let listening = heard.clone();
    std::thread::spawn(move || {
        let open = move |_: Option<&str>, format: Format| {
            if format.rate == 22_050 {
                return Err("It doesn’t take 22.05 kHz.".to_string());
            }
            listening.lock().unwrap().push((format, vec![]));
            let heard = listening.clone();
            Ok(Box::new(Pretend { heard, life }) as Box<dyn Device>)
        };
        let fetch = move |url: &str| Download::whole(files[url].clone());
        Engine::new(open, fetch, move |e| drop(to.send(e))).run(&from);
    });
    Rig {
        orders,
        events,
        heard,
    }
}

impl Rig {
    fn give(&self, order: Order) {
        self.orders.send(order).unwrap();
    }
    fn load(&self, name: &str, start: f64) {
        self.give(Order::Load {
            source: source(name),
            device: None,
            start,
            play: true,
        });
    }
    /// Waits for this one; what came before it, without the time.
    fn until(&self, last: &Event) -> Vec<Event> {
        let mut all = vec![];
        loop {
            let e = self
                .events
                .recv_timeout(Duration::from_secs(10))
                .unwrap_or_else(|_| panic!("{last:?} never came: {all:?}"));
            if e == *last {
                return all;
            }
            if !matches!(e, Event::Time { .. }) {
                all.push(e);
            }
        }
    }
    /// Without the silence after the last sound.
    fn sound(&self, opening: usize) -> Vec<i32> {
        let mut all = self.heard.lock().unwrap()[opening].1.clone();
        while all.last() == Some(&0) {
            all.pop();
        }
        all
    }
}

fn source(name: &str) -> Source {
    Source {
        key: name.into(),
        url: name.into(),
        gain: 1.0,
    }
}

/// Noise that is never 0 at the end, from `first` on.
fn noise(first: i32, n: usize) -> Vec<i16> {
    (first..first + n as i32)
        .map(|i| ((i * 7919) % 65536 - 32768) as i16 | 1)
        .collect()
}

fn wav(rate: u32, channels: u16, samples: &[i16]) -> Vec<u8> {
    let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    let mut out = b"RIFF".to_vec();
    out.extend((36 + data.len() as u32).to_le_bytes());
    out.extend(b"WAVEfmt \x10\0\0\0\x01\0");
    out.extend(channels.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * u32::from(channels) * 2).to_le_bytes());
    out.extend((channels * 2).to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(data);
    out
}

fn wide(samples: &[i16]) -> Vec<i32> {
    samples.iter().map(|&s| i32::from(s) << 16).collect()
}

#[test]
fn plays_every_sample_as_it_is_and_the_next_track_without_a_gap() {
    let (a, b) = (noise(0, 30_001 * 2), noise(99, 20_000 * 2));
    let files = vec![("a", wav(44_100, 2, &a)), ("b", wav(44_100, 2, &b))];
    let r = rig(files, None);
    r.load("a", 0.0);
    r.give(Order::Next(Some(source("b"))));
    let before = r.until(&Event::Advanced { key: "b".into() });
    assert_eq!(
        before[0],
        Event::Status {
            status: Status::Loading
        }
    );
    let output = Event::Output {
        device: "Pretend".into(),
        rate: 44_100,
        bits: 24,
        exact: true,
    };
    assert!(before.contains(&output), "{before:?}");
    r.until(&Event::Ended);
    assert_eq!(r.heard.lock().unwrap().len(), 1); // the device stayed open
    assert_eq!(r.sound(0), wide(&[a, b].concat()));
}

#[test]
fn opens_the_device_anew_for_another_rate() {
    let (a, b) = (noise(0, 9_000), noise(5, 8_000));
    let r = rig(
        vec![("a", wav(44_100, 2, &a)), ("b", wav(96_000, 1, &b))],
        None,
    );
    r.load("a", 0.0);
    r.give(Order::Next(Some(source("b"))));
    r.until(&Event::Advanced { key: "b".into() });
    r.until(&Event::Ended);
    assert_eq!((r.sound(0), r.sound(1)), (wide(&a), wide(&b)));
    let second = r.heard.lock().unwrap()[1].0;
    assert_eq!((second.rate, second.channels, second.bits), (96_000, 1, 16));
}

#[test]
fn flac_and_alac_come_out_bit_for_bit() {
    let expected: Vec<i32> = (0..4000i64)
        .map(|n| (((n * n * 31 + n * 977) % (1 << 24) - (1 << 23)) as i32) << 8)
        .collect();
    for file in [
        &include_bytes!("fixtures/noise24.flac")[..],
        &include_bytes!("fixtures/noise24.m4a")[..],
    ] {
        let r = rig(vec![("x", file.to_vec())], None);
        r.load("x", 0.0);
        r.until(&Event::Ended);
        assert_eq!(r.sound(0), expected);
        assert_eq!(r.heard.lock().unwrap()[0].0.bits, 24);
    }
}

#[test]
fn jumps_to_the_very_sample() {
    let a = noise(0, 2 * 44_100 * 2);
    let r = rig(vec![("a", wav(44_100, 2, &a))], None);
    r.load("a", 1.5);
    r.until(&Event::Ended);
    assert_eq!(r.sound(0), wide(&a[66_150 * 2..]));
    // Past the end: the track is over.
    r.load("a", 1.0);
    r.give(Order::Seek(500.0));
    r.until(&Event::Ended);
}

#[test]
fn pauses_and_goes_on_where_it_was() {
    let a = noise(0, 2 * 44_100 * 2);
    let r = rig(vec![("a", wav(44_100, 2, &a))], None);
    r.load("a", 0.0);
    r.until(&Event::Status {
        status: Status::Playing,
    });
    r.give(Order::Pause);
    r.until(&Event::Status {
        status: Status::Paused,
    });
    r.give(Order::Play);
    r.until(&Event::Ended);
    let (first, second) = (r.sound(0), r.sound(1));
    assert_eq!([first, second].concat(), wide(&a));
}

#[test]
fn volume_and_replaygain_change_the_sound_only_below_full() {
    let a = noise(0, 4_000);
    let r = rig(vec![("a", wav(44_100, 2, &a))], None);
    r.give(Order::Volume(0.5));
    r.load("a", 0.0);
    r.until(&Event::Ended);
    let half: Vec<i32> = wide(&a).iter().map(|s| s / 2).collect();
    assert_eq!(r.sound(0), half);
    // Louder than the file allows is cut, not wrapped.
    r.give(Order::Volume(1.0));
    r.give(Order::Load {
        source: Source {
            gain: 4.0,
            ..source("a")
        },
        device: None,
        start: 0.0,
        play: true,
    });
    r.until(&Event::Ended);
    let loud = r.sound(1);
    for (was, is) in wide(&a).iter().zip(&loud) {
        assert_eq!(was.signum(), is.signum());
        assert!(is.unsigned_abs() >= was.unsigned_abs());
    }
}

#[test]
fn leaves_what_it_cannot_play_to_the_other_player() {
    let files = vec![
        ("low", wav(22_050, 2, &noise(0, 4_000))),
        ("text", b"This is not music at all. ".repeat(400)),
    ];
    let r = rig(files, None);
    r.load("low", 0.0);
    let refused = |key: &str, reason: &str| Event::Refused {
        key: key.into(),
        reason: reason.into(),
    };
    r.until(&refused("low", "It doesn’t take 22.05 kHz."));
    r.load("text", 0.0);
    loop {
        match r.events.recv_timeout(Duration::from_secs(10)).unwrap() {
            Event::Refused { key, .. } => break assert_eq!(key, "text"),
            e => assert!(matches!(e, Event::Status { .. }), "{e:?}"),
        }
    }
}

#[test]
fn stops_when_the_device_goes_and_does_not_play_elsewhere() {
    let r = rig(vec![("a", wav(44_100, 2, &noise(0, 200_000)))], Some(20));
    r.load("a", 0.0);
    r.until(&Event::Status {
        status: Status::Paused,
    });
    let message = "It was unplugged.".to_string();
    assert_eq!(r.until(&Event::Error { message }), []);
    assert!(r.events.recv_timeout(Duration::from_millis(100)).is_err());
}

#[test]
fn plays_while_it_downloads_and_says_what_the_server_said() {
    let samples = noise(0, 60_000);
    let file = wav(44_100, 2, &samples);
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", server.local_addr().unwrap());
    let served = file.clone();
    std::thread::spawn(move || {
        for (i, c) in server.incoming().enumerate() {
            let mut c = c.unwrap();
            let _ = c.read(&mut [0; 2000]).unwrap();
            if i > 0 {
                let _ = c.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
                continue;
            }
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                served.len()
            );
            c.write_all(head.as_bytes()).unwrap();
            for part in served.chunks(30_000) {
                c.write_all(part).unwrap();
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    });
    let heard = Heard::default();
    let (orders, from) = channel();
    let (to, events) = channel();
    let listening = heard.clone();
    std::thread::spawn(move || {
        let open = move |_: Option<&str>, format: Format| {
            listening.lock().unwrap().push((format, vec![]));
            let heard = listening.clone();
            Ok(Box::new(Pretend { heard, life: None }) as Box<dyn Device>)
        };
        let fetch = |url: &str| Download::start(url.into(), None);
        Engine::new(open, fetch, move |e| drop(to.send(e))).run(&from);
    });
    let r = Rig {
        orders,
        events,
        heard,
    };
    r.load(&format!("{address}/a"), 0.0);
    r.until(&Event::Ended);
    // It may have waited for the network in between, in silence; no sample is lost or changed.
    let sound: Vec<i32> = r.sound(0).into_iter().filter(|s| *s != 0).collect();
    assert!(sound == wide(&samples));
    r.load(&format!("{address}/b"), 0.0);
    loop {
        if let Event::Refused { reason, .. } =
            r.events.recv_timeout(Duration::from_secs(10)).unwrap()
        {
            break assert!(reason.contains("403"), "{reason}");
        }
    }
}

#[test]
fn speaks_as_the_web_app_does() {
    use super::Control;
    let read = |json: &str| serde_json::from_str::<Control>(json).unwrap();
    assert!(matches!(read(r#"{"do":"stop"}"#), Control::Stop));
    assert!(matches!(read(r#"{"do":"seek","to":12}"#), Control::Seek { to } if to == 12.0));
    let gain = read(r#"{"do":"gain","key":"k","to":0.5}"#);
    assert!(matches!(gain, Control::Gain { key, to } if key == "k" && to == 0.5));
    let status = Status::Loading;
    let said = serde_json::to_string(&Event::Status { status }).unwrap();
    assert_eq!(said, r#"{"type":"status","status":"loading"}"#);
}
