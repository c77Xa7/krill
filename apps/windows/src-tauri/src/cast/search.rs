//! Krill's own search for Chromecasts, next to Windows' (`discovery`), which finds nothing on some PCs
//! where Chrome does. It asks from an ordinary port, so devices answer straight to it: Windows' firewall
//! lets such answers in without a rule or a question (RFC 6762, 6.7), unless Krill itself is blocked;
//! then a scan finds the devices.

use std::collections::{BTreeSet, HashMap};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use socket2::{Domain, Socket, Type};

use super::discovery::Device;
use super::{link, lock};

const MDNS: SocketAddrV4 = SocketAddrV4::new(Ipv4Addr::new(224, 0, 0, 251), 5353);
const CAST_PORT: u16 = 8009;
const SERVICE: &str = "_googlecast._tcp.local";
/// How long the firewall lets answers to a question in.
const LISTEN: Duration = Duration::from_secs(3);
const ASK_AGAIN: Duration = Duration::from_secs(1);

const A: u16 = 1;
const PTR: u16 = 12;
const TXT: u16 = 16;
const SRV: u16 = 33;

/// What a search did, for the device picker and to tell where a search that finds nothing stops.
#[derive(Debug, Default, Serialize)]
pub struct Report {
    /// Every device known at the end.
    pub devices: Vec<Device>,
    /// This PC's addresses that were searched from.
    pub from: Vec<String>,
    /// Devices from Windows' search, answers to our question, and Cast ports open in the scan (none
    /// if there was no scan).
    pub windows: usize,
    pub answers: usize,
    pub open: Option<usize>,
}

/// Ask on every network of this PC and report each device that answers; if none does and Windows
/// knows none (`windows`), try the addresses around this PC. Takes three seconds, a scan a few more.
pub fn search(windows: usize, found: &(dyn Fn(Device) + Sync)) -> Report {
    let own = own_addresses();
    let answers = AtomicUsize::new(0);
    let answered = |device| {
        answers.fetch_add(1, Ordering::Relaxed);
        found(device);
    };
    let open = std::thread::scope(|scope| {
        for &ip in &own {
            scope.spawn(move || ask(ip, &answered));
        }
        std::thread::sleep(ASK_AGAIN);
        (windows == 0 && answers.load(Ordering::Relaxed) == 0).then(|| scan(&own, found))
    });
    Report {
        devices: vec![],
        from: own.iter().map(Ipv4Addr::to_string).collect(),
        windows,
        answers: answers.into_inner(),
        open,
    }
}

/// Connect to the Cast port of each address next to this PC's own and ask who is there. For PCs whose
/// firewall keeps every answer from Krill: a connection that Krill opens is let through. Returns how
/// many ports were open.
/// shortcut: the 254 nearest addresses and no speaker groups (own ports), more if a network needs it.
fn scan(own: &[Ipv4Addr], found: &(dyn Fn(Device) + Sync)) -> usize {
    let networks: BTreeSet<_> = own
        .iter()
        .filter(|ip| !ip.is_link_local())
        .map(|ip| ip.octets())
        .map(|[a, b, c, _]| [a, b, c])
        .collect();
    let addresses = networks
        .into_iter()
        .flat_map(|[a, b, c]| (1..=254).map(move |d| Ipv4Addr::new(a, b, c, d)))
        .filter(|ip| !own.contains(ip));
    let todo = Mutex::new(addresses);
    let open = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..128 {
            scope.spawn(|| loop {
                let Some(ip) = lock(&todo).next() else {
                    return;
                };
                let port = SocketAddr::from((ip, CAST_PORT));
                if TcpStream::connect_timeout(&port, Duration::from_millis(1200)).is_ok() {
                    open.fetch_add(1, Ordering::Relaxed);
                    link::identify(ip.to_string(), CAST_PORT)
                        .into_iter()
                        .for_each(found);
                }
            });
        }
    });
    open.into_inner()
}

