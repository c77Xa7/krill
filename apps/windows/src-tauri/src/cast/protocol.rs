//! The Cast protocol (CASTV2), without the network: JSON inside small protobuf messages, and what
//! Google's Default Media Receiver answers.

use std::collections::HashMap;
use std::sync::mpsc::Sender;

use serde::Deserialize;
use serde_json::{json, Value};

use super::Event;

const RECEIVER_APP: &str = "CC1AD845"; // the Default Media Receiver, as in the browser
pub const PLATFORM: &str = "receiver-0";
pub const SENDER: &str = "sender-krill";
pub const CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
pub const HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const DISCOVERY: &str = "urn:x-cast:com.google.cast.receiver.discovery";
const MEDIA: &str = "urn:x-cast:com.google.cast.media";

/// A CastMessage with a text payload.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Message {
    pub source: String,
    pub destination: String,
    pub namespace: String,
    pub payload: String,
}

impl Message {
    fn new(destination: &str, namespace: &str, payload: Value) -> Self {
        Self {
            source: SENDER.into(),
            destination: destination.into(),
            namespace: namespace.into(),
            payload: payload.to_string(),
        }
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = vec![0x08, 0]; // protocol_version: CASTV2_1_0
        for (field, text) in [
            (2, &self.source),
            (3, &self.destination),
            (4, &self.namespace),
        ] {
            put_text(&mut out, field, text);
        }
        out.extend([0x28, 0]); // payload_type: STRING
        put_text(&mut out, 6, &self.payload);
        out
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut m = Self::default();
        let mut rest = bytes;
        while !rest.is_empty() {
            let key = varint(&mut rest)?;
            match key & 7 {
                0 => _ = varint(&mut rest)?,
                1 => rest = rest.get(8..)?,
                2 => {
                    let length = usize::try_from(varint(&mut rest)?).ok()?;
                    let (value, after) = rest.split_at_checked(length)?;
                    rest = after;
                    let text = match key >> 3 {
                        2 => &mut m.source,
                        3 => &mut m.destination,
                        4 => &mut m.namespace,
                        6 => &mut m.payload,
                        _ => continue,
                    };
                    *text = String::from_utf8(value.to_vec()).ok()?;
                }
                5 => rest = rest.get(4..)?,
                _ => return None,
            }
        }
        Some(m)
    }
}

fn put_varint(out: &mut Vec<u8>, mut n: usize) {
    while n >= 0x80 {
        out.push((n & 0x7f) as u8 | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

fn put_text(out: &mut Vec<u8>, field: u8, text: &str) {
    out.push(field << 3 | 2);
    put_varint(out, text.len());
    out.extend(text.as_bytes());
}

fn varint(rest: &mut &[u8]) -> Option<u64> {
    let mut n = 0u64;
    for shift in (0..64).step_by(7) {
        let (&byte, after) = rest.split_first()?;
        *rest = after;
        n |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(n);
        }
    }
    None
}

/// Ask a device for its name, without starting anything on it.
pub fn who_are_you() -> [Message; 2] {
    let ask = json!({"type": "GET_DEVICE_INFO", "requestId": 1});
    [
        Message::new(PLATFORM, CONNECTION, json!({"type": "CONNECT"})),
        Message::new(PLATFORM, DISCOVERY, ask),
    ]
}

/// The answer: its ID (the one it has in mDNS too), name and model.
pub fn who(message: &Message) -> Option<(String, String, String)> {
    let body: Value = serde_json::from_str(&message.payload).ok()?;
    let text = |key: &str| Some(body[key].as_str()?.to_string());
    if message.namespace != DISCOVERY {
        return None;
    }
    let id = text("deviceId").filter(|id| !id.is_empty())?;
    Some((
        id,
        text("friendlyName")?,
        text("deviceModel").unwrap_or_default(),
    ))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "do", content = "to", rename_all = "camelCase")]
pub enum Control {
    Play,
    Pause,
    Stop,
    Seek(f64),
    Volume(f64),
    Mute(bool),
}

pub type Reply = Sender<Result<(), String>>;

/// What a message from the device leads to.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    Send(Message),
    Tell(Event),
    /// The receiver runs and takes media.
    Ready,
    /// The receiver was closed, or could not start.
    Over,
}

/// The running receiver: where its messages go, and its session.
struct Receiver {
    transport: String,
    session: String,
}

