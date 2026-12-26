//! The connection to one Chromecast: TLS on its own port, one thread that owns it.

use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use native_tls::{TlsConnector, TlsStream};
use serde_json::Value;
use tauri::AppHandle;

use super::discovery::Device;
use super::protocol::{self, Control, Conversation, Message, Outcome, Reply};

const POLL: Duration = Duration::from_millis(50);
const PING_EVERY: Duration = Duration::from_secs(5);
/// Nothing heard for this long, not even an answer to a ping: the device is gone.
const SILENCE: Duration = Duration::from_secs(16);
const LAUNCH: Duration = Duration::from_secs(20);
/// Far above what a device sends (64 KB); more is not the Cast protocol.
const LONGEST: usize = 1 << 20;

pub enum Order {
    Load {
        media: Value,
        autoplay: bool,
        current_time: f64,
        reply: Reply,
    },
    Control(Control),
    End,
}

pub struct Link {
    pub number: u64,
    pub device: Device,
    orders: Sender<Order>,
    over: Arc<AtomicBool>,
}

impl Link {
    /// Connect and start the receiver; returns once it runs.
    pub fn open(device: Device, app: AppHandle) -> Result<Self, String> {
        static NUMBERS: AtomicU64 = AtomicU64::new(1);
        let number = NUMBERS.fetch_add(1, Ordering::Relaxed);
        let failed = |_| format!("Couldn’t connect to {}.", device.name);
        let socket = Socket::connect(&device).map_err(failed)?;
        let (orders, inbox) = channel();
        let (ready, is_ready) = channel();
        let over = Arc::new(AtomicBool::new(false));
        let ends = over.clone();
        std::thread::spawn(move || {
            run(socket, &inbox, &ready, &app);
            ends.store(true, Ordering::SeqCst);
            super::ended(&app, number);
        });
        match is_ready.recv_timeout(LAUNCH) {
            Ok(()) => Ok(Self {
                number,
                device,
                orders,
                over,
            }),
            Err(_) => Err(format!("{} didn’t start the player.", device.name)),
        }
    }

    pub fn is_over(&self) -> bool {
        self.over.load(Ordering::SeqCst)
    }

    pub fn send(&self, order: Order) -> Result<(), String> {
        self.orders
            .send(order)
            .map_err(|_| "The connection was lost.".into())
    }
}