/// This PC's address on the network it uses: the one Linux would send to the Chromecasts' group from.
/// Nothing is sent. shortcut: one network, more if someone has Chromecasts on a second one.
#[cfg(not(windows))]
fn own_addresses() -> Vec<Ipv4Addr> {
    let address = || {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
        socket.connect(MDNS).ok()?;
        match socket.local_addr().ok()? {
            SocketAddr::V4(own) => Some(*own.ip()),
            SocketAddr::V6(_) => None,
        }
    };
    address().into_iter().collect()
}

#[cfg(windows)]
fn own_addresses() -> Vec<Ipv4Addr> {
    use windows::Networking::Connectivity::NetworkInformation;
    use windows::Networking::HostNameType;
    let names = NetworkInformation::GetHostNames();
    let ipv4 = names.into_iter().flatten().filter_map(|name| {
        let is_ipv4 = name.Type().ok()? == HostNameType::Ipv4;
        let text = name.CanonicalName().ok()?.to_string();
        is_ipv4.then(|| text.parse().ok())?
    });
    ipv4.collect()
}

fn ask(ip: Ipv4Addr, found: &(dyn Fn(Device) + Sync)) -> std::io::Result<()> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, None)?;
    socket.bind(&SocketAddrV4::new(ip, 0).into())?;
    socket.set_multicast_if_v4(&ip)?;
    let socket: UdpSocket = socket.into();
    socket.set_read_timeout(Some(Duration::from_millis(200)))?;
    let question = question();
    socket.send_to(&question, MDNS)?;
    let start = Instant::now();
    let mut again = true;
    let mut packet = [0; 9000];
    while start.elapsed() < LISTEN {
        if again && start.elapsed() > ASK_AGAIN {
            again = false;
            let _ = socket.send_to(&question, MDNS);
        }
        if let Ok((length, from)) = socket.recv_from(&mut packet) {
            let sender = from.ip().to_string();
            devices(&packet[..length], &sender)
                .into_iter()
                .for_each(found);
        }
    }
    Ok(())
}

fn question() -> Vec<u8> {
    let mut out = vec![0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]; // one question
    for label in SERVICE.split('.') {
        out.push(label.len() as u8);
        out.extend(label.as_bytes());
    }
    out.extend([0, 0, PTR as u8, 0, 1]);
    out
}

/// The Chromecasts an answer describes. Without an address of their own, they are at `sender`.
fn devices(packet: &[u8], sender: &str) -> Vec<Device> {
    let mut texts: HashMap<String, Vec<String>> = HashMap::new();
    let mut services = vec![];
    let mut addresses: HashMap<String, String> = HashMap::new();
    for (name, kind, at, length) in records(packet).unwrap_or_default() {
        let data = &packet[at..at + length];
        match (kind, data) {
            (A, &[a, b, c, d]) => {
                addresses.insert(name, Ipv4Addr::new(a, b, c, d).to_string());
            }
            (TXT, _) => {
                texts.insert(name, strings(data));
            }
            (SRV, &[_, _, _, _, high, low, _, ..]) if name.ends_with(SERVICE) => {
                let host = read_name(packet, &mut (at + 6)).unwrap_or_default();
                services.push((name, u16::from_be_bytes([high, low]), host));
            }
            _ => {}
        }
    }
    let device = |(name, port, host): (String, u16, String)| {
        let address = addresses.get(&host).cloned().unwrap_or(sender.into());
        Device::new(texts.get(&name)?, &[address], Some(port))
    };
    services.into_iter().filter_map(device).collect()
}

/// Name, type and where the data is, of every record in a DNS answer.
fn records(packet: &[u8]) -> Option<Vec<(String, u16, usize, usize)>> {
    let short = |at: usize| Some(u16::from_be_bytes([*packet.get(at)?, *packet.get(at + 1)?]));
    let mut at = 12;
    for _ in 0..short(4)? {
        read_name(packet, &mut at)?;
        at += 4;
    }
    let count = u32::from(short(6)?) + u32::from(short(8)?) + u32::from(short(10)?);
    let mut out = vec![];
    for _ in 0..count {
        let name = read_name(packet, &mut at)?;
        let (kind, length) = (short(at)?, usize::from(short(at + 8)?));
        at += 10;
        packet.get(at..at + length)?;
        out.push((name, kind, at, length));
        at += length;
    }
    Some(out)
}