/// One connection's side of the conversation.
#[derive(Default)]
pub struct Conversation {
    requests: i64,
    receiver: Option<Receiver>,
    /// The receiver's number for what it plays; every media command names it.
    media: Option<i64>,
    loads: HashMap<i64, Reply>,
    volume: Option<(f64, bool)>,
}

impl Conversation {
    fn request(&mut self, destination: &str, namespace: &str, mut payload: Value) -> Message {
        self.requests += 1;
        payload["requestId"] = json!(self.requests);
        Message::new(destination, namespace, payload)
    }

    pub fn open(&mut self) -> Vec<Message> {
        vec![
            Message::new(PLATFORM, CONNECTION, json!({"type": "CONNECT"})),
            self.request(
                PLATFORM,
                RECEIVER,
                json!({"type": "LAUNCH", "appId": RECEIVER_APP}),
            ),
        ]
    }

    pub fn ping() -> Message {
        Message::new(PLATFORM, HEARTBEAT, json!({"type": "PING"}))
    }

    pub fn load(
        &mut self,
        media: Value,
        autoplay: bool,
        current_time: f64,
        reply: Reply,
    ) -> Option<Message> {
        let to = self.receiver.as_ref()?.transport.clone();
        let load = json!({"type": "LOAD", "media": media, "autoplay": autoplay, "currentTime": current_time});
        let message = self.request(&to, MEDIA, load);
        self.loads.insert(self.requests, reply);
        Some(message)
    }

    pub fn control(&mut self, control: Control) -> Option<Message> {
        let volume = match control {
            Control::Volume(level) => json!({"level": level.clamp(0.0, 1.0)}),
            Control::Mute(muted) => json!({"muted": muted}),
            _ => {
                let to = self.receiver.as_ref()?.transport.clone();
                let mut payload = match control {
                    Control::Play => json!({"type": "PLAY"}),
                    Control::Pause => json!({"type": "PAUSE"}),
                    Control::Seek(to) => json!({"type": "SEEK", "currentTime": to}),
                    _ => json!({"type": "STOP"}),
                };
                payload["mediaSessionId"] = json!(self.media?);
                return Some(self.request(&to, MEDIA, payload));
            }
        };
        Some(self.request(
            PLATFORM,
            RECEIVER,
            json!({"type": "SET_VOLUME", "volume": volume}),
        ))
    }

    /// Close the receiver on the device, then the connection.
    pub fn close(&mut self) -> Vec<Message> {
        let session = self.receiver.take().map(|r| r.session);
        let stop = session
            .map(|s| self.request(PLATFORM, RECEIVER, json!({"type": "STOP", "sessionId": s})));
        stop.into_iter()
            .chain([Message::new(PLATFORM, CONNECTION, json!({"type": "CLOSE"}))])
            .collect()
    }

    pub fn receive(&mut self, message: &Message) -> Vec<Outcome> {
        let Ok(body) = serde_json::from_str::<Value>(&message.payload) else {
            return vec![];
        };
        let kind = body["type"].as_str().unwrap_or_default();
        match (message.namespace.as_str(), kind) {
            (HEARTBEAT, "PING") => vec![Outcome::Send(Message::new(
                &message.source,
                HEARTBEAT,
                json!({"type": "PONG"}),
            ))],
            (CONNECTION, "CLOSE") => {
                let ours = |r: &Receiver| r.transport == message.source;
                if message.source == PLATFORM || self.receiver.as_ref().is_some_and(ours) {
                    vec![Outcome::Over]
                } else {
                    vec![]
                }
            }
            (RECEIVER, "RECEIVER_STATUS") => self.receiver_status(&body["status"]),
            (RECEIVER, "LAUNCH_ERROR") => vec![Outcome::Over],
            (MEDIA, "MEDIA_STATUS") => {
                self.answer(&body, Ok(()));
                self.media_status(body["status"].get(0))
            }
            (MEDIA, "LOAD_FAILED" | "LOAD_CANCELLED" | "INVALID_REQUEST" | "ERROR") => {
                self.answer(&body, Err(kind.into()));
                vec![]
            }
            _ => vec![],
        }
    }

    fn answer(&mut self, body: &Value, result: Result<(), String>) {
        let load = body["requestId"].as_i64();
        if let Some(reply) = load.and_then(|id| self.loads.remove(&id)) {
            let _ = reply.send(result);
        }
    }