/// Until the receiver is closed, the connection breaks, or the link is dropped.
fn run(mut socket: Socket, orders: &Receiver<Order>, ready: &Sender<()>, app: &AppHandle) {
    let mut talk = Conversation::default();
    let (mut heard, mut pinged) = (Instant::now(), Instant::now());
    let mut outbox = talk.open();
    loop {
        for message in outbox.drain(..) {
            if socket.send(&message).is_err() {
                return;
            }
        }
        match orders.recv_timeout(POLL) {
            Ok(Order::Load {
                media,
                autoplay,
                current_time,
                reply,
            }) => outbox.extend(talk.load(media, autoplay, current_time, reply)),
            Ok(Order::Control(control)) => outbox.extend(talk.control(control)),
            Ok(Order::End) | Err(RecvTimeoutError::Disconnected) => {
                for message in talk.close() {
                    let _ = socket.send(&message);
                }
                return;
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        let Ok(messages) = socket.receive() else {
            return;
        };
        for message in messages {
            heard = Instant::now();
            for outcome in talk.receive(&message) {
                match outcome {
                    Outcome::Send(m) => outbox.push(m),
                    Outcome::Tell(event) => super::tell(app, event),
                    Outcome::Ready => _ = ready.send(()),
                    Outcome::Over => return,
                }
            }
        }
        if heard.elapsed() > SILENCE {
            return;
        }
        if pinged.elapsed() > PING_EVERY {
            pinged = Instant::now();
            outbox.push(Conversation::ping());
        }
    }
}

/// Who is at this address, if it is a Chromecast.
pub fn identify(address: String, port: u16) -> Option<Device> {
    let mut device = Device {
        id: String::new(),
        name: String::new(),
        model: String::new(),
        address,
        port,
    };
    let mut socket = Socket::connect(&device).ok()?;
    for question in protocol::who_are_you() {
        socket.send(&question).ok()?;
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(3) {
        for message in socket.receive().ok()? {
            if let Some((id, name, model)) = protocol::who(&message) {
                (device.id, device.name, device.model) = (id, name, model);
                return Some(device);
            }
        }
        std::thread::sleep(POLL);
    }
    None
}

struct Socket {
    tls: TlsStream<TcpStream>,
    unread: Vec<u8>,
}

impl Socket {
    fn connect(device: &Device) -> Result<Self, Box<dyn std::error::Error>> {
        let ip: IpAddr = device.address.parse()?;
        let tcp =
            TcpStream::connect_timeout(&SocketAddr::new(ip, device.port), Duration::from_secs(5))?;
        tcp.set_nodelay(true)?;
        tcp.set_read_timeout(Some(Duration::from_secs(5)))?;
        tcp.set_write_timeout(Some(Duration::from_secs(5)))?;
        // A Chromecast signs its own certificate, so there is nothing to check it against. It is a device
        // on this network that the user picked, and is told only signed links to single items.
        let tls = TlsConnector::builder()
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true)
            .use_sni(false)
            .build()?
            .connect(&device.address, tcp)?;
        Ok(Self {
            tls,
            unread: vec![],
        })
    }

    fn send(&mut self, message: &Message) -> std::io::Result<()> {
        let body = message.encode();
        let mut framed = (body.len() as u32).to_be_bytes().to_vec();
        framed.extend(body);
        self.tls.write_all(&framed)?;
        self.tls.flush()
    }

    /// The whole messages that have arrived; does not wait for any.
    fn receive(&mut self) -> std::io::Result<Vec<Message>> {
        self.tls.get_ref().set_nonblocking(true)?;
        let mut chunk = [0; 8192];
        let result = loop {
            match self.tls.read(&mut chunk) {
                Ok(0) => break Err(ErrorKind::UnexpectedEof.into()),
                Ok(n) => self.unread.extend(&chunk[..n]),
                Err(e) if e.kind() == ErrorKind::WouldBlock => break Ok(()),
                Err(e) => break Err(e),
            }
            if self.unread.len() > LONGEST {
                break Ok(());
            }
        };
        self.tls.get_ref().set_nonblocking(false)?;
        // What came before the connection closed still counts.
        let messages = unframe(&mut self.unread)?;
        if messages.is_empty() {
            result?;
        }
        Ok(messages)
    }
}

/// Take the complete messages off the front: each is a length in 4 bytes, then that many.
fn unframe(unread: &mut Vec<u8>) -> std::io::Result<Vec<Message>> {
    let mut messages = vec![];
    while let Some((length, rest)) = unread.split_first_chunk::<4>() {
        let length = u32::from_be_bytes(*length) as usize;
        if length > LONGEST {
            return Err(ErrorKind::InvalidData.into());
        }
        let Some(body) = rest.get(..length) else {
            break;
        };
        messages.extend(Message::decode(body));
        unread.drain(..4 + length);
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_whole_messages_and_keeps_the_rest() {
        let body = Message {
            payload: "{}".into(),
            ..Message::default()
        }
        .encode();
        let mut one = (body.len() as u32).to_be_bytes().to_vec();
        one.extend(&body);
        let mut unread = [&one[..], &one, &one[..7]].concat();
        assert_eq!(unframe(&mut unread).unwrap().len(), 2);
        assert_eq!(unread, one[..7]);
        unread.extend(&one[7..]);
        assert_eq!(unframe(&mut unread).unwrap().len(), 1);
        assert!(unread.is_empty());
        assert!(unframe(&mut vec![0xff; 8]).is_err());
    }
}
