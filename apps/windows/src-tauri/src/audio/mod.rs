//! Playing past Windows' mixer (PROJECT.md decision 242): WASAPI in exclusive mode, which the web view
//! has not. The web app's player drives it as it drives its own engine
//! (web/src/features/player/exclusive.ts), by the commands below and the `audio` event.

mod decode;
mod engine;
mod keys;
mod source;
mod wasapi;

use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, Url};

use engine::{Engine, Event, Order, Source, Status};
use source::Download;

/// An output, by Windows' ID and name for it.
#[derive(Debug, Serialize)]
pub struct Name {
    id: String,
    name: String,
}

/// For Windows' media controls.
#[derive(Clone, Debug, Deserialize)]
pub struct Song {
    title: String,
    artist: Option<String>,
    album: Option<String>,
}

#[derive(Default)]
pub struct Audio {
    orders: Mutex<Option<Sender<Order>>>,
    keys: Mutex<Option<keys::Keys>>,
}

fn tell(app: &AppHandle, event: Event) {
    if let Event::Status { status } = event {
        with_keys(app, move |k| k.status(status));
    }
    if let Event::Refused { .. } = event {
        with_keys(app, |k| k.status(Status::Stopped)); // the web view's own take over
    }
    let _ = app.emit_to(crate::MAIN, "audio", event);
}

/// On the main thread, where the window lives.
fn with_keys(app: &AppHandle, act: impl FnOnce(&keys::Keys) + Send + 'static) {
    let of = app.clone();
    let _ = app.run_on_main_thread(move || {
        let audio = of.state::<Audio>();
        let mut keys = audio.keys.lock().unwrap_or_else(PoisonError::into_inner);
        if keys.is_none() {
            *keys = keys::Keys::new(&of);
        }
        if let Some(keys) = keys.as_ref() {
            act(keys);
        }
    });
}

/// The player's thread starts with the first order.
fn order(app: &AppHandle, order: Order) {
    let audio = app.state::<Audio>();
    let mut orders = audio.orders.lock().unwrap_or_else(PoisonError::into_inner);
    let to = orders.get_or_insert_with(|| {
        let (to, from) = channel();
        let (teller, fetcher) = (app.clone(), app.clone());
        std::thread::spawn(move || {
            let fetch = move |url: &str| {
                Download::start(url.into(), crate::access::pass_header(&fetcher, url))
            };
            Engine::new(wasapi::open, fetch, move |e| tell(&teller, e)).run(&from);
        });
        to
    });
    let _ = to.send(order);
}

fn checked(source: Source) -> Result<Source, String> {
    let web = Url::parse(&source.url).is_ok_and(|u| matches!(u.scheme(), "http" | "https"));
    web.then_some(source).ok_or("Not a web address.".into())
}

/// The outputs to choose from.
#[tauri::command]
pub async fn audio_devices() -> Result<Vec<Name>, String> {
    tauri::async_runtime::spawn_blocking(wasapi::devices)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn audio_load(
    app: AppHandle,
    source: Source,
    device: Option<String>,
    start: f64,
    play: bool,
) -> Result<(), String> {
    let source = checked(source)?;
    order(
        &app,
        Order::Load {
            source,
            device,
            start,
            play,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn audio_next(app: AppHandle, source: Option<Source>) -> Result<(), String> {
    let source = source.map(checked).transpose()?;
    order(&app, Order::Next(source));
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Control {
    Play,
    Pause,
    Stop,
    Seek { to: f64 },
    Volume { to: f64 },
    Gain { key: String, to: f64 },
}

#[tauri::command]
pub fn audio_control(app: AppHandle, audio: State<'_, Audio>, control: Control) {
    // The page says it as it loads: no reason to start the player.
    if matches!(control, Control::Stop) && audio.orders.lock().is_ok_and(|o| o.is_none()) {
        return;
    }
    order(
        &app,
        match control {
            Control::Play => Order::Play,
            Control::Pause => Order::Pause,
            Control::Stop => Order::Stop,
            Control::Seek { to } => Order::Seek(to),
            Control::Volume { to } => Order::Volume(to),
            Control::Gain { key, to } => Order::Gain(key, to),
        },
    );
}

/// What Windows' media controls show.
#[tauri::command]
pub fn audio_song(app: AppHandle, song: Song) {
    with_keys(&app, move |k| k.song(&song));
}

#[cfg(test)]
mod tests;