/// A name may end in a pointer to an earlier one; `at` moves past what is written here.
fn read_name(packet: &[u8], at: &mut usize) -> Option<String> {
    let mut labels = vec![];
    let mut here = *at;
    let mut jumped = false;
    for _ in 0..64 {
        let length = usize::from(*packet.get(here)?);
        here += 1;
        if length >= 0xc0 {
            let low = usize::from(*packet.get(here)?);
            if !jumped {
                *at = here + 1;
            }
            jumped = true;
            here = (length & 0x3f) << 8 | low;
            continue;
        }
        if length > 0 {
            labels.push(String::from_utf8_lossy(packet.get(here..here + length)?).to_lowercase());
            here += length;
            continue;
        }
        if !jumped {
            *at = here;
        }
        return Some(labels.join("."));
    }
    None
}

fn strings(mut data: &[u8]) -> Vec<String> {
    let mut out = vec![];
    while let Some((&length, rest)) = data.split_first() {
        let Some((text, after)) = rest.split_at_checked(length.into()) else {
            break;
        };
        out.push(String::from_utf8_lossy(text).into_owned());
        data = after;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Chromecast's answer: PTR, then TXT, SRV and A, with names pointing at earlier ones.
    fn answer(with_address: bool) -> Vec<u8> {
        let mut p = vec![
            0,
            0,
            0x84,
            0,
            0,
            1,
            0,
            1,
            0,
            0,
            0,
            2 + u8::from(with_address),
        ];
        p.extend(&question()[12..]); // the question again, at 12
        let record = |p: &mut Vec<u8>, name: &[u8], kind: u16, data: &[u8]| {
            p.extend(name);
            p.extend(kind.to_be_bytes());
            p.extend([0, 1, 0, 0, 0, 120]);
            p.extend((data.len() as u16).to_be_bytes());
            p.extend(data);
        };
        let instance = p.len() + 12;
        record(&mut p, &[0xc0, 12], PTR, b"\x05Cast1\xc0\x0c");
        let instance = [0xc0, instance as u8];
        record(
            &mut p,
            &instance,
            TXT,
            "\x05id=ab\x09fn=K\u{fc}che\x02rm".as_bytes(),
        );
        record(&mut p, &instance, SRV, b"\0\0\0\0\x1f\x49\x04host\0");
        if with_address {
            record(&mut p, b"\x04HOST\0", A, &[192, 0, 2, 7]);
        }
        p
    }

    #[test]
    fn reads_a_chromecasts_answer_and_survives_damaged_ones() {
        let found = devices(&answer(true), "192.0.2.99");
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].id.as_str(), found[0].name.as_str()),
            ("ab", "Küche")
        );
        assert_eq!(
            (found[0].address.as_str(), found[0].port),
            ("192.0.2.7", 8009)
        );
        assert_eq!(
            devices(&answer(false), "192.0.2.99")[0].address,
            "192.0.2.99"
        );
        let whole = answer(true);
        for cut in 0..whole.len() {
            devices(&whole[..cut], "192.0.2.99");
        }
        let mut circle = answer(true);
        circle[12..14].copy_from_slice(&[0xc0, 12]);
        assert_eq!(devices(&circle, "192.0.2.99"), vec![]);
    }

    /// `cargo test finds_real -- --ignored --nocapture`, with a Chromecast on the network.
    #[test]
    #[ignore = "needs a Chromecast"]
    fn finds_real_devices() {
        let show = |d: Device| println!("{} ({}) {} port {}", d.name, d.model, d.id, d.port);
        let report = search(1, &show);
        println!("asked from {} networks", report.from.len());
        assert!(report.answers > 0);
        println!("scan:");
        assert!(scan(&own_addresses(), &show) > 0);
    }
}