    fn receiver_status(&mut self, status: &Value) -> Vec<Outcome> {
        let mut out = vec![];
        let volume = &status["volume"];
        if let Some(level) = volume["level"].as_f64() {
            let now = (level, volume["muted"].as_bool().unwrap_or(false));
            if self.volume.replace(now) != Some(now) {
                let (level, muted) = now;
                out.push(Outcome::Tell(Event::Volume { level, muted }));
            }
        }
        let apps = status["applications"].as_array();
        let mut apps = apps.into_iter().flatten();
        if let Some(ours) = &self.receiver {
            // Gone: stopped at the device, or another app took it over.
            if !apps.any(|a| a["sessionId"] == ours.session.as_str()) {
                out.push(Outcome::Over);
            }
        } else if let Some(app) = apps.find(|a| a["appId"] == RECEIVER_APP) {
            if let (Some(to), Some(session)) =
                (app["transportId"].as_str(), app["sessionId"].as_str())
            {
                self.receiver = Some(Receiver {
                    transport: to.into(),
                    session: session.into(),
                });
                let connect = Message::new(to, CONNECTION, json!({"type": "CONNECT"}));
                out.extend([Outcome::Send(connect), Outcome::Ready]);
            }
        }
        out
    }

    fn media_status(&mut self, status: Option<&Value>) -> Vec<Outcome> {
        let had = self.media;
        let id = status.and_then(|s| s["mediaSessionId"].as_i64());
        if status.is_none() && had.is_none() {
            return vec![];
        }
        let text = |name| Some(status?.get(name)?.as_str()?.to_string());
        let state = text("playerState").unwrap_or_else(|| "IDLE".into());
        if state != "IDLE" {
            self.media = id;
        } else if id.is_some() && had.is_some() && id != had {
            return vec![]; // the end of the item before this one, reported late
        } else {
            self.media = None;
        }
        vec![Outcome::Tell(Event::Media {
            player_state: state,
            idle_reason: text("idleReason"),
            current_time: status
                .and_then(|s| s["currentTime"].as_f64())
                .unwrap_or(0.0),
        })]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn from(source: &str, namespace: &str, payload: Value) -> Message {
        Message {
            source: source.into(),
            destination: SENDER.into(),
            namespace: namespace.into(),
            payload: payload.to_string(),
        }
    }

    fn body(m: &Message) -> Value {
        serde_json::from_str(&m.payload).unwrap()
    }

    fn running() -> Conversation {
        let mut c = Conversation::default();
        c.open();
        let out = c.receive(&from(
            PLATFORM,
            RECEIVER,
            json!({"type": "RECEIVER_STATUS", "status": {
            "volume": {"level": 0.5, "muted": false},
            "applications": [{"appId": RECEIVER_APP, "sessionId": "s1", "transportId": "t1"}]}}),
        ));
        assert_eq!(
            out[0],
            Outcome::Tell(Event::Volume {
                level: 0.5,
                muted: false
            })
        );
        assert!(
            matches!(&out[1], Outcome::Send(m) if m.destination == "t1" && m.namespace == CONNECTION)
        );
        assert_eq!(out[2], Outcome::Ready);
        c
    }

    fn playing(c: &mut Conversation, request: i64) -> Vec<Outcome> {
        c.receive(&from(
            "t1",
            MEDIA,
            json!({"type": "MEDIA_STATUS", "requestId": request,
            "status": [{"mediaSessionId": 7, "playerState": "PLAYING", "currentTime": 3.5}]}),
        ))
    }

    #[test]
    fn messages_survive_encoding_and_damaged_ones_are_refused() {
        let m = from(
            "a",
            "ns",
            json!({"title": "Küche", "long": "x".repeat(300)}),
        );
        let bytes = m.encode();
        assert_eq!(Message::decode(&bytes), Some(m));
        assert_eq!(Message::decode(&bytes[..bytes.len() - 1]), None);
        assert_eq!(Message::decode(&[0xff; 12]), None);
        // As documented for the protocol: version, source, destination, namespace, type, payload.
        assert_eq!(bytes[..5], [0x08, 0, 0x12, 1, b'a']);
    }

    #[test]
    fn learns_who_a_device_is() {
        let info = json!({"type": "DEVICE_INFO", "deviceId": "ab", "friendlyName": "Küche", "deviceModel": "M"});
        let known = ("ab".into(), "Küche".into(), "M".into());
        assert_eq!(who(&from(PLATFORM, DISCOVERY, info.clone())), Some(known));
        assert_eq!(who(&from(PLATFORM, RECEIVER, info)), None);
        assert_eq!(
            who(&from(
                PLATFORM,
                DISCOVERY,
                json!({"type": "INVALID_REQUEST"})
            )),
            None
        );
    }

    #[test]
    fn another_app_already_on_the_device_is_not_ours() {
        let mut c = Conversation::default();
        c.open();
        let status = json!({"type": "RECEIVER_STATUS", "status": {"applications": [
            {"appId": "Spotify", "sessionId": "x", "transportId": "y"}]}});
        assert_eq!(c.receive(&from(PLATFORM, RECEIVER, status)), vec![]);
    }

    #[test]
    fn a_load_is_answered_and_then_controls_name_the_media() {
        let mut c = running();
        assert!(c.control(Control::Pause).is_none()); // nothing loaded
        let (reply, answer) = channel();
        let load = c
            .load(json!({"contentId": "u"}), true, 42.0, reply)
            .unwrap();
        assert_eq!(body(&load)["currentTime"], 42.0);
        let id = body(&load)["requestId"].as_i64().unwrap();
        assert_eq!(
            playing(&mut c, id),
            vec![Outcome::Tell(Event::Media {
                player_state: "PLAYING".into(),
                idle_reason: None,
                current_time: 3.5
            })]
        );
        assert_eq!(answer.recv().unwrap(), Ok(()));
        let seek = body(&c.control(Control::Seek(60.0)).unwrap());
        assert_eq!(
            (&seek["type"], &seek["mediaSessionId"]),
            (&json!("SEEK"), &json!(7))
        );
        assert_eq!(seek["currentTime"], 60.0);
        let volume = c.control(Control::Volume(1.7)).unwrap();
        assert_eq!(volume.destination, PLATFORM);
        assert_eq!(body(&volume)["volume"]["level"], 1.0);
    }

    #[test]
    fn a_refused_load_and_a_finished_track_are_told_apart() {
        let mut c = running();
        let (reply, answer) = channel();
        let load = c.load(json!({}), true, 0.0, reply).unwrap();
        let failed = json!({"type": "LOAD_FAILED", "requestId": body(&load)["requestId"]});
        c.receive(&from("t1", MEDIA, failed));
        assert_eq!(answer.recv().unwrap(), Err("LOAD_FAILED".into()));

        playing(&mut c, 0);
        let earlier = json!({"type": "MEDIA_STATUS", "requestId": 0, "status": [
            {"mediaSessionId": 6, "playerState": "IDLE", "idleReason": "INTERRUPTED"}]});
        assert_eq!(c.receive(&from("t1", MEDIA, earlier)), vec![]);
        assert!(c.control(Control::Pause).is_some());
        let end = json!({"type": "MEDIA_STATUS", "requestId": 0, "status": [
            {"mediaSessionId": 7, "playerState": "IDLE", "idleReason": "FINISHED"}]});
        let out = c.receive(&from("t1", MEDIA, end));
        assert!(
            matches!(&out[..], [Outcome::Tell(Event::Media { idle_reason: Some(r), .. })] if r == "FINISHED")
        );
        assert!(c.control(Control::Play).is_none());
    }

    #[test]
    fn ends_when_the_receiver_goes_and_answers_pings() {
        let mut c = running();
        let ping = c.receive(&from("t1", HEARTBEAT, json!({"type": "PING"})));
        assert!(
            matches!(&ping[..], [Outcome::Send(m)] if body(m)["type"] == "PONG" && m.destination == "t1")
        );
        let other = from("t9", CONNECTION, json!({"type": "CLOSE"}));
        assert_eq!(c.receive(&other), vec![]);
        let gone = json!({"type": "RECEIVER_STATUS", "status": {"applications": []}});
        assert_eq!(
            c.receive(&from(PLATFORM, RECEIVER, gone)),
            vec![Outcome::Over]
        );
        let bye = c.close();
        assert_eq!(body(&bye[0])["sessionId"], "s1");
        assert_eq!(body(&bye[1])["type"], "CLOSE");
    }
}
