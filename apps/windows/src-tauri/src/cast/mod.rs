//! Casting to a Chromecast. WebView2 has Google's sender script but no device picker, so the app
//! finds the devices (`discovery`, `search`) and talks to one itself (`link`, `protocol`). The web app drives it
//! through the same player code as in Chrome (web/src/features/player/cast-desktop.ts): it calls the
//! commands below and follows the `cast` event.

mod discovery;
mod link;
mod protocol;
mod search;

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use discovery::{Device, Discovery};
use link::{Link, Order};

#[derive(Default)]
pub struct Casting {
    discovery: Mutex<Discovery>,
    link: Mutex<Option<Link>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the web app hears about, as the `cast` event.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Devices {
        devices: Vec<Device>,
    },
    /// Connected to `device`, or to none any more.
    Session {
        device: Option<Device>,
    },
    Volume {
        level: f64,
        muted: bool,
    },
    Media {
        player_state: String,
        idle_reason: Option<String>,
        current_time: f64,
    },
}

fn tell(app: &AppHandle, event: Event) {
    let _ = app.emit_to(super::MAIN, "cast", event);
}

/// Look for Chromecasts from now on. Answers with what is known already (after a reload of the page).
#[tauri::command]
pub fn cast_start(app: AppHandle) -> Result<Vec<Event>, String> {
    let casting = app.state::<Casting>();
    let mut discovery = lock(&casting.discovery);
    discovery.start(&app);
    let mut known = vec![Event::Devices {
        devices: discovery.devices(),
    }];
    drop(discovery);
    if let Some(link) = lock(&casting.link).as_ref() {
        known.push(Event::Session {
            device: Some(link.device.clone()),
        });
    }
    Ok(known)
}

/// Search now, for the device picker: devices are told as they answer, and those that no longer do go.
#[tauri::command]
pub async fn cast_search(app: AppHandle) -> Result<search::Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let discovery = &app.state::<Casting>().discovery;
        let seen = Mutex::new(vec![]);
        let windows = lock(discovery).windows();
        let mut report = search::search(windows, &|device| {
            lock(&seen).push(device.clone());
            discovery::change(&app, |all| all.searched.push(device));
        });
        discovery::change(&app, |all| all.searched = std::mem::take(&mut lock(&seen)));
        report.devices = lock(discovery).devices();
        report
    })
    .await
    .map_err(|e| e.to_string())
}

/// Connect to the device with this ID and start Google's receiver on it.
#[tauri::command]
pub async fn cast_connect(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let casting = app.state::<Casting>();
        let device = lock(&casting.discovery)
            .devices()
            .into_iter()
            .find(|d| d.id == id)
            .ok_or("That device is no longer on this network.")?;
        let link = Link::open(device.clone(), app.clone())?;
        // Told while locked, so that an end right now comes after it (`ended`).
        let mut current = lock(&casting.link);
        if link.is_over() {
            return Err("The connection was lost.".into());
        }
        *current = Some(link);
        tell(
            &app,
            Event::Session {
                device: Some(device),
            },
        );
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The link with this number is over, whoever ended it. A newer one is left alone.
fn ended(app: &AppHandle, number: u64) {
    let casting = app.state::<Casting>();
    let mut link = lock(&casting.link);
    if link.as_ref().is_some_and(|l| l.number == number) {
        *link = None;
        tell(app, Event::Session { device: None });
    }
}

fn order(app: &AppHandle, order: Order) -> Result<(), String> {
    match lock(&app.state::<Casting>().link).as_ref() {
        Some(link) => link.send(order),
        None => Err("Not casting.".into()),
    }
}

/// Play `media` (the Cast protocol's MediaInformation). Resolves when the receiver has taken it.
#[tauri::command]
pub async fn cast_load(
    app: AppHandle,
    media: Value,
    autoplay: bool,
    current_time: f64,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (reply, answer) = std::sync::mpsc::channel();
        order(
            &app,
            Order::Load {
                media,
                autoplay,
                current_time,
                reply,
            },
        )?;
        answer
            .recv()
            .map_err(|_| "The connection was lost.".to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Play, pause, stop, seek, or set the volume.
#[tauri::command]
pub fn cast_control(app: AppHandle, control: protocol::Control) -> Result<(), String> {
    order(&app, Order::Control(control))
}

/// Stop casting: closes the receiver on the device too.
#[tauri::command]
pub fn cast_end(app: AppHandle) -> Result<(), String> {
    order(&app, Order::End)
}
